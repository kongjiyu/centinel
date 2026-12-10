import { createHash, randomUUID } from 'node:crypto';
import type { ConversationInput, ConversationQuestion, ConversationQuestionAnswer, ConversationReference, ConversationRequest } from './types.js';
import type { ConversationStore } from './store.js';
import { DynamicContractError } from '../dynamic/types.js';
import { browserTargets, clarifiedBrowserTarget } from './verification.js';
import { compactCanonicalJson } from '../report/canonical.js';
import { isSavedObjectiveOnlyQuestion, presentBrowserCoverage, presentCheckStatus, presentSavedSelection, SOURCE_EXCERPT_UNAVAILABLE } from './savedExplanation.js';
import { asksForProjectCoverage, asksForProjectStatus, asksForSavedCheckScope, asksWhichSavedCheck, conversationApproval, conversationQuestionOptions, isCheckModeQuestion, isCodeReviewChoice, namedReviewCheckMode, namedReviewScope, requestsCodeReviewWithoutBrowser, requestsExplicitCodeCheck, requestsFullCheck } from './intent.js';
import { resolveAttachmentNames } from './attachmentNames.js';
import { ReviewCancelledError } from '../review/retry.js';
import { visualReadFor } from './pdfAttachment.js';
import { CHECK_ID, findSavedCheckReference, type ProjectConversationContext } from './projectContext.js';

export type Evidence = { id: string; text: string; hash: string; artifactId?: string; versionId?: string; unavailable?: boolean; kind?: 'prior_reply' };
export type ConversationPlan = { action: NonNullable<ConversationRequest['action']>; reply: string; replyFormat?: 'markdown'; citations: string[]; scope: string[]; explanation?: ConversationRequest['explanation']; questionOptions?: string[] };
export class ConversationBrowserStartupError extends Error {}
export type ConversationDeps = {
  ownerId: string;
  store: ConversationStore;
  authorize(projectId: string): Promise<void>;
  resolve(projectId: string, references: ConversationReference[], signal: AbortSignal, text: string): Promise<Evidence[]>;
  coverage?(projectId: string, signal: AbortSignal): Promise<string>;
  projectContext?(record: ConversationRequest, signal: AbortSignal): Promise<ProjectConversationContext>;
  plan(record: ConversationRequest, evidence: Evidence[], signal: AbortSignal, earlierTurns: Evidence[], clarifyMode?: 'code' | 'browser'): Promise<unknown>;
  beforeCheck?(projectId: string, signal: AbortSignal): Promise<Exclude<NonNullable<ConversationRequest['readiness']>, { state: 'checking' }>>;
  execute(record: ConversationRequest, signal: AbortSignal, checkpoint: (patch: Partial<ConversationRequest>) => Promise<void>): Promise<void>;
  cancel(record: ConversationRequest): Promise<void>;
  held(projectId: string): boolean;
};
const terminal = new Set(['completed', 'failed', 'paused', 'cancelled', 'interrupted']);
const MAX_CONTEXT_CHARACTERS = 64_000;
const MAX_RECALL_CHARACTERS = 12_000;
const MAX_RECALLED_TURNS = 9;
const MAX_QUESTIONS_PER_TURN = 2;
const BROWSER_SCOPE_GUIDANCE = 'For a page-text check, send the page and the exact text it should show, in quotation marks. For example, check that the home page shows "Records". For a flow with multiple steps, send **Run a full check for the checkout flow** with your own focus. A full check runs Code and Browser.';
const CODE_SCOPE_QUESTION = 'Which repository folder or file covers this Code check? Enter its path, or attach the relevant source files to a new message.';
export const CONVERSATION_POLICY_VERSION = 'conversation-2026-11-27.1';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const hash = (value: unknown) => createHash('sha256').update(compactCanonicalJson(value)).digest('hex');

export type ConversationQuestionAnswerInput =
  | { kind: 'option'; selectedOption: number }
  | { kind: 'custom'; text: string };
export type AnswerConversationQuestionInput = {
  revision: number;
  questionId: string;
  answer: ConversationQuestionAnswerInput;
  automatic?: boolean;
  checkReference?: unknown;
};

export function conversationRequestText(record: ConversationRequest) {
  return record.continuation?.text ?? record.reviewContinuation?.text ?? record.input.text;
}

/** Model-authored question/choice text may clarify an explicit request, but never grants execution authority. */
export function conversationExecutionText(record: ConversationRequest) {
  const custom = record.continuation?.answerKind === 'custom' && !record.continuation.automatic
    ? `\n${record.continuation.answer}` : '';
  const original = record.reviewContinuation?.sourceRequestId ? record.reviewContinuation.text ?? record.input.text : record.input.text;
  return explicitCodeScopeAnswer(record) ?? `${original}${custom}`;
}

function codeScopeAnswerText(text: string) {
  if (namedReviewScope(text)) return text;
  const path = text.trim();
  if (/^[\w./-]+$/.test(path) && /[./]/.test(path) && namedReviewScope(`Review ${path}`)) return `Review ${path}`;
  return undefined;
}

function explicitCodeScopeAnswer(record: ConversationRequest) {
  const answer = record.continuation;
  if (answer?.answerKind !== 'custom' || answer.automatic || record.input.replyToTurnId || record.input.references.length) return undefined;
  if (record.questions?.some(question => question.id === answer.questionId && question.purpose === 'code_scope')) {
    return codeScopeAnswerText(answer.answer);
  }
  return requestsExplicitCodeCheck(record.input.text) && namedReviewScope(answer.answer) ? answer.answer : undefined;
}

export function pendingConversationQuestion(record: ConversationRequest): ConversationQuestion | undefined {
  if (record.pendingQuestionId) {
    return record.questions?.find(question => question.id === record.pendingQuestionId && !question.answer);
  }
  // Older saved clarifications predate question identities. Give them a stable
  // in-memory identity until their answer is written into the same turn.
  if (record.state === 'completed' && record.action === 'clarify' && record.reply && !record.questions?.at(-1)?.skippedAt) {
    const options = conversationQuestionOptions(record);
    const selectedOption = record.selectedOption;
    const answer = selectedOption !== undefined && options[selectedOption] !== undefined
      ? { kind: 'option' as const, text: options[selectedOption], selectedOption, automatic: false, answeredAt: record.updatedAt } : undefined;
    return { id: record.id, createdAt: record.updatedAt, text: record.reply, options, ...(answer ? { answer } : {}) };
  }
  return undefined;
}

function sameQuestionAnswer(saved: ConversationQuestionAnswer | undefined, answer: ConversationQuestionAnswerInput) {
  if (!saved || saved.kind !== answer.kind) return false;
  return answer.kind === 'option'
    ? saved.selectedOption === answer.selectedOption
    : saved.text === answer.text.trim();
}

async function recallEarlierTurns(record: ConversationRequest, store: ConversationStore, budget: number) {
  const earlierTurns: Evidence[] = [];
  let status: NonNullable<ConversationRequest['recall']>['status'] = 'loaded';
  let reviewPath: string | undefined;
  try {
    const recent = await store.listEarlierTurns(record.projectId, record.ownerId, record.createdAt, MAX_RECALLED_TURNS + 1);
    const query = conversationExecutionText(record);
    const historical = /\b(?:earlier|previous|remember|before|last time)\b/i.test(query);
    const stop = new Set(['what', 'which', 'where', 'when', 'about', 'earlier', 'previous', 'remember', 'before', 'last', 'time', 'said', 'tell', 'check', 'please', 'could', 'would', 'that', 'this',
      'code', 'browser', 'review', 'project', 'flow', 'feature', 'test', 'explain', 'continue', 'same', 'again', 'does', 'with', 'from', 'show', 'should', 'want', 'using']);
    const terms = [...new Set((query.toLowerCase().match(/\b[a-z0-9]{4,32}\b/g) ?? []).filter(word => !stop.has(word)))].slice(0, 3);
    const relevant = (row: ConversationRequest) => {
      const words = new Set(`${row.input.text} ${row.continuation?.answer ?? ''} ${row.reply ?? ''}`.toLowerCase().match(/[a-z0-9]+/g));
      return terms.filter(term => words.has(term)).length;
    };
    const eligible = (row: ConversationRequest) => row.ownerId === record.ownerId && row.projectId === record.projectId
      && row.id !== record.id && Date.parse(row.createdAt) < Date.parse(record.createdAt);
    const latest = recent.filter(eligible).slice(0, MAX_RECALLED_TURNS);
    const matches = terms.length && (historical || latest.length === MAX_RECALLED_TURNS)
      ? await store.findEarlierCompleted?.(record.projectId, record.ownerId, record.createdAt, terms).catch(() => []) ?? [] : [];
    const older = matches.filter(row => eligible(row) && relevant(row) && !recent.some(item => item.id === row.id))
      .sort((a, b) => relevant(b) - relevant(a)).slice(0, 2);
    const candidates = [...latest, ...older];
    const rememberedPaths = new Set(candidates.flatMap(row => {
      if (!eligible(row) || (!relevant(row) && !(latest.includes(row) && /\b(?:same|remember|earlier|previous|again|path|scope|folder|checkout)\b/i.test(query)))) return [];
      const manual = row.continuation?.answerKind === 'custom' && !row.continuation.automatic ? row.continuation.answer : undefined;
      const confirmed = manual && codeScopeAnswerText(manual);
      const path = (confirmed && namedReviewScope(confirmed)) || namedReviewScope(row.input.text);
      return path && (latest.includes(row) || relevant(row) >= 2 || path.split(/[./-]/).some(part => terms.includes(part))) ? [path] : [];
    }));
    if (rememberedPaths.size === 1) reviewPath = rememberedPaths.values().next().value;
    const excerpt = (value: string, limit: number) => {
      const lower = value.toLowerCase();
      const match = terms.map(term => lower.indexOf(term)).find(index => index >= 0) ?? 0;
      const start = Math.max(0, match - Math.floor(limit / 3));
      return value.length <= limit ? value : value.slice(start, start + limit);
    };
    const perTurn = Math.floor(budget / Math.max(1, latest.length));
    for (const row of candidates) {
      const isRecent = latest.includes(row);
      const remaining = budget - compactCanonicalJson(earlierTurns).length;
      const limit = Math.min(isRecent ? perTurn : 2500, remaining - 1);
      const reply = row.executionReply ?? row.reply;
      const checks = row.input.references.flatMap(ref => ref.checkId ? [{ id: ref.checkId, focus: ref.checkFocus }] : []);
      const label = row.resolvedAttachmentNames?.find(Boolean) ?? row.input.referenceLabels?.find(Boolean)
        ?? row.explanation?.sections[0]?.title;
      const attachment = label ?? (row.input.references.some(ref => ref.findingId || ref.testId) ? 'Saved problem' : undefined);
      const excerptUnavailable = row.state === 'completed' && row.input.references.length === 1 && !!row.input.references[0]?.findingId
        && row.explanation?.sections.some(section => section.problem?.evidenceUnavailable)
        && !!reply?.includes(SOURCE_EXCERPT_UNAVAILABLE);
      const answer = row.continuation?.answer;
      let item: Evidence | undefined;
      for (const size of [900, 400, 160, 50, 1]) {
        const request = excerpt(row.input.text, size);
        const replyText = reply && excerpt(reply, size);
        const turn = { request, reply: replyText, state: row.state,
          ...(request !== row.input.text || replyText !== reply ? { excerptsOnly: true } : {}),
          ...(size >= 160 && checks.length ? { checks: checks.slice(0, 2).map(check => ({ id: check.id, focus: check.focus && excerpt(check.focus, 80) })) } : {}),
          ...(size >= 50 && attachment ? { attachment: excerpt(attachment, 160) } : {}),
          ...(excerptUnavailable ? { originalExcerptUnavailable: true } : {}),
          ...(size >= 50 && answer ? { clarification: { answer: excerpt(answer, 160), automatic: row.continuation?.automatic } } : {}) };
        const candidate = { id: 'conversation:' + row.id, text: compactCanonicalJson(turn), hash: hash(turn) };
        if (compactCanonicalJson(candidate).length <= limit) {
          if (turn.excerptsOnly || size < 900) status = 'limited';
          item = candidate;
          break;
        }
      }
      if (item) earlierTurns.push(item);
      else if (isRecent) status = 'limited';
    }
    if (recent.length > MAX_RECALLED_TURNS) status = 'limited';
    const creation = new Map(candidates.map(row => ['conversation:' + row.id, row.createdAt]));
    earlierTurns.sort((a, b) => creation.get(a.id)!.localeCompare(creation.get(b.id)!) || a.id.localeCompare(b.id));
  } catch {
    earlierTurns.length = 0;
    status = 'unavailable';
    reviewPath = undefined;
  }
  return { earlierTurns, recall: { turns: earlierTurns.length, status }, reviewPath };
}

export function parseConversationInput(body: Record<string, unknown>): ConversationInput {
  if (typeof body.id !== 'string' || !uuid.test(body.id) || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000
    || !['code', 'browser', 'both'].includes(String(body.mode)) || !['ask', 'auto', 'bypass'].includes(String(body.permission))
    || body.replyToTurnId !== undefined && (typeof body.replyToTurnId !== 'string' || !uuid.test(body.replyToTurnId))
    || !Array.isArray(body.references) || body.references.length > 12) throw new DynamicContractError(400, 'Supply a message and up to twelve check or problem references.');
  const references = body.references.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DynamicContractError(400, 'Invalid evidence reference.');
    const ref = value as Record<string, unknown>;
    const keys = Object.keys(ref).filter(key => key !== 'checkId' && key !== 'checkFocus');
    if (!keys.length || keys.some(key => !['reviewId', 'autoTestId', 'findingId', 'testId', 'artifactId'].includes(key) || typeof ref[key] !== 'string' || !uuid.test(ref[key] as string))
      || ref.checkId !== undefined && (typeof ref.checkId !== 'string' || !/^(?:(?:request|saved-review|browser-turn)-)?[a-f0-9-]{36}$/i.test(ref.checkId)
        || !(ref.reviewId || ref.autoTestId) || ref.findingId || ref.testId)
      || ref.checkFocus !== undefined && (!ref.checkId || typeof ref.checkFocus !== 'string' || ref.checkFocus.length > 240 || /[\u0000-\u001f\u007f]/.test(ref.checkFocus))
      || ref.findingId && !ref.reviewId || ref.testId && !ref.autoTestId || ref.artifactId && keys.length !== 1
      || !ref.reviewId && !ref.autoTestId && !ref.artifactId) throw new DynamicContractError(400, 'Invalid evidence reference.');
    return { ...Object.fromEntries(['reviewId', 'autoTestId', 'findingId', 'testId', 'artifactId'].filter(key => ref[key]).map(key => [key, String(ref[key]).toLowerCase()])),
      ...(typeof ref.checkId === 'string' ? { checkId: ref.checkId.toLowerCase() } : {}),
      ...(typeof ref.checkFocus === 'string' && ref.checkFocus.trim() ? { checkFocus: ref.checkFocus.trim() } : {}) } as ConversationReference;
  });
  const labels = body.referenceLabels;
  if (labels !== undefined && (!Array.isArray(labels) || labels.length !== references.length
    || labels.some(label => label !== null && (typeof label !== 'string' || label.length > 160 || /[\u0000-\u001f\u007f]/.test(label))))) {
    throw new DynamicContractError(400, 'Invalid attachment labels.');
  }
  const unique = new Map<string, { reference: ConversationReference; label: string | null }>();
  references.forEach((reference, index) => {
    const key = JSON.stringify(reference);
    const label = Array.isArray(labels) && typeof labels[index] === 'string' ? labels[index].trim() || null : null;
    if (!unique.has(key) || (!unique.get(key)?.label && label)) unique.set(key, { reference, label });
  });
  const ordered = [...unique].sort(([a], [b]) => a.localeCompare(b)).map(([, item]) => item);
  const deviceChecks = body.deviceChecks;
  if (deviceChecks !== undefined && (!Array.isArray(deviceChecks) || deviceChecks.length > 50
    || deviceChecks.some(link => !link || typeof link !== 'object' || typeof link.id !== 'string' || !uuid.test(link.id)
      || !link.reviewId && !link.autoTestId || [link.reviewId, link.autoTestId].some(id => id !== undefined && (typeof id !== 'string' || !uuid.test(id)))))) {
    throw new DynamicContractError(400, 'Invalid device Check links.');
  }
  return { id: body.id.toLowerCase(), text: body.text.trim(), mode: body.mode as ConversationInput['mode'], permission: body.permission as ConversationInput['permission'],
    ...(typeof body.replyToTurnId === 'string' ? { replyToTurnId: body.replyToTurnId.toLowerCase() } : {}),
    references: ordered.map(item => item.reference),
    ...(Array.isArray(deviceChecks) && deviceChecks.length ? { deviceChecks: deviceChecks.map(link => ({ id: link.id.toLowerCase(),
      ...(link.reviewId && { reviewId: link.reviewId.toLowerCase() }), ...(link.autoTestId && { autoTestId: link.autoTestId.toLowerCase() }) })) } : {}),
    ...(ordered.some(item => item.label) ? { referenceLabels: ordered.map(item => item.label) } : {}) };
}

class ConversationValidationError extends Error {
  constructor(readonly reason: NonNullable<ConversationRequest['validationReason']>, message: string) { super(message); }
}

export function validateConversationPlan(raw: unknown, evidence: Evidence[], mode: ConversationInput['mode'], earlierTurns: Evidence[] = [], browserTargetFromUser = false): ConversationPlan {
  const plan = raw as (ConversationPlan & { claims?: Array<{ citation: string; excerpt: string }> }) | null;
  const supported = [...evidence, ...earlierTurns];
  const ids = new Set(supported.map(item => item.id));
  const artifacts = new Set(evidence.filter(item => !item.unavailable).map(item => item.artifactId).filter(Boolean));
  if (!plan || !['explain', 'suggest', 'code', 'browser', 'clarify'].includes(plan.action) || typeof plan.reply !== 'string'
    || !plan.reply.trim() || plan.reply.length > 6000 || !Array.isArray(plan.citations) || plan.citations.length > 24
    || !Array.isArray(plan.scope) || plan.scope.length > 200) throw new ConversationValidationError('response_format', 'The agent response could not be validated.');
  if (plan.citations.some(id => typeof id !== 'string' || !ids.has(id))) {
    throw new ConversationValidationError('citation_unknown', 'The response referenced evidence that was not supplied.');
  }
  const executable = plan.action === 'code' || plan.action === 'browser';
  const visualRead = executable ? undefined : visualReadFor(raw);
  const attachedFiles = new Set(evidence.filter(item => !executable && (!item.unavailable || item.id === visualRead)
    && item.artifactId && item.id === 'artifact:' + item.artifactId).map(item => item.id));
  if (plan.action === 'code' && plan.scope.some(id => typeof id !== 'string' || !artifacts.has(id))) {
    throw new ConversationValidationError('scope_unbound', 'The proposed scope is not bound to supplied files.');
  }
  const citesUserTarget = browserTargetFromUser && plan.action === 'browser' && !plan.citations.length;
  if (supported.length && plan.action !== 'clarify' && !plan.citations.length && !citesUserTarget) throw new ConversationValidationError('citation_missing', 'The response needs saved evidence references.');
  if (plan.action !== 'clarify' && supported.length) {
    const claims = Array.isArray(plan.claims) ? plan.claims : [];
    const requiresQuote = plan.citations.filter(id => !attachedFiles.has(id));
    const exactClaims = claims.filter(claim => claim && typeof claim.excerpt === 'string' && claim.excerpt.length >= 2 && claim.excerpt.length <= 512
      && supported.some(item => item.id === claim.citation
        && (item.text.includes(claim.excerpt) || item.text.includes(JSON.stringify(claim.excerpt).slice(1, -1)))));
    const exact = new Set(exactClaims);
    const quoted = new Set(exactClaims.map(claim => claim.citation));
    if (requiresQuote.length && (claims.length > 24 || requiresQuote.some(id => !quoted.has(id))
      || claims.some(claim => !claim || !plan.citations.includes(claim.citation)
        || !attachedFiles.has(claim.citation) && !exact.has(claim)))) {
      throw new ConversationValidationError('quote_unmatched', 'The response lacks exact supporting evidence quotes.');
    }
  }
  if (/\b(?:i|we|centinel|this (?:check|request)|the (?:problem|issue|bug|code|app|test))\s+(?:(?:is|was|has been|have been|have|has)\s+)?(?:fixed|repaired|resolved|verified|passed)\b/i.test(plan.reply)) {
    throw new ConversationValidationError('outcome_unverified', 'Conversation analysis cannot establish a new verification or resolution outcome.');
  }
  if (plan.action === 'code' && mode === 'browser' || plan.action === 'browser' && mode === 'code') {
    throw new ConversationValidationError('mode_conflict', 'The proposed action exceeds the selected check mode.');
  }
  if (plan.action === 'code' && !plan.scope.length) throw new ConversationValidationError('scope_unbound', 'The Code Review plan needs a file scope.');
  if (['code', 'browser'].includes(plan.action) && evidence.some(item => item.unavailable)) throw new ConversationValidationError('evidence_unavailable', 'Required historical evidence is unavailable. Explain the evidence or choose a readable check.');
  if (executable && earlierTurns.length && !citesUserTarget && !evidence.some(item => plan.citations.includes(item.id))) {
    throw new ConversationValidationError('current_evidence_required', 'Execution requires a citation to the evidence selected for this request.');
  }
  const proposedOptions = Array.isArray(plan.questionOptions) && plan.questionOptions.length <= 4
    ? plan.questionOptions.filter(option => typeof option !== 'string' || !/^other(?:s| option)?$/i.test(option.trim())) : [];
  const options = plan.action === 'clarify' && Array.isArray(proposedOptions) && proposedOptions.length >= 2 && proposedOptions.length <= 4
    && proposedOptions.every(option => typeof option === 'string' && option.trim() && option.length <= 100 && !/[\r\n]/.test(option))
    && new Set(proposedOptions.map(option => option.trim().toLowerCase())).size === proposedOptions.length
    ? proposedOptions.map(option => option.trim()) : [];
  return { action: plan.action, reply: plan.reply.trim(), ...(['explain', 'suggest'].includes(plan.action) && { replyFormat: 'markdown' as const }), citations: [...new Set(plan.citations)], scope: plan.action === 'code' ? [...new Set(plan.scope)] : [],
    ...(options.length ? { questionOptions: options } : {}) };
}

function validatePlanWithLiteralRecall(raw: unknown, record: ConversationRequest, evidence: Evidence[], earlierTurns: Evidence[], browserTargetFromUser: boolean) {
  try {
    return validateConversationPlan(raw, evidence, record.resolvedCheckMode ?? record.input.mode, earlierTurns, browserTargetFromUser);
  } catch (error) {
    const plan = raw as Partial<ConversationPlan> | null;
    const previous = evidence.find(item => item.kind === 'prior_reply') ?? earlierTurns.at(-1);
    const reply = typeof plan?.reply === 'string' ? plan.reply.trim() : '';
    if (!previous || plan?.action !== 'explain' || !Array.isArray(plan.scope) || plan.scope.length
      || reply.length < 2 || reply.length > 512 || !/\b(?:repeat|quote)\b/i.test(record.input.text)
      || !/\b(?:previous|preceding|earlier|last)\s+(?:answer|reply|turn|response)\b/i.test(record.input.text)) throw error;
    const historicalReply: unknown = previous.kind === 'prior_reply' ? previous.text : JSON.parse(previous.text).reply;
    const excerpt = previous.kind === 'prior_reply' ? reply : JSON.stringify(reply).slice(1, -1);
    if (typeof historicalReply !== 'string' || !historicalReply.includes(reply) || excerpt.length > 512) throw error;
    // A literal echo is independently quotable. Keep the same plan validator and never repair execution.
    return validateConversationPlan({ ...plan, citations: [previous.id], claims: [{ citation: previous.id, excerpt }] },
      evidence, record.input.mode, earlierTurns);
  }
}

function previousReplyRequested(text: string) {
  return /^(?:(?:please|(?:can|could|would)\s+you)\s+)?(?:repeat|quote)\s+(?:the\s+|your\s+)?(?:exact\s+)?(?:previous|last)\s+(?:answer|reply|response)[.!?]?$/i.test(text.trim());
}

function olderReplyRequested(text: string) {
  return /^(?:(?:please|(?:can|could|would)\s+you)\s+)?(?:repeat|quote|explain)\s+(?:the\s+|your\s+)?(?:(?:first|second|third|older|earlier)\s+(?:answer|reply|response)|(?:answer|reply|response)\s+before\s+(?:the\s+)?last)[.!?]?$/i.test(text.trim());
}

const MAX_RECALLED_REPLY = 6_000;

async function quotePreviousReply(record: ConversationRequest, store: ConversationStore): Promise<Partial<ConversationRequest>> {
  try {
    const [row] = await store.listEarlierTurns(record.projectId, record.ownerId, record.createdAt, 1);
    const acceptedAt = Date.parse(record.createdAt);
    const reply = row?.executionReply ?? row?.reply;
    if (row && row.projectId === record.projectId && row.ownerId === record.ownerId && row.id !== record.id
      && row.state === 'completed' && Date.parse(row.createdAt) < acceptedAt && Date.parse(row.updatedAt) <= acceptedAt
      && typeof reply === 'string' && reply.trim() && reply.length <= MAX_RECALLED_REPLY) {
      return { action: 'explain', reply, ...(!row.executionReply && row.replyFormat === 'markdown' && { replyFormat: 'markdown' as const }),
        citations: ['conversation:' + row.id], scope: [], replyOrigin: 'saved_recall',
        recall: { status: 'recalled', turns: 1 }, state: 'completed' };
    }
    return { action: 'clarify', reply: 'The immediately preceding reply is not available to quote in this project. Paste it here if you want me to use it.',
      citations: [], scope: [], recall: { status: 'missing', turns: 0 }, state: 'completed' };
  } catch {
    return { action: 'clarify', reply: 'The previous reply could not be loaded. Paste it here if you want me to use it.',
      citations: [], scope: [], recall: { status: 'unavailable', turns: 0 }, state: 'completed' };
  }
}

async function loadExplicitReply(record: ConversationRequest, store: ConversationStore): Promise<{ evidence: Evidence; replyFormat?: 'markdown' } | null> {
  const id = record.input.replyToTurnId;
  if (!id || id === record.id) return null;
  try {
    const row = await store.get(record.projectId, id);
    const acceptedAt = Date.parse(record.createdAt);
    const reply = row?.executionReply ?? row?.reply;
    if (!row || row.id !== id || row.projectId !== record.projectId || row.ownerId !== record.ownerId
      || row.state !== 'completed' || !(Date.parse(row.createdAt) < acceptedAt && Date.parse(row.updatedAt) <= acceptedAt)
      || typeof reply !== 'string' || !reply.trim() || reply.length > MAX_RECALLED_REPLY) return null;
    return { evidence: { id: 'conversation:' + id, text: reply, hash: hash(reply), kind: 'prior_reply' },
      ...(!row.executionReply && row.replyFormat === 'markdown' && { replyFormat: 'markdown' as const }) };
  } catch {
    return null;
  }
}

function requestedCheckMode(text: string): 'code' | 'browser' | undefined {
  if (namedReviewScope(text) || requestsCodeReviewWithoutBrowser(text)) return 'code';
  const mode = /\b(?:run|rerun|re-run|test|retest|recheck|verify|check)\s+(?:(?:this|that|a|the)\s+)?(code|browser)\s+(?:check|review|test|verification)\b/i.exec(text)?.[1]?.toLowerCase();
  return mode === 'code' || mode === 'browser' ? mode : undefined;
}

export function requestedConversationMode(record: ConversationRequest): 'code' | 'browser' | undefined {
  if (explicitCodeScopeAnswer(record)) return 'code';
  const original = record.reviewContinuation?.sourceRequestId ? record.reviewContinuation.text ?? record.input.text : record.input.text;
  return requestedCheckMode(original)
    ?? (record.continuation?.answerKind === 'custom' && !record.continuation.automatic
      ? requestedCheckMode(record.continuation.answer) : undefined);
}

function planNamedReview(record: ConversationRequest, evidence: Evidence[]): ConversationPlan | null {
  const scopeText = explicitCodeScopeAnswer(record) ?? (record.continuation && namedReviewScope(record.continuation.answer)
    ? record.continuation.answer : record.reviewContinuation?.text ?? record.input.text);
  if (!namedReviewScope(scopeText)) return null;
  const clarify = (reply: string): ConversationPlan => ({ action: 'clarify', reply, citations: [], scope: [] });
  if (record.input.mode === 'browser' && !record.reviewContinuation && !record.resolvedCheckMode && !explicitCodeScopeAnswer(record)) {
    return { ...clarify('Which Check mode should I use?'), questionOptions: ['Code', 'Code and Browser'] };
  }
  const inventory = evidence.find(item => item.id === 'module:' + record.projectId);
  if (!inventory) return clarify('Send the folder name without the saved Check or problem attachment so I can scope the Review to that folder.');
  const { roots, rootCount, count } = JSON.parse(inventory.text) as { roots: string[]; rootCount: number; count: number };
  const sources = evidence.filter(item => item.id.startsWith('module-source:') && item.artifactId && !item.unavailable);
  if (!count) return clarify('I couldn’t match that module to a saved repository folder. Which folder should I review?');
  if (rootCount > 1) return clarify(`Which folder should I review? I found these matches:\n\n${roots.map(root => `- \`${root.replaceAll('`', '')}\``).join('\n')}`);
  if (sources.length !== count) return clarify('That module exceeds the scoped Review limit. Which subfolder should I review?');
  return { action: 'code', citations: [inventory.id], scope: sources.map(item => item.artifactId!),
    reply: `**Code Review scope**\n\n- Folder or file: \`${roots[0].replaceAll('`', '')}\`\n- Saved repository files: **${count}**${record.resolvedCheckMode === 'both' ? '\n- Browser: test the requested behavior in the app.' : ''}` };
}

function recallProjectName(record: ConversationRequest, evidence: Evidence[], earlierTurns: Evidence[]): unknown {
  const text = record.input.text;
  const earlier = earlierTurns.at(-1);
  const inventory = evidence.find(item => item.id === 'project:' + record.projectId);
  if (!earlier || !inventory || !/\brepeat\b[^.!?]*\b(?:exact\s+)?project name\b[^.!?]*\b(?:previous|preceding|last)\s+(?:reply|answer|response)\b/i.test(text)) return null;
  const name: unknown = JSON.parse(inventory.text).name;
  const prior: unknown = JSON.parse(earlier.text).reply;
  if (typeof name !== 'string' || !name.trim() || typeof prior !== 'string' || !prior.includes(name)) return null;
  const excerpt = JSON.stringify(name).slice(1, -1);
  if (excerpt.length < 2 || excerpt.length > 512 || !earlier.text.includes(excerpt)) return null;
  return { action: 'explain', reply: name, scope: [], citations: [earlier.id], claims: [{ citation: earlier.id, excerpt }] };
}

function browserFallbackScope(evidence: Evidence[], record: ConversationRequest, clarification?: ReturnType<typeof clarifiedBrowserTarget>) {
  const text = conversationExecutionText(record);
  const browserOnly = /\b(?:browser[- ]only|only (?:in the )?browser)\b/i.test(text);
  const excludesCode = /\b(?:no|skip|exclude|without|do not (?:run|start)|don['’]t (?:run|start))\s+(?:a\s+|the\s+)?(?:code|static)\b/i.test(text);
  if (record.input.mode !== 'both' || browserOnly || excludesCode) return [];
  const targets = browserTargets(evidence, text, clarification);
  const paths = new Set(targets.flatMap(target => target.paths));
  return [...new Set(evidence.flatMap(item => {
    if (!item.artifactId || item.unavailable) return [];
    const path: unknown = JSON.parse(item.text).path;
    return typeof path === 'string' && paths.has(path.replace(/\\/g, '/').replace(/^\.\//, '')) ? [item.artifactId] : [];
  }))];
}

function eventStage(patch: Partial<ConversationRequest>) {
  if (patch.questions?.some(question => question.answer)) return 'question_answered';
  if (patch.state) return patch.state;
  if (patch.input) return 'permission_changed';
  if (patch.selectedOption !== undefined) return 'question_answered';
  if (patch.context) return 'context_resolved';
  if (patch.action) return 'scope_validated';
  if (patch.executionSources) return 'current_sources_frozen';
  if (patch.verificationBindings) return 'criteria_bound';
  if (patch.reviewId || patch.autoTestId) return 'child_admitted';
  return 'checkpoint';
}

function saveClarification(record: ConversationRequest, text: string, options: string[] = [], purpose?: ConversationQuestion['purpose']) {
  const question: ConversationQuestion = { id: randomUUID(), createdAt: new Date().toISOString(), text, options, ...(purpose && { purpose }) };
  return { questions: [...(record.questions ?? []), question], pendingQuestionId: question.id,
    questionOptions: options, selectedOption: undefined };
}

export class ConversationRuntime {
  private workerId = randomUUID();
  private active = new Map<string, AbortController>();
  private pending = new Set<Promise<unknown>>();
  private writes = new Map<string, Promise<unknown>>();
  async accept(projectId: string, input: ConversationInput, deps: ConversationDeps) {
    await deps.authorize(projectId);
    const now = new Date().toISOString();
    const resolvedCheckMode = !input.replyToTurnId && (!input.references.length || requestsExplicitCodeCheck(input.text) || requestsCodeReviewWithoutBrowser(input.text))
      ? namedReviewCheckMode(input.text, input.mode, input.permission) : undefined;
    const record: ConversationRequest = {
      ...(resolvedCheckMode && { resolvedCheckMode }),
      id: input.id, projectId, ownerId: deps.ownerId, input, inputHash: hash(input), revision: 0,
      state: 'accepted', workerId: this.workerId, leaseUntil: new Date(Date.now() + 120_000).toISOString(),
      policyVersion: CONVERSATION_POLICY_VERSION, createdAt: now, updatedAt: now, events: [{ stage: 'accepted', at: now }],
    };
    if (!await deps.store.create(record)) {
      const existing = await deps.store.get(projectId, input.id);
      if (!existing || existing.ownerId !== deps.ownerId || existing.inputHash !== record.inputHash) throw new DynamicContractError(409, 'This request ID was already used for another message.');
      return this.reconcile(existing, deps);
    }
    this.start(record, deps, false);
    return record;
  }
  async reconcile(record: ConversationRequest, deps: ConversationDeps) {
    if (record.ownerId !== deps.ownerId) return record;
    if (record.workerId !== this.workerId && record.leaseUntil && Date.parse(record.leaseUntil) > Date.now()) return record;
    if (!terminal.has(record.state) && record.state !== 'awaiting_permission' && !this.active.has(record.id)) {
      return this.patch(record, { state: 'interrupted', error: 'The request was interrupted. Send a new request to continue.' }, deps);
    }
    return record;
  }
  private async patch(record: ConversationRequest, patch: Partial<ConversationRequest>, deps: ConversationDeps,
    event?: Pick<ConversationRequest['events'][number], 'stage' | 'activity'>) {
    const write = (this.writes.get(record.id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const heartbeat = Object.keys(patch).length === 1 && patch.leaseUntil !== undefined;
      if (heartbeat && (terminal.has(record.state) || record.state === 'awaiting_permission')) return record;
      const next = { ...record, ...patch, revision: record.revision + 1, updatedAt: new Date().toISOString(),
        events: heartbeat ? record.events : [...record.events, { stage: eventStage(patch), ...event, at: new Date().toISOString(),
          ...(patch.input ? { permission: patch.input.permission } : {}) }] };
      if (terminal.has(next.state) || next.state === 'awaiting_permission') delete next.leaseUntil;
      if (!await deps.store.update(next, record.revision)) throw new DynamicContractError(409, 'The request changed. Reload its saved state.');
      Object.assign(record, next);
      if (!next.leaseUntil) delete record.leaseUntil;
      return record;
    });
    this.writes.set(record.id, write);
    try { return await write; } finally { if (this.writes.get(record.id) === write) this.writes.delete(record.id); }
  }
  async confirm(record: ConversationRequest, revision: number, deps: ConversationDeps) {
    if (record.ownerId !== deps.ownerId || record.state !== 'awaiting_permission' || revision !== record.revision || record.input.replyToTurnId) throw new DynamicContractError(409, 'The request changed. Review its scope again.');
    await deps.authorize(record.projectId);
    await this.patch(record, { state: 'running', workerId: this.workerId, leaseUntil: new Date(Date.now() + 120_000).toISOString() }, deps);
    this.start(record, deps, true);
    return record;
  }
  async answerQuestion(record: ConversationRequest, submission: AnswerConversationQuestionInput, deps: ConversationDeps, askFirst = false) {
    if (record.ownerId !== deps.ownerId) throw new DynamicContractError(409, 'This question is unavailable.');
    const { revision, questionId, answer } = submission;
    const question = pendingConversationQuestion(record)
      ?? record.questions?.find(item => item.id === questionId);
    if (!question || questionId !== question.id || question.skippedAt) throw new DynamicContractError(409, 'This question changed. Check the saved response.');
    const checkModeQuestion = isCheckModeQuestion(question.text, question.options);
    let answerText: string;
    if (answer?.kind === 'option') {
      if (!Number.isInteger(answer.selectedOption) || question.options[answer.selectedOption] === undefined) {
        throw new DynamicContractError(400, 'Choose one of the saved options.');
      }
      answerText = question.options[answer.selectedOption];
    } else if (answer?.kind === 'custom') {
      if (checkModeQuestion) throw new DynamicContractError(400, 'Choose Code or Code and Browser.');
      answerText = typeof answer.text === 'string' ? answer.text.trim() : '';
      if (!answerText || answerText.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(answerText)) {
        throw new DynamicContractError(400, 'Enter a short answer to the question.');
      }
    } else throw new DynamicContractError(400, 'Choose an option or enter a custom answer.');
    if (submission.automatic && (answer.kind !== 'option' || answer.selectedOption !== 0 || requestsExplicitCodeCheck(record.input.text))) {
      throw new DynamicContractError(400, 'Automatic answers may choose only the recommended option.');
    }
    await deps.authorize(record.projectId);
    const existingAnswer = question.answer;
    const selectedOption = answer.kind === 'option' ? answer.selectedOption : undefined;
    const codeReview = answer.kind === 'option' && isCodeReviewChoice(question.text, answerText);
    const legacyCodeContinuation = !record.questions?.length && record.selectedOption === selectedOption
      && selectedOption !== undefined && codeReview && !record.reviewContinuation;
    if (existingAnswer && !legacyCodeContinuation) {
      if (sameQuestionAnswer(existingAnswer, answer)) return record;
      throw new DynamicContractError(409, 'This question already has an answer.');
    }
    if (record.state !== 'completed' || record.revision !== revision
      || record.pendingQuestionId && record.pendingQuestionId !== question.id) {
      throw new DynamicContractError(409, 'This question changed. Check the saved response.');
    }

    const automatic = submission.automatic === true;
    let checkReference: ConversationReference | undefined;
    if (submission.checkReference !== undefined) {
      [checkReference] = parseConversationInput({ ...record.input, references: [submission.checkReference], referenceLabels: undefined }).references;
      if (automatic || answer.kind !== 'custom' || !asksWhichSavedCheck(question.text)
        || !checkReference.checkId || checkReference.checkId !== answerText.toLowerCase()) {
        throw new DynamicContractError(400, 'Select a saved Check from the current project.');
      }
    } else if (!automatic && answer.kind === 'custom' && asksWhichSavedCheck(question.text)
      && CHECK_ID.test(answerText) && deps.projectContext) {
      const context = await deps.projectContext(record, AbortSignal.timeout(15_000));
      checkReference = findSavedCheckReference(context, answerText.toLowerCase());
    }
    const answeredAt = new Date().toISOString();
    const savedAnswer: ConversationQuestionAnswer = { kind: answer.kind, text: answerText,
      ...(answer.kind === 'option' ? { selectedOption: answer.selectedOption } : {}), automatic, answeredAt };
    const answeredQuestion: ConversationQuestion = { ...question, answer: savedAnswer };
    const questions = [...(record.questions ?? []).filter(item => item.id !== question.id), answeredQuestion];
    const sourceText = record.input.text;
    const continuationText = `${sourceText}\n\nCentinel asked: ${question.text}\nAnswer: ${answerText}`;
    const continuation = { questionId: question.id, question: question.text, answer: answerText, answerKind: answer.kind, automatic, text: continuationText,
      ...(checkReference && { selectedSavedCheck: true as const }) };

    const saveAnswerPatch = async (patch: Partial<ConversationRequest>) => {
      try { return { record: await this.patch(record, { questions, pendingQuestionId: undefined,
        selectedOption, questionOptions: question.options, ...patch }, deps), applied: true }; }
      catch (error) {
        if (!(error instanceof DynamicContractError) || error.status !== 409) throw error;
        const latest = await deps.store.get(record.projectId, record.id);
        const saved = latest?.questions?.find(item => item.id === question.id)?.answer;
        if (latest?.ownerId === deps.ownerId && sameQuestionAnswer(saved, answer)) return { record: latest, applied: false };
        throw error;
      }
    };

    if (answer.kind === 'custom' && requestsFullCheck(answerText) && !record.input.replyToTurnId) {
      return (await saveAnswerPatch({ action: 'explain', replyFormat: 'markdown',
        reply: 'Use **Run a full check** in the project header to start the combined Code and Browser check.' })).record;
    }

    if ((codeReview || checkModeQuestion) && !record.reviewId && !record.autoTestId) {
      let source: ConversationRequest | undefined;
      let historyUnavailable = false;
      try { source = await this.findQuestionReviewSource(record, deps); }
      catch (error) {
        if (!(error instanceof DynamicContractError) || error.status !== 503) throw error;
        historyUnavailable = true;
      }
      const reviewContinuation = { question: question.text, ...(source ? { sourceRequestId: source.id, text: source.input.text } : {}) };
      if (!source) {
        const reply = `${historyUnavailable ? 'I couldn’t load the earlier scope. ' : ''}Which repository folder should I review? Reply with **Review** followed by the folder path, for example **Review cypress**.`;
        if (questions.length >= MAX_QUESTIONS_PER_TURN) {
          return (await saveAnswerPatch({ continuation, reviewContinuation, action: 'explain', replyFormat: 'markdown',
            reply: 'Send a new message with **Review** followed by the repository folder or file path.', questionOptions: [] })).record;
        }
        const saved = await saveAnswerPatch({ continuation, reviewContinuation, action: 'clarify', reply,
          ...saveClarification({ ...record, questions } as ConversationRequest, reply) });
        return saved.record;
      }
      const saved = await saveAnswerPatch({ continuation, reviewContinuation,
        resolvedCheckMode: checkModeQuestion && selectedOption === 1 ? 'both' : 'code',
        reply: undefined, replyFormat: undefined, replyOrigin: undefined,
        answerUnavailable: undefined, action: undefined, citations: undefined, scope: undefined, state: 'accepted', workerId: this.workerId,
        leaseUntil: new Date(Date.now() + 120_000).toISOString(),
        ...(askFirst || source.id !== record.id ? { input: { ...record.input, permission: 'ask' as const } } : {}) });
      if (!saved.applied) return saved.record;
      this.start(record, deps, false);
      return record;
    }

    if (record.reviewId || record.autoTestId) return (await saveAnswerPatch({ continuation })).record;
    const saved = await saveAnswerPatch({ continuation, reply: undefined, replyFormat: undefined,
      replyOrigin: undefined, answerUnavailable: undefined, action: undefined, citations: undefined, scope: undefined,
      questionOptions: [], selectedOption,
      ...(question.purpose === 'code_scope' && answer.kind === 'custom' && codeScopeAnswerText(answerText) && { resolvedCheckMode: 'code' as const }),
      ...(askFirst || checkReference ? { input: { ...record.input,
        ...(askFirst && { permission: 'ask' as const }),
        ...(checkReference && { references: [checkReference], referenceLabels: undefined }) } } : {}),
      state: 'accepted', workerId: this.workerId,
      leaseUntil: new Date(Date.now() + 120_000).toISOString() });
    if (!saved.applied) return saved.record;
    this.start(record, deps, false);
    return record;
  }
  async skipQuestion(record: ConversationRequest, questionId: string, revision: number, deps: ConversationDeps) {
    if (record.ownerId !== deps.ownerId) throw new DynamicContractError(409, 'This question is unavailable.');
    await deps.authorize(record.projectId);
    const settled = (current: ConversationRequest) => current.questions?.some(question =>
      question.id === questionId && (question.answer || question.skippedAt));
    if (settled(record)) return record;
    const question = pendingConversationQuestion(record);
    if (!question || question.id !== questionId || question.answer || record.state !== 'completed' || record.revision !== revision) {
      throw new DynamicContractError(409, 'This question changed. Check the saved response.');
    }
    const skipped = { ...question, skippedAt: new Date().toISOString() };
    const questions = record.questions?.length && record.pendingQuestionId
      ? record.questions.map(item => item.id === questionId ? skipped : item)
      : [...(record.questions ?? []), skipped];
    try {
      return await this.patch(record, { questions, pendingQuestionId: undefined }, deps, { stage: 'question_skipped' });
    } catch (error) {
      if (!(error instanceof DynamicContractError) || error.status !== 409) throw error;
      const latest = await deps.store.get(record.projectId, record.id);
      if (latest?.ownerId === deps.ownerId && settled(latest)) return latest;
      throw error;
    }
  }
  private async findQuestionReviewSource(record: ConversationRequest, deps: ConversationDeps) {
    if (record.input.references.length) return undefined;
    if (namedReviewScope(record.input.text)) return record;
    // A saved question can match a user's earlier explicit module request. Its wording never supplies scope by itself.
    const match = /^Which verification should I run for the ([\w./-]+) module\?$/i.exec(record.reply?.trim() ?? '');
    if (!match) return undefined;
    const module = match[1].toLowerCase();
    const candidates = (await deps.store.list(record.projectId, { ownerId: record.ownerId, createdAt: record.createdAt })).filter(item => item.projectId === record.projectId
      && item.ownerId === record.ownerId && item.createdAt < record.createdAt && !item.input.references.length
      && namedReviewScope(item.input.text) === module).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const latest = candidates[0];
    if (!latest || latest.createdAt === candidates[1]?.createdAt || latest.reviewId || latest.autoTestId
      || !['completed', 'failed', 'interrupted'].includes(latest.state)) return undefined;
    return latest;
  }
  async permission(projectId: string, permission: ConversationInput['permission'], deps: ConversationDeps) {
    const saved = deps.store.listActive ? await deps.store.listActive(projectId, deps.ownerId) : await deps.store.list(projectId);
    const records = new Map(saved.map(record => [record.id, record]));
    for (const record of this.activeRecords.values()) if (record.projectId === projectId) records.set(record.id, record);
    for (const stored of records.values()) {
      if (stored.ownerId !== deps.ownerId || !['accepted', 'planning', 'awaiting_permission', 'running'].includes(stored.state)) continue;
      const record = this.activeRecords.get(stored.id) ?? stored;
      const restrictive = permission === 'ask' && record.input.permission !== 'ask' && record.state === 'running';
      await this.patch(record, { input: { ...record.input, permission } }, deps);
      if (restrictive) await this.cancel(record, deps);
    }
  }
  private activeRecords = new Map<string, ConversationRequest>();
  async cancel(record: ConversationRequest, deps: ConversationDeps) {
    if (record.ownerId !== deps.ownerId) throw new DynamicContractError(409, 'Only the request owner can cancel it.');
    if (terminal.has(record.state)) return record;
    record = this.activeRecords.get(record.id) ?? record;
    await this.patch(record, { state: 'cancelled' }, deps);
    this.active.get(record.id)?.abort();
    try { await deps.cancel(record); } catch {
      await this.patch(record, { error: 'Cancellation was recorded. A child operation could not confirm cleanup. Refresh its saved execution.' }, deps);
    }
    return record;
  }
  private start(record: ConversationRequest, deps: ConversationDeps, confirmed: boolean) {
    const controller = new AbortController();
    this.active.set(record.id, controller);
    this.activeRecords.set(record.id, record);
    let heartbeatPending = false;
    const heartbeat = setInterval(() => {
      if (heartbeatPending || controller.signal.aborted) return;
      heartbeatPending = true;
      void deps.authorize(record.projectId).then(() => this.patch(record, { leaseUntil: new Date(Date.now() + 120_000).toISOString() }, deps))
        .catch(() => controller.abort()).finally(() => { heartbeatPending = false; });
    }, 10_000);
    heartbeat.unref();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
    const work = this.run(record, deps, signal, confirmed).finally(() => {
      clearInterval(heartbeat);
      if (this.active.get(record.id) === controller) { this.active.delete(record.id); this.activeRecords.delete(record.id); }
      this.pending.delete(work);
    });
    this.pending.add(work);
  }
  private async run(record: ConversationRequest, deps: ConversationDeps, signal: AbortSignal, confirmed: boolean) {
    let failureStage: NonNullable<ConversationRequest['failureStage']> = confirmed ? 'execution' : 'context';
    let validationReason: ConversationRequest['validationReason'];
    const checkpoint = async (patch: Partial<ConversationRequest>, event?: Pick<ConversationRequest['events'][number], 'stage' | 'activity'>, purpose?: ConversationQuestion['purpose']) => {
      signal.throwIfAborted();
      await deps.authorize(record.projectId);
      const nextState = patch.state ?? record.state;
      const nextAction = patch.action ?? record.action;
      const nextReply = patch.reply === undefined && Object.hasOwn(patch, 'reply') ? undefined : patch.reply ?? record.reply;
      const questions = patch.questions ?? record.questions ?? [];
      const pendingId = Object.hasOwn(patch, 'pendingQuestionId') ? patch.pendingQuestionId : record.pendingQuestionId;
      const pending = pendingId ? questions.find(question => question.id === pendingId && !question.answer) : undefined;
      if (nextState === 'completed' && nextAction === 'clarify' && nextReply?.trim() && !pending) {
        const existing = [...questions].reverse().find(question => !question.answer && !question.skippedAt);
        if (existing) patch = { ...patch, pendingQuestionId: existing.id };
        else if (questions.some(question => question.answer && (
          question.text.trim().replace(/\s+/g, ' ').toLowerCase() === nextReply.trim().replace(/\s+/g, ' ').toLowerCase()
          || asksWhichSavedCheck(question.text) && asksWhichSavedCheck(nextReply)))) {
          patch = { ...patch, action: 'explain', pendingQuestionId: undefined, questionOptions: [], citations: [], scope: [], replyFormat: 'markdown',
            reply: asksWhichSavedCheck(nextReply)
              ? 'I couldn’t match that answer to a saved Check. Use **@** to attach the Check to a new message.'
              : 'I couldn’t use that answer to resolve the question. Send a new message with your goal and the relevant details or attachments.' };
        } else if (questions.length < MAX_QUESTIONS_PER_TURN) {
          patch = { ...patch, ...saveClarification({ ...record, ...patch, questions }, nextReply,
            patch.questionOptions ?? record.questionOptions ?? [], purpose) };
        } else {
          patch = { ...patch, action: 'explain', pendingQuestionId: undefined, questionOptions: [], replyFormat: 'markdown',
            reply: 'I still need a detail to continue. Send a new message with your goal and this detail.\n\n' + nextReply };
        }
      }
      await this.patch(record, patch, deps, event);
    };
    try {
      const text = conversationRequestText(record);
      const authorityText = conversationExecutionText(record);
      const resumed = !!record.continuation;
      const approval = !confirmed && !resumed && !record.input.replyToTurnId && conversationApproval(record.input.text);
      if (approval) {
        const reply = approval === 'code'
          ? 'Which folder should I review in Code mode? Name the repository folder or attach the files and ask for a Code Review.'
          : 'What should I run? For a Code Review, name the repository folder or file. For a Browser Check, tell me which behavior you want to verify.';
        await checkpoint({ state: 'completed', action: 'clarify', reply });
        return;
      }
      if (!confirmed && !resumed && !record.input.replyToTurnId && !record.input.references.length
        && deps.coverage && asksForProjectCoverage(record.input.text)) {
        await checkpoint({ state: 'planning' });
        failureStage = 'context';
        const reply = await deps.coverage(record.projectId, signal);
        await checkpoint({ state: 'completed', action: 'explain', reply, replyFormat: 'markdown', citations: [], scope: [] });
        return;
      }
      if (!confirmed && !resumed && !record.input.replyToTurnId && asksForProjectStatus(record.input.text)
        && record.input.references.length <= 1 && record.input.references.every(ref => !ref.artifactId && !ref.findingId && !ref.testId)) {
        const current = record.input.references.length ? await deps.resolve(record.projectId, record.input.references, signal, text) : [];
        await checkpoint({ ...presentCheckStatus(current), state: 'completed' });
        return;
      }
      const scopeQuestion = !confirmed && (!resumed || record.continuation?.selectedSavedCheck) && !record.input.replyToTurnId
        && asksForSavedCheckScope(record.input.text) && record.input.references.every(ref =>
          (ref.reviewId || ref.autoTestId) && !ref.artifactId && !ref.findingId && !ref.testId);
      if (scopeQuestion && !record.input.references.length) {
        await checkpoint({ state: 'completed', action: 'clarify', citations: [], scope: [],
          reply: 'Which saved Check do you mean? Use @ to attach the Check so I can read its saved scope.' });
        return;
      }
      if (!scopeQuestion && deps.held(record.projectId)) { await checkpoint({ state: 'paused', failureReason: 'assessment_hold', error: 'AI assessment is paused. Send a new request after resuming.' }); return; }
      if (!confirmed) {
        await checkpoint({ state: 'planning' });
        const targetId = record.input.replyToTurnId;
        if (!resumed && !targetId && !record.input.references.length && previousReplyRequested(record.input.text)) {
          await checkpoint(await quotePreviousReply(record, deps.store));
          return;
        }
        if (!resumed && !targetId && !record.input.references.length && olderReplyRequested(record.input.text)) {
          await checkpoint({ action: 'clarify', reply: 'Paste the earlier reply you mean so I can use the right one.',
            citations: [], scope: [], state: 'completed' });
          return;
        }
        if (targetId) await checkpoint({}, { stage: 'loading_quoted_reply' });
        const selected = targetId ? await loadExplicitReply(record, deps.store) : null;
        if (targetId && !selected) {
          await checkpoint({ replyTo: { turnId: targetId, status: 'unavailable' }, action: 'clarify',
            reply: 'That earlier reply is unavailable. Select another reply or send the question with the relevant evidence.',
            citations: [], scope: [], state: 'completed' });
          return;
        }
        const prior = selected?.evidence;
        if (prior && !record.input.references.length
          && (previousReplyRequested(record.input.text) || olderReplyRequested(record.input.text))) {
          await checkpoint({ replyTo: { turnId: targetId!, status: 'resolved' }, action: 'explain', reply: prior.text,
            ...(selected?.replyFormat === 'markdown' && { replyFormat: 'markdown' as const }), citations: [prior.id], scope: [], state: 'completed' });
          return;
        }
        if (record.input.references.length || namedReviewScope(authorityText)) await checkpoint({}, { stage: 'loading_request_context' });
        const current = await deps.resolve(record.projectId, record.input.references, signal, authorityText);
        const evidence = prior ? [...current, prior] : current;
        const promptLength = compactCanonicalJson({ request: text, mode: record.reviewContinuation ? 'code' : record.input.mode, evidence, earlierTurns: [] }).length;
        if (promptLength > MAX_CONTEXT_CHARACTERS) {
          await checkpoint({ state: 'failed', failureStage: 'context', failureReason: 'context_limit', error: 'The selected evidence exceeds the context limit.' });
          return;
        }
        // An explicitly selected Reply to always takes priority over ambient recent-turn recall.
        const projectIdentity = !prior && !record.continuation && !record.input.references.length
          && /^(?:what(?:['’]s| is) the (?:current )?(?:project|repository|repo)(?: name)?|(?:which|what) (?:project|repository|repo) (?:am I|are we) (?:in|on|working on)|(?:name|identify) (?:the|this) current (?:project|repository|repo))[?.!]?$/i.test(text.trim())
          ? current.find(item => item.id === 'project:' + record.projectId) : undefined;
        const currentProjectName: unknown = projectIdentity ? JSON.parse(projectIdentity.text).name : undefined;
        if (projectIdentity && typeof currentProjectName === 'string' && currentProjectName.trim()) {
          await checkpoint({ state: 'completed', action: 'explain', reply: currentProjectName,
            replyOrigin: 'saved_evidence', citations: [projectIdentity.id], scope: [] });
          return;
        }
        const scopedCodeAnswer = explicitCodeScopeAnswer(record);
        const namedReview = prior || record.continuation && !record.reviewContinuation && !scopedCodeAnswer ? null : planNamedReview(record, current);
        const { earlierTurns, recall, reviewPath } = scopeQuestion ? { earlierTurns: [], recall: undefined, reviewPath: undefined }
          : await recallEarlierTurns(record, deps.store, MAX_RECALL_CHARACTERS);
        const preceding = earlierTurns.at(-1);
        if (preceding && !prior && !resumed && !record.input.references.length
          && /^why (?:is|was) (?:it|that|the (?:source |code )?excerpt) (?:missing|unavailable)[?.!]*$/i.test(text.trim())
          && JSON.parse(preceding.text).originalExcerptUnavailable === true) {
          await checkpoint({ state: 'completed', action: 'explain', replyOrigin: 'saved_recall', recall,
            reply: 'Centinel couldn’t verify the original source excerpt for the finding you attached. The saved evidence doesn’t show why the excerpt couldn’t be verified.',
            citations: [preceding.id], scope: [] });
          return;
        }
        const defaultCheckExplanation = /^(?:explain|summarize)\s+(?:(?:the\s+)?(?:attached|selected)|this|that)\s+(?:saved\s+)?check[.!?]?$/i.test(text);
        const defaultProblemExplanation = /^(?:explain|summarize)\s+(?:(?:the\s+)?(?:attached|selected)|this|that)\s+(?:saved\s+)?problem[.!?]?$/i.test(text);
        const asksBrowserCount = /^how many failed browser assertions(?: (?:can we confirm|were recorded)(?: (?:for|in) (?:this|the) (?:saved )?(?:combined )?check)?)?(?:,? and (?:what did the browser leave incomplete|which browser tests are incomplete))?[.!?]?$/i.test(text)
          && record.input.references.length === 1 && record.input.references.every(ref => ref.autoTestId && !ref.testId && !ref.findingId && !ref.artifactId);
        const browserCoverage = !prior && asksBrowserCount ? presentBrowserCoverage(current) : null;
        const savedOverview = !prior && record.input.references.every(reference => defaultProblemExplanation
          ? reference.findingId || reference.testId
          : defaultCheckExplanation && (reference.reviewId || reference.autoTestId) && !reference.findingId && !reference.testId);
        const objectiveOnly = !prior && isSavedObjectiveOnlyQuestion(text)
          && record.input.references.some(reference => reference.reviewId || reference.autoTestId)
          && record.input.references.every(reference => !reference.findingId && !reference.testId && !reference.artifactId);
        const savedSelection = record.input.references.length
          ? presentSavedSelection(current, savedOverview || objectiveOnly || scopeQuestion, scopeQuestion ? record.input.text : text) : null;
        const attachmentNames = resolveAttachmentNames(record.input.references, current);
        const resolvedReferences = (savedSelection?.explanation?.sections ?? []).flatMap(section => section.evidenceId && section.title
          ? [{ id: section.evidenceId, label: section.title.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160) }] : []).slice(0, 6);
        record.input.references.forEach((reference, index) => {
          const id = reference.artifactId ? `artifact:${reference.artifactId}` : reference.findingId ? `finding:${reference.findingId}`
            : reference.testId ? `browser:${reference.autoTestId}:${reference.testId}` : reference.reviewId ? `review:${reference.reviewId}`
              : reference.autoTestId ? `browser:${reference.autoTestId}` : undefined;
          const combinedId = reference.reviewId && reference.autoTestId && !reference.findingId && !reference.testId
            ? `check:${reference.checkId && uuid.test(reference.checkId) ? reference.checkId : `${reference.reviewId}:${reference.autoTestId}`}` : undefined;
          if (id && !resolvedReferences.some(item => item.id === id || item.id === combinedId)
            && current.some(item => item.id === id && (!reference.artifactId || !item.unavailable))) {
            const label = attachmentNames[index];
            if (label) resolvedReferences.push({ id, label });
          }
        });
        if (prior && targetId) resolvedReferences.push({ id: `conversation:${targetId}`, label: 'Quoted reply' });
        const sourceCount = current.filter(item => item.artifactId && !item.unavailable).length;
        await checkpoint({ context: current.map(({ text: _, ...item }) => item), recall,
          ...(attachmentNames.some(Boolean) ? { resolvedAttachmentNames: attachmentNames } : {}),
          ...(prior && targetId ? { replyTo: { turnId: targetId, status: 'resolved' } as const } : {}),
          ...(savedSelection?.explanation ? { explanation: savedSelection.explanation } : {}) }, {
          stage: 'context_resolved', activity: { count: sourceCount, references: resolvedReferences },
        });
        const asksAboutMissingExcerpt = !prior && !record.continuation
          && record.input.references.length === 1 && Boolean(record.input.references[0]?.findingId)
          && /^\s*(?:where|is|why|can (?:I|you)|show|explain)\b/i.test(text)
          && /\b(?:excerpt|source snippet|code snippet)\b/i.test(text)
          && !/\b(?:run|start|rerun|verify|retest)\b/i.test(text)
          && savedSelection?.explanation?.sections.some(section => section.problem?.evidenceUnavailable);
        if (scopeQuestion && !savedSelection) {
          await checkpoint({ state: 'completed', action: 'clarify', citations: [], scope: [],
            reply: 'The scope for that saved Check is unavailable. Use @ to select a saved Check with available evidence.' });
          return;
        }
        if (savedSelection && (savedOverview || browserCoverage || objectiveOnly || scopeQuestion || asksAboutMissingExcerpt)) {
          await checkpoint({ ...savedSelection, ...((browserCoverage || objectiveOnly) && { replyFormat: 'markdown' }),
            ...(browserCoverage && { reply: browserCoverage }), replyOrigin: 'saved_evidence', state: 'completed' });
          return;
        }
        failureStage = 'planning';
        const clarifiedTarget = clarifiedBrowserTarget(record);
        const projectOnlyBrowser = !prior && !record.input.references.length && record.input.mode !== 'code' && record.resolvedCheckMode !== 'code'
          && current.length === 1 && current[0].id === `project:${record.projectId}`;
        let browserTargetFromUser = false;
        if (projectOnlyBrowser) {
          try { browserTargetFromUser = browserTargets(current, authorityText, clarifiedTarget).length === 1; }
          catch { /* The request needs either a positive user assertion or the full-check workflow. */ }
        }
        const directNamedReview = namedReview?.action === 'code'
          && (scopedCodeAnswer || record.resolvedCheckMode === 'both' || /\bfeature[.!?]?$/i.test(authorityText.trim()))
          ? { ...namedReview, executionIntent: 'current_request' } : null;
        const recalled = prior ? null : recallProjectName(record, current, earlierTurns);
        let raw: unknown;
        try {
          if (namedReview?.action !== 'clarify' && !directNamedReview && !recalled) await checkpoint({}, { stage: 'preparing_answer' });
          raw = (namedReview?.action === 'clarify' ? namedReview : directNamedReview) ?? recalled ?? await deps.plan(record, evidence, signal, earlierTurns);
        } catch (error) {
          if (!savedSelection || prior || signal.aborted || !(error instanceof ReviewCancelledError)) throw error;
          await checkpoint({ ...savedSelection, replyOrigin: 'saved_evidence', answerUnavailable: true, state: 'completed' });
          return;
        }
        failureStage = 'validation';
        let savedReply = false;
        let plan: ConversationPlan;
        const proposal = raw as (Partial<ConversationPlan> & { executionIntent?: unknown; nextStep?: unknown }) | null;
        const proposedAction = proposal?.action;
        const proposesRun = proposedAction === 'code' || proposedAction === 'browser';
        const userRequestedRun = proposal?.executionIntent === 'current_request' || (proposal?.executionIntent === 'custom_answer'
          && record.continuation?.answerKind === 'custom' && !record.continuation.automatic);
        if (!prior && !namedReview && proposedAction === 'clarify' && proposal?.nextStep === 'code_scope' && !record.input.references.length) {
          await checkpoint({ state: 'completed', action: 'clarify',
            reply: reviewPath
              ? `For this topic, you previously specified \`${reviewPath}\`. To review that scope again, enter \`Review ${reviewPath}\`. You can also provide a different path.`
              : CODE_SCOPE_QUESTION,
            replyFormat: 'markdown', citations: [], scope: [], questionOptions: [] }, undefined, 'code_scope');
          return;
        }
        if (!prior && !namedReview && proposedAction === 'clarify' && proposal?.nextStep === 'full_check' && projectOnlyBrowser && !browserTargetFromUser) {
          await checkpoint({ state: 'completed', action: 'explain', reply: BROWSER_SCOPE_GUIDANCE,
            replyFormat: 'markdown', citations: [], scope: [], questionOptions: [] });
          return;
        }
        if (record.continuation?.selectedSavedCheck && proposedAction === 'clarify'
          && typeof proposal?.reply === 'string' && asksWhichSavedCheck(proposal.reply) && savedSelection) {
          savedReply = true;
          plan = { ...savedSelection, reply: `I found the saved Check. The requested detail could not be verified from its saved results.\n\n${savedSelection.reply}` };
        } else if (record.continuation?.selectedSavedCheck && proposesRun) {
          plan = { action: 'explain', reply: 'The saved Check is attached. Send a separate request to run a new Check.', citations: [], scope: [] };
        } else if (prior && proposesRun) {
          plan = { action: 'clarify', reply: 'A Reply to request cannot start a check. Send a separate Check request with the intended evidence.', citations: [], scope: [] };
        } else if (proposedAction === 'browser' && (requestsExplicitCodeCheck(record.input.text) || requestsCodeReviewWithoutBrowser(authorityText))) {
          plan = { action: 'clarify', reply: 'Which repository folder or file should I review for this Code check?', citations: [], scope: [] };
        } else if (proposesRun && !userRequestedRun) {
          plan = { action: 'clarify', reply: 'Do you want me to run a check? Tell me what to verify, or ask for an explanation.', citations: [], scope: [] };
        } else {
          try {
            // A Browser test the person described with only the project record as evidence needs no citation (the
            // target comes from their own words). A citation of that project record alone adds no fact, so an
            // unmatched quote on it must not reject the request (alpha finding, 6 Dec 2026).
            const projectOnlyCitation = proposedAction === 'browser' && browserTargetFromUser && Array.isArray(proposal?.citations) && proposal.citations.length > 0
              && proposal.citations.every(id => id === `project:${record.projectId}`);
            const checked = projectOnlyCitation ? { ...(raw as object), citations: [], claims: [] } : raw;
            plan = namedReview && (namedReview.action === 'clarify' || proposedAction === 'code')
              ? namedReview : validatePlanWithLiteralRecall(checked, record, evidence, earlierTurns, browserTargetFromUser);
          } catch (error) {
            if (error instanceof ConversationValidationError) {
              validationReason = error.reason;
              console.warn(`[conversation] Response validation rejected request ${record.id} (${validationReason}).`);
              // Alpha finding (6 Dec 2026): a click-through request such as "click Records, then Login" has no target the
              // conversation can verify. Say what it can check instead of failing the request.
              if (proposedAction === 'browser' && projectOnlyBrowser && !browserTargetFromUser
                && ['citation_missing', 'quote_unmatched', 'citation_unknown'].includes(validationReason)) {
                await checkpoint({ state: 'completed', action: 'explain', citations: [], scope: [], replyFormat: 'markdown',
                  questionOptions: [], reply: BROWSER_SCOPE_GUIDANCE });
                return;
              }
              if (proposesRun && validationReason === 'scope_unbound') {
                await checkpoint({ state: 'completed', action: 'clarify', replyFormat: 'markdown', reply: proposedAction === 'browser'
                  ? 'Which page should I open, and what quoted text should it show?' : CODE_SCOPE_QUESTION });
                return;
              }
            }
            if (!savedSelection) throw error;
            savedReply = true;
            plan = savedSelection;
          }
        }
        const requested = requestedConversationMode(record);
        if (requested && (plan.action === 'code' || plan.action === 'browser') && plan.action !== requested) {
          failureStage = 'planning';
          const clarification = await deps.plan(record, evidence, signal, earlierTurns, requested) as Partial<ConversationPlan> | null;
          failureStage = 'validation';
          plan = { action: 'clarify', reply: 'What would you like Centinel to do next?', citations: [], scope: [] };
          if (clarification?.action === 'clarify') {
            try {
              plan = validateConversationPlan(clarification, evidence, record.input.mode, earlierTurns);
            } catch (error) {
              if (!(error instanceof ConversationValidationError)) throw error;
            }
          }
        }
        if (prior && plan.action !== 'clarify' && record.input.references.length > 0
          && !plan.citations.some(id => current.some(item => item.id === id && (!item.unavailable || id === visualReadFor(raw))))) {
          plan = { action: 'clarify', reply: 'I could not ground that answer in the newly selected evidence. Select a readable attachment or say if you mean only the earlier reply.',
            citations: [], scope: [] };
        }
        if (plan.action === 'code' && evidence.some(item => item.id.startsWith('review:') && JSON.parse(item.text).omittedSourceCount > 0)) {
          plan = { action: 'clarify', reply: 'This saved Check covers more source files than a scoped follow-up can verify. Attach the specific problems or source files to check.', citations: [], scope: [] };
        }
        if (plan.action === 'browser') {
          try {
            browserTargets(evidence, authorityText, clarifiedTarget);
          } catch {
            plan = resumed
              ? { action: 'explain', reply: BROWSER_SCOPE_GUIDANCE, citations: [], scope: [], questionOptions: [] }
              : { action: 'clarify', reply: 'Which page or behavior should I verify in the browser, and what should the page show when it works?', citations: [], scope: [] };
          }
        }
        if ((plan.action === 'explain' || plan.action === 'suggest')
          && savedSelection?.explanation?.sections.some(section => section.problem?.evidenceUnavailable)
          && !plan.reply.includes(SOURCE_EXCERPT_UNAVAILABLE)) {
          plan = { ...plan, reply: `${SOURCE_EXCERPT_UNAVAILABLE} This answer uses the saved details.\n\n${plan.reply}` };
        }
        const fallbackScope = plan.action === 'browser' ? browserFallbackScope(evidence, record, clarifiedTarget) : [];
        const scopeIds = new Set(plan.scope);
        const scopePaths = plan.action === 'code' ? [...new Set(current.flatMap(item => {
          if (!item.artifactId || item.unavailable || !scopeIds.has(item.artifactId)) return [];
          let path: unknown;
          try { path = JSON.parse(item.text)?.path; } catch { return []; }
          return typeof path === 'string' ? [path.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 400)] : [];
        }))] : [];
        await checkpoint({ ...plan, replyFormat: plan.replyFormat ?? 'markdown',
          ...(savedReply ? { replyOrigin: 'saved_evidence', answerUnavailable: true, validationReason } : recalled && !namedReview ? { replyOrigin: 'saved_recall' } : {}),
          ...(fallbackScope.length ? { fallbackScope } : {}) }, scopePaths.length ? { stage: 'scope_validated', activity: { scopePaths } } : undefined);
        if (!['code', 'browser'].includes(plan.action)) { await checkpoint({ state: 'completed' }); return; }
        if (record.input.permission === 'ask' || record.continuation?.automatic) {
          await checkpoint({ state: 'awaiting_permission' });
          return;
        }
        await checkpoint({ state: 'running' });
      }
      failureStage = 'execution';
      signal.throwIfAborted();
      if (record.input.replyToTurnId && ['code', 'browser'].includes(record.action ?? '')) {
        await checkpoint({ state: 'completed', action: 'clarify', reply: 'A Reply to request cannot start a check. Send a separate Check request with the intended evidence.', citations: [], scope: [] });
        return;
      }
      if (deps.held(record.projectId)) {
        await checkpoint({ state: 'paused', failureStage, failureReason: 'assessment_hold', error: 'AI assessment was paused before execution. Send a new request after resuming.' });
        return;
      }
      if (deps.beforeCheck && !record.readiness && !record.reviewId && !record.autoTestId) {
        await checkpoint({ readiness: { state: 'checking' } }, { stage: 'checking_project_sources' });
        const readiness = await deps.beforeCheck(record.projectId, signal).catch(async error => {
          if (!signal.aborted) await checkpoint({ readiness: { state: 'unavailable', missing: [] } }, { stage: 'checked_project_sources' });
          throw error;
        });
        await checkpoint({ readiness }, { stage: 'checked_project_sources' });
        if (readiness.state === 'paused') {
          await checkpoint({ state: 'paused', failureStage, failureReason: 'provider_paused',
            error: 'The assessment paused before the check started. Start a new request after provider access is restored.' });
          return;
        }
      }
      try {
        await deps.execute(record, signal, checkpoint);
      } catch (error) {
        if (!(error instanceof ConversationBrowserStartupError) || record.action !== 'browser' || record.input.mode !== 'both' || !record.fallbackScope?.length) throw error;
        await checkpoint({ action: 'code', scope: record.fallbackScope, fallbackReason: 'browser_startup',
          state: record.input.permission === 'ask' || record.continuation?.automatic ? 'awaiting_permission' : 'running' });
        if (record.state === 'awaiting_permission') return;
        await deps.execute(record, signal, checkpoint);
      }
      await checkpoint({ state: 'completed' });
    } catch (error) {
      if (signal.aborted) return;
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      const paused = /quota|credit|billing|rate_limit|capacity|assessment_paused|provider_paused|provider_unavailable/.test(code);
      const missingReference = failureStage === 'context' && record.input.references.length > 0
        && error instanceof DynamicContractError && error.status === 404;
      const failureReason = paused ? 'provider_paused' : code === 'conversation_context_limit' ? 'context_limit' : missingReference ? 'missing_reference'
        : error instanceof ConversationBrowserStartupError ? 'browser_startup' : undefined;
      try { await this.patch(record, { state: paused ? 'paused' : 'failed', failureStage,
        ...(validationReason ? { validationReason } : {}),
        ...(failureReason ? { failureReason } : {}),
        error: paused ? (code === 'provider_paused' && record.action === 'browser' && error instanceof Error
          ? error.message : 'The provider paused this request. Resume through a new request when available.')
          : code === 'conversation_context_limit' ? 'The project, saved Checks, recent conversation, and selected evidence exceed the conversation context limit. Try a message with less attached evidence.'
          : missingReference ? 'An attached record is unavailable. Reattach the saved Check or problem and send a new message.'
          : error instanceof ConversationBrowserStartupError ? 'The app could not start. Inspect the saved Browser attempt or try again after the app starts.'
            : 'This request could not finish. Its saved evidence and child executions remain available.' }, deps); } catch { /* failed checkpoint remains nonterminal for interruption recovery */ }
    }
  }
  async close() {
    for (const controller of this.active.values()) controller.abort();
    await Promise.allSettled(this.pending);
  }
}
