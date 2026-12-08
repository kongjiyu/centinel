import fs from 'node:fs';
import type { ModelRequest } from '../model/types.js';
import { getCodexBackend, type CodexBackend } from '../model/codex.js';
import {
  modelRequestTarget,
  parseAnthropicToolTurn,
  parseGoogleToolTurn,
  parseOpenAIToolTurn,
  parseProviderResponseUsage,
  readProviderErrorUsage,
  type TokenUsage,
} from '../aiClient.js';
import { ModelProviderError } from './retry.js';
import { responseProviderPause } from './providerPause.js';
import { isAssessmentHeld } from './assessmentHold.js';
import type {
  ModelProviderSettings,
  StaticAnalysisModelProvider,
  StaticModelRequest,
  StaticModelResult,
} from './types.js';

export type ModelSettingResolver = () => Promise<ModelProviderSettings | null> | ModelProviderSettings | null;

export type ConfiguredTextModelProviderOptions = {
  /** Authenticated orchestration scope, never inferred from model input. */
  projectId?: string | null;
  settings?: ModelProviderSettings;
  resolveSettings?: ModelSettingResolver;
  fetchImpl?: typeof fetch;
  /** Used by tests and controlled integrations; defaults to global fetch. */
  maxOutputTokens?: number;
  codexBackend?: CodexBackend;
};

function parseRetryAfterHeader(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const timestamp = Date.parse(raw);
  if (Number.isFinite(timestamp)) return Math.max(0, timestamp - Date.now());
  return undefined;
}

function extractText(apiFormat: ModelProviderSettings['apiFormat'], json: unknown): { text: string | null; usage?: TokenUsage } {
  if (apiFormat === 'anthropic-compatible') {
    const turn = parseAnthropicToolTurn(json);
    return { text: turn.content, usage: turn.usage };
  }
  if (apiFormat === 'google-native') {
    const turn = parseGoogleToolTurn(json);
    return { text: turn.content, usage: turn.usage };
  }
  const turn = parseOpenAIToolTurn(json);
  return { text: turn.content, usage: turn.usage };
}

/**
 * API providers have no structured-output channel here (Codex receives the schema separately), so the
 * required JSON Schema is appended to the prompt; otherwise the model must guess property names
 * (18 Nov 2026: MiMo returned Auto test plans without `name`). Callers already count the schema's size
 * toward context admission. Validation of the reply is unchanged.
 */
export function promptWithSchema(prompt: string, schema: unknown): string {
  if (!schema || typeof schema !== 'object') return prompt;
  return `${prompt}\n\nReturn one JSON object that matches this JSON Schema exactly. Use these property names and include every required property:\n${JSON.stringify(schema)}`;
}

function buildRequestBody(settings: ModelProviderSettings, request: ModelRequest, maxOutputTokens: number): Record<string, unknown> {
  const base = promptWithSchema(request.prompt, request.outputSchema);
  const prompt = request.repair
    ? `Return only a valid JSON object matching the requested schema. Repair the previous response without adding commentary.\n\n${base}`
    : base;
  const images = (request.imagePaths ?? []).map(file => fs.readFileSync(file).toString('base64'));
  if (settings.apiFormat === 'anthropic-compatible') {
    return {
      model: settings.model,
      max_tokens: maxOutputTokens,
      system: request.systemPrompt,
      messages: [{ role: 'user', content: [...images.map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })), { type: 'text', text: prompt }] }],
    };
  }
  if (settings.apiFormat === 'google-native') {
    return {
      systemInstruction: { parts: [{ text: request.systemPrompt }] },
      contents: [{ role: 'user', parts: [...images.map(data => ({ inlineData: { mimeType: 'image/png', data } })), { text: prompt }] }],
      generationConfig: { maxOutputTokens, responseMimeType: 'application/json' },
    };
  }
  return {
    model: settings.model,
    messages: [
      { role: 'system', content: request.systemPrompt },
      { role: 'user', content: images.length ? [...images.map(data => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } })), { type: 'text', text: prompt }] : prompt },
    ],
    max_completion_tokens: maxOutputTokens,
    // MiMo/OpenAI-compatible providers may reject an enabled reasoning mode
    // for structured review calls; keep it explicit and deterministic.
    thinking: { type: 'disabled' },
    response_format: { type: 'json_object' },
  };
}

function parseJsonContent(content: string | null, usage?: TokenUsage): unknown {
  if (!content || !content.trim()) {
    throw new ModelProviderError('Model returned an empty structured response', {
      code: 'malformed_response', malformed: true, retryable: true, usage, responseReceived: true,
    });
  }
  let text = content.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) text = fenced[1].trim();
  try {
    return JSON.parse(text);
  } catch (cause) {
    // Some providers prepend a short sentence despite the JSON-only prompt.
    // A bounded object extraction keeps repair attempts useful without
    // accepting arbitrary prose as a successful analysis.
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)); } catch { /* repair below */ }
    }
    throw new ModelProviderError('Model returned malformed JSON', {
      code: 'malformed_response', malformed: true, retryable: true, usage, responseReceived: true, cause,
    });
  }
}

/**
 * Shared Model Provider adapter for text and screenshot analysis. Settings must be supplied by
 * the authenticated caller; there is no local SQLite or environment fallback.
 */
export class ConfiguredTextModelProvider implements StaticAnalysisModelProvider {
  private readonly resolve: ModelSettingResolver;
  private readonly fetchImpl: typeof fetch;
  private readonly maxOutputTokens: number;
  private readonly codexBackend?: CodexBackend;
  private readonly projectId?: string | null;

  constructor(options: ConfiguredTextModelProviderOptions = {}) {
    this.projectId = options.projectId;
    if (!options.resolveSettings && !options.settings) throw new Error('An authenticated Model Provider setting or resolver is required.');
    this.resolve = options.resolveSettings ?? (() => options.settings ?? null);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxOutputTokens = options.maxOutputTokens ?? 8_192;
    this.codexBackend = options.codexBackend;
  }

  async getSettings(): Promise<ModelProviderSettings | null> {
    return this.resolve();
  }

  async analyze(request: ModelRequest & Pick<StaticModelRequest, 'reviewWorker'>): Promise<StaticModelResult> {
    if (isAssessmentHeld(this.projectId)) {
      throw new ModelProviderError('AI assessment is paused in local configuration. Source imports and static checks can continue.', {
        code: 'assessment_paused', retryable: false,
      });
    }
    const settings = await this.resolve();
    if (!settings) {
      throw new ModelProviderError('Text Model Provider is not configured', {
        code: 'provider_not_configured', retryable: false,
      });
    }
    if (settings.provider === 'codex') {
      if (settings.apiFormat !== 'codex-app-server' || !settings.ownerId || !settings.model) {
        throw new ModelProviderError('Codex requires an authenticated user and selected model.', { code: 'invalid_configuration', retryable: false });
      }
      const slot = request.reviewWorker === undefined ? settings.codexSlot : `review-worker-${request.reviewWorker}`;
      const reply = await (this.codexBackend ?? getCodexBackend(settings.ownerId, slot)).generate({
        model: settings.model, systemPrompt: request.systemPrompt,
        prompt: request.repair ? `Return only JSON matching the requested schema and supplied evidence references.\n\n${request.prompt}` : request.prompt,
        imagePaths: request.imagePaths, signal: request.signal, outputSchema: request.outputSchema,
      });
      return { result: parseJsonContent(reply.text, reply.usage), usage: reply.usage,
        settings: { provider: 'codex', apiFormat: 'codex-app-server', model: reply.model } };
    }
    if (settings.apiFormat === 'codex-app-server') throw new ModelProviderError('Codex format requires the Codex provider.', { code: 'invalid_configuration', retryable: false });
    if (!settings.apiKey && !settings.geminiOAuthProject) {
      throw new ModelProviderError('Text Model Provider API key is not configured', {
        code: 'invalid_credentials', retryable: false,
      });
    }
    if (!settings.baseUrl || !settings.model) {
      throw new ModelProviderError('Text Model Provider model configuration is incomplete', {
        code: 'invalid_configuration', retryable: false,
      });
    }
    if (request.signal?.aborted) {
      throw new DOMException('The operation was aborted', 'AbortError');
    }
    const target = await modelRequestTarget(settings, request.signal);
    let response: Response;
    try {
      response = await this.fetchImpl(target.url, {
        method: 'POST',
        headers: target.headers,
        ...(settings.geminiOAuthProject ? { redirect: 'error' as const } : {}),
        body: JSON.stringify(buildRequestBody(settings, request, this.maxOutputTokens)),
        signal: request.signal,
      });
    } catch (cause) {
      if (cause instanceof ModelProviderError) throw cause;
      throw new ModelProviderError('Model Provider request failed before a response was received.', {
        code: 'network_error', retryable: true, responseReceived: false, cause,
      });
    }
    if (!response.ok) {
      const usage = await readProviderErrorUsage(response, settings.apiFormat);
      const pause = await responseProviderPause(response);
      if (pause) throw new ModelProviderError(pause.message, {
        code: pause.code, statusCode: response.status, retryable: false, retryAfterMs: parseRetryAfterHeader(response),
        usage, responseReceived: true,
      });
      // Upstream bodies may echo private prompts or credential details.
      throw new ModelProviderError(`Model Provider request failed with HTTP ${response.status}`, {
        code: `http_${response.status}`,
        statusCode: response.status,
        retryable: [408, 409, 425, 429, 500, 502, 503, 504, 507, 529].includes(response.status),
        retryAfterMs: parseRetryAfterHeader(response),
        usage, responseReceived: true,
      });
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch (cause) {
      throw new ModelProviderError('Model Provider returned a non-JSON response', {
        code: 'malformed_response', malformed: true, retryable: true,
        statusCode: response.status, responseReceived: true, cause,
      });
    }
    const responseUsage = parseProviderResponseUsage(settings.apiFormat, json);
    let parsed: ReturnType<typeof extractText>;
    try {
      parsed = extractText(settings.apiFormat, json);
    } catch (cause) {
      throw new ModelProviderError('Model Provider returned an invalid structured response', {
        code: 'malformed_response', malformed: true, retryable: true, statusCode: response.status,
        usage: responseUsage, responseReceived: true, cause,
      });
    }
    const usage = parsed.usage ?? responseUsage;
    return {
      result: parseJsonContent(parsed.text, usage),
      usage,
      settings: {
        provider: settings.provider,
        apiFormat: settings.apiFormat,
        model: settings.model,
      },
      raw: json,
    };
  }
}

export function createConfiguredTextModelProvider(options: ConfiguredTextModelProviderOptions = {}): ConfiguredTextModelProvider {
  return new ConfiguredTextModelProvider(options);
}

/** Existing Review imports remain compatible. */
export { ConfiguredTextModelProvider as ConfiguredModelProvider };
