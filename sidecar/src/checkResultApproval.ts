import { createHash } from 'node:crypto';
import type { AuthenticatedRequest } from './auth/gateway.js';
import { SupabaseAutoTestStore } from './dynamic/autonomous/store.js';
import { SupabaseStaticReviewRepository } from './review/supabaseRepository.js';

const idPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const codeActive = new Set(['queued', 'prepared', 'running', 'blocked']);
const browserTerminal = new Set(['completed', 'failed', 'cancelled']);

export async function checkResultApproval(auth: AuthenticatedRequest, projectId: string, checkId: string,
  owner: boolean, target: Record<string, unknown>, action?: Record<string, unknown>) {
  const { mode, reviewId, autoTestId } = target;
  if (!/^(?:(?:request|saved-review|browser-turn)-)?[a-f\d-]+$/i.test(checkId) || checkId.length > 100
    || (mode !== 'code' && mode !== 'browser' && mode !== 'both')
    || [reviewId, autoTestId].some(id => id != null && (typeof id !== 'string' || !idPattern.test(id)))
    || (mode === 'code' && (!reviewId || autoTestId)) || (mode === 'browser' && (!autoTestId || reviewId))
    || (!reviewId && !autoTestId)) return { status: 400, body: { error: 'Invalid Check result.' } };
  if (action && !owner) return { status: 403, body: { error: 'Only the project owner can record a result decision.' } };

  const [review, browser] = await Promise.all([
    typeof reviewId === 'string' ? new SupabaseStaticReviewRepository(auth.client).getReview(reviewId) : null,
    typeof autoTestId === 'string' ? new SupabaseAutoTestStore(auth.client, auth.userId).get(projectId, autoTestId) : null,
  ]);
  if ((reviewId && review?.projectId !== projectId) || (autoTestId && !browser)) {
    return { status: 404, body: { error: 'Saved result unavailable.' } };
  }
  const reportableCode = review && ['pending_approval', 'approved', 'changes_requested', 'completed', 'success'].includes(review.status)
    || (review?.deterministicFindingCount ?? 0) + (review?.modelFindingCount ?? 0) > 0;
  const reportableBrowser = browser && (browser.stage === 'completed'
    || browser.tests.some(test => ['passed', 'failed', 'uncertain'].includes(test.state) && (test.runId || test.checkResults?.length || test.smoke?.pages.length || test.access?.pages.length)));
  if ((review && codeActive.has(review.status)) || (browser && !browserTerminal.has(browser.stage))
    || (!reportableCode && !reportableBrowser)) return { status: 200, body: { eligible: false, owner } };

  const result = {
    mode,
    code: review ? { id: review.id, status: review.status, revision: review.revision, sourceManifestId: review.sourceManifestId } : null,
    browser: browser ? { id: browser.id, stage: browser.stage,
      tests: browser.tests.map(({ id, runId, revisionId, state, checkResults, smoke, access }) => ({
        id, runId, revisionId, state,
        evidenceHash: createHash('sha256').update(JSON.stringify({ checkResults, smoke, access })).digest('hex'),
      })) } : null,
  };
  const revision = createHash('sha256').update(JSON.stringify(result)).digest('hex');
  const current = () => auth.client.from('check_result_approvals').select('decision,reason,decided_by,decided_at')
    .eq('project_id', projectId).eq('check_id', checkId).eq('result_revision', revision).maybeSingle();
  const response = async () => {
    const row = await current();
    if (row.error) throw new Error('Could not read result approval.');
    return { status: 200, body: { eligible: true, owner, revision,
      approval: row.data ? { decision: row.data.decision, reason: row.data.reason, actor: row.data.decided_by, at: row.data.decided_at } : null } };
  };
  if (!action) return response();
  if (action.revision !== revision) return { status: 409, body: { error: 'This result changed. Reopen it before recording a decision.' } };
  if (action.kind === 'request') {
    const insert = await auth.client.from('check_result_approvals').upsert({
      project_id: projectId, check_id: checkId, result_revision: revision, result,
    }, { onConflict: 'project_id,check_id,result_revision', ignoreDuplicates: true });
    if (insert.error) throw new Error('Could not request result approval.');
    return response();
  }

  const reason = typeof action.reason === 'string' ? action.reason.trim() : '';
  if (action.kind !== 'decide' || action.automatic !== false || (action.decision !== 'accepted' && action.decision !== 'rejected')
    || reason.length > 2000 || (action.decision === 'rejected' && !reason)) {
    return { status: 400, body: { error: 'Choose a decision explicitly and include a reason for rejection.' } };
  }
  const update = await auth.client.from('check_result_approvals').update({
    decision: action.decision, reason, decided_by: auth.userId, decided_at: new Date().toISOString(),
  }).eq('project_id', projectId).eq('check_id', checkId).eq('result_revision', revision).is('decision', null);
  if (update.error) throw new Error('Could not save the result decision.');
  const persisted = await response();
  const approval = 'approval' in persisted.body ? persisted.body.approval : null;
  if (approval?.decision !== action.decision || approval?.reason !== reason || approval?.actor !== auth.userId) {
    return { status: 409, body: { error: 'There is no pending decision for this result.' } };
  }
  return persisted;
}
