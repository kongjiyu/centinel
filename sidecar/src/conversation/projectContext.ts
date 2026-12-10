import type { SupabaseClient } from '@supabase/supabase-js';
import { CentinelApplicationRepository } from '../applicationRepository.js';
import type { ConversationInput, ConversationReference, ConversationRequest } from './types.js';

export const CHECK_ID = /^(?:(?:request|saved-review|browser-turn)-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export type ProjectConversationContext = {
  project: { id: string; name: string; description: string | null; workspacePath?: string };
  checks: Array<{ id: string; code?: [id: string, state: string]; browser?: [id: string, state: string] }>;
};

export async function loadProjectConversationContext(client: SupabaseClient, record: ConversationRequest, signal: AbortSignal): Promise<ProjectConversationContext> {
  const { projectId, ownerId } = record;
  const [project, reviews, browser, requests] = await Promise.all([
    new CentinelApplicationRepository(client, ownerId).getProject(projectId),
    readPages<{ id: string; status: string }>((after, limit) => client.from('review_sessions').select('id,status')
      .eq('project_id', projectId).gt('id', after).order('id').limit(limit).abortSignal(signal)),
    readPages<{ id: string; stage: string }>((after, limit) => client.from('audit_events').select('id,stage:payload->session->>stage')
      .eq('project_id', projectId).eq('entity_type', 'dynamic_autonomous').eq('event_type', 'dynamic_autonomous_session')
      .gt('id', after).order('id').limit(limit).abortSignal(signal)),
    readPages<{ id: string; reviewId: string | null; autoTestId: string | null }>((after, limit) => client.from('audit_events')
      .select('id,reviewId:payload->request->>reviewId,autoTestId:payload->request->>autoTestId')
      .eq('project_id', projectId).eq('actor_id', ownerId).eq('entity_type', 'project_conversation').eq('event_type', 'project_conversation_request')
      .or('payload->request->>reviewId.not.is.null,payload->request->>autoTestId.not.is.null')
      .gt('id', after).order('id').limit(limit).abortSignal(signal)),
  ]);
  signal.throwIfAborted();
  if (!project) throw new Error('Project unavailable.');
  return {
    project: { id: project.id, name: project.name, description: project.description ?? null,
      ...(project.ownerId === ownerId && project.workspacePath ? { workspacePath: project.workspacePath } : {}) },
    checks: projectCheckInventory(reviews, browser, record.input.deviceChecks ?? [], requests),
  };
}

async function readPages<T extends { id: string }>(page: (after: string, limit: number) =>
  PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  const limit = 500;
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const result = await page(after, limit);
    if (result.error || !result.data) throw new Error('Saved Check inventory is unavailable.');
    rows.push(...result.data);
    if (result.data.length < limit) return rows;
    after = result.data[result.data.length - 1].id;
  }
}

export function projectCheckInventory(
  reviews: Array<{ id: string; status: string }>, sessions: Array<{ id: string; stage: string }>,
  deviceChecks: NonNullable<ConversationInput['deviceChecks']>, requests: Array<{ id: string; reviewId: string | null; autoTestId: string | null }>,
): ProjectConversationContext['checks'] {
  const codeStates = new Map(reviews.map(row => [row.id, row.status]));
  const browserStates = new Map(sessions.map(row => [row.id, row.stage]));
  const linkedCode = new Set<string>();
  const linkedBrowser = new Set<string>();
  const checks: ProjectConversationContext['checks'] = [];
  for (const link of [...deviceChecks, ...requests.map(row => ({ id: 'request-' + row.id, reviewId: row.reviewId, autoTestId: row.autoTestId }))]) {
    const code = link.reviewId && codeStates.get(link.reviewId);
    const browser = link.autoTestId && browserStates.get(link.autoTestId);
    if (link.reviewId && !code || link.autoTestId && !browser || !code && !browser) continue;
    checks.push({ id: link.id, ...(code && { code: [link.reviewId!, code] }), ...(browser && { browser: [link.autoTestId!, browser] }) });
    if (link.reviewId) linkedCode.add(link.reviewId);
    if (link.autoTestId) linkedBrowser.add(link.autoTestId);
  }
  for (const [id, state] of codeStates) if (!linkedCode.has(id)) checks.push({ id: 'saved-review-' + id, code: [id, state] });
  for (const [id, state] of browserStates) if (!linkedBrowser.has(id)) checks.push({ id: 'browser-turn-' + id, browser: [id, state] });
  return [...new Map(checks.map(check => [check.id, check])).values()];
}

export function findSavedCheckReference(context: ProjectConversationContext, id: string): ConversationReference | undefined {
  const exact = context.checks.find(check => check.id === id);
  if (exact) return { checkId: exact.id, ...(exact.code && { reviewId: exact.code[0] }), ...(exact.browser && { autoTestId: exact.browser[0] }) };
  if (id.startsWith('request-')) return;
  const child = id.replace(/^(?:saved-review|browser-turn)-/, '');
  if (!id.startsWith('browser-turn-') && context.checks.some(check => check.code?.[0] === child)) return { reviewId: child };
  if (!id.startsWith('saved-review-') && context.checks.some(check => check.browser?.[0] === child)) return { autoTestId: child };
}
