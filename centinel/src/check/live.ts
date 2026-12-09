import type { ReviewHarnessTrace } from '../reviewHarness';
import { parseReviewProgress } from '../reviewViewModel';
import type { StaticSession } from '../types';

/**
 * What the code review is doing right now, read from its saved progress and
 * harness journal (DESIGN.md §4.2). Nothing here is estimated: the file line is
 * the file of the batch the Review reported starting (review_assessment_batch_started),
 * or, for older Reviews without that event, the entry file of the next planned
 * batch that has not finished. Live problems come from the Review's validated
 * finding events, including locations when the event provides them.
 */
export type ReviewLiveView = {
  stageLabel: string;
  currentFiles: string[];
  workers: Array<{
    worker: number;
    batchId: string;
    batchName: string;
    batchNumber?: number;
    batchCount?: number;
    filePath: string | null;
  }>;
  batchesDone: number;
  batchesTotal: number | null;
  problems: Array<{ key: string; title: string; location: string | null; documentIssue?: true }>;
};

/** Model analysis runs documents, then behaviours, then remaining files (assessmentPhase). */
const PHASE_TEXT: Record<string, string> = {
  documents: 'Reading the documents',
  behaviors: 'Reading the code',
  environment: 'Checking settings and other files',
};

const STAGE_TEXT: Record<string, string> = {
  starting: 'Getting ready',
  freezing_sources: 'Saving a copy of the files',
  indexing_context: 'Indexing the project',
  deterministic_analysis: 'Running rule checks',
  model_analysis: 'Reading the code',
  persisting_evidence: 'Saving the results',
  provider_paused: 'Paused',
  complete: 'Finished',
};

export function reviewStageLabel(review: StaticSession | null): string {
  if (!review) return 'Getting ready';
  if (review.status === 'queued' || review.status === 'prepared') return 'Waiting to start';
  const progress = parseReviewProgress(review.progressJson) as (ReturnType<typeof parseReviewProgress> & { stage?: string }) | null;
  const stage = progress?.stage ?? progress?.currentStage;
  if (stage === 'model_analysis' && progress?.assessmentPhase && PHASE_TEXT[progress.assessmentPhase]) return PHASE_TEXT[progress.assessmentPhase];
  return (stage && STAGE_TEXT[stage]) || 'Reading the code';
}

type PlannedBatch = { id: string; featureIds: string[] };

export function reviewLiveView(review: StaticSession | null, trace: ReviewHarnessTrace | null): ReviewLiveView {
  const events = trace?.events ?? [];
  const isAssessmentBatchFinished = (event: typeof events[number]) => event.event === 'review_assessment_batch_finished'
    && ['verified', 'unverified', 'interrupted'].includes(String(event.detail?.outcome));
  let planned: PlannedBatch[] = [];
  const reviewEvents = events.filter(event => event.reviewId === review?.id);
  const workerBatchIds = new Set(reviewEvents.flatMap(event => event.event === 'review_assessment_batch_started'
    && typeof event.detail?.batchId === 'string'
    && typeof event.detail.worker === 'number' && Number.isSafeInteger(event.detail.worker) && event.detail.worker >= 1 && event.detail.worker <= 3
    ? [event.detail.batchId] : []));
  const finished = new Set(reviewEvents.flatMap(event => isAssessmentBatchFinished(event)
    && typeof event.detail?.batchId === 'string' ? [event.detail.batchId] : []));
  const retractedPreviewIds = new Set(reviewEvents.flatMap(event => {
    if (event.event !== 'review_candidate_support_conflict') return [];
    return [event.detail?.candidateId, event.detail?.priorCandidateId]
      .filter((id): id is string => typeof id === 'string' && Boolean(id.trim()));
  }));
  for (const event of reviewEvents) {
    if (!['review_analysis_batch_saved', 'review_analysis_batch_unverified', 'review_batch_cache_reused'].includes(event.event)
      || typeof event.detail?.batchId !== 'string' || workerBatchIds.has(event.detail.batchId)) continue;
    finished.add(event.detail.batchId);
  }
  const problems = new Map<string, ReviewLiveView['problems'][number]>();
  const candidateProblems = new Map<string, ReviewLiveView['problems'][number]>();
  let started: { batchId: string; filePath: string | null } | null = null;
  const activeWorkers = new Map<number, ReviewLiveView['workers'][number]>();
  let workerReportedBatchCount: number | null = null;
  for (const event of events) {
    if (event.reviewId !== review?.id) continue;
    const detail = event.detail ?? {};
    if (event.event === 'review_batches_planned' && Array.isArray(detail.batches)) {
      planned = (detail.batches as unknown[]).flatMap(raw => {
        const batch = raw as { id?: unknown; featureIds?: unknown };
        return typeof batch?.id === 'string' ? [{ id: batch.id, featureIds: Array.isArray(batch.featureIds) ? batch.featureIds.filter((id): id is string => typeof id === 'string') : [] }] : [];
      });
    } else if (event.event === 'review_assessment_batch_started' && typeof detail.batchId === 'string') {
      const batchId = detail.batchId;
      const filePath = typeof detail.filePath === 'string' && detail.filePath ? detail.filePath : null;
      started = { batchId, filePath };
      const worker = detail.worker;
      if (typeof detail.batchCount === 'number' && Number.isSafeInteger(detail.batchCount) && detail.batchCount > 0 && detail.batchCount <= 257) {
        workerReportedBatchCount ??= detail.batchCount;
      }
      // A finished row can sort before its start when Supabase timestamps tie.
      // In that case the finish is authoritative and the late start stays closed.
      if (!finished.has(batchId) && typeof worker === 'number' && Number.isSafeInteger(worker) && worker >= 1 && worker <= 3) {
        activeWorkers.set(worker, {
          worker,
          batchId,
          batchName: typeof detail.batchName === 'string' && detail.batchName.trim() ? detail.batchName.trim() : 'a source batch',
          ...(typeof detail.batchNumber === 'number' && Number.isSafeInteger(detail.batchNumber) && detail.batchNumber > 0 ? { batchNumber: detail.batchNumber } : {}),
          ...(typeof detail.batchCount === 'number' && Number.isSafeInteger(detail.batchCount) && detail.batchCount > 0 ? { batchCount: detail.batchCount } : {}),
          filePath,
        });
      }
    } else if (['review_analysis_batch_saved', 'review_analysis_batch_unverified', 'review_batch_cache_reused', 'review_assessment_batch_finished'].includes(event.event) && typeof detail.batchId === 'string') {
      const terminal = isAssessmentBatchFinished(event)
        || ['review_analysis_batch_saved', 'review_analysis_batch_unverified', 'review_batch_cache_reused'].includes(event.event) && !workerBatchIds.has(detail.batchId);
      if (terminal) {
        finished.add(detail.batchId);
        for (const [worker, active] of activeWorkers) {
          if (active.batchId === detail.batchId) activeWorkers.delete(worker);
        }
        if (started?.batchId === detail.batchId) started = null;
      }
    } else if (event.event === 'review_candidate_support_conflict') {
      for (const id of [detail.candidateId, detail.priorCandidateId]) {
        if (typeof id === 'string') candidateProblems.delete(id);
      }
    } else if (event.event === 'review_live_finding_titles' && detail.provisional !== true) {
      const rows: unknown[] = Array.isArray(detail.issues) ? detail.issues
        : Array.isArray(detail.titles) ? detail.titles.map(title => ({ title })) : [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const issue = row as { key?: unknown; title?: unknown; filePath?: unknown; lineNumber?: unknown; category?: unknown };
        if (typeof issue.title !== 'string' || !issue.title.trim()) continue;
        const title = issue.title.trim();
        const location = typeof issue.filePath === 'string' && issue.filePath.trim()
          ? [issue.filePath, typeof issue.lineNumber === 'number' && Number.isSafeInteger(issue.lineNumber) && issue.lineNumber > 0
            ? issue.lineNumber : null].filter(part => part !== null).join(':')
          : null;
        const key = JSON.stringify([title, location]);
        const problem = { key, title, location, ...(typeof issue.category === 'string' && /\bdocument\b/i.test(issue.category.replace(/[_-]/g, ' ')) ? { documentIssue: true as const } : {}) };
        const candidateId = typeof issue.key === 'string' && issue.key.trim() ? issue.key : null;
        if (candidateId) {
          if (!retractedPreviewIds.has(candidateId)) candidateProblems.set(candidateId, problem);
        } else {
          problems.set(key, problem);
        }
      }
    }
  }
  const features = new Map((trace?.analysisMap?.features ?? []).map(feature => [feature.id, feature]));
  const next = planned.find(batch => !finished.has(batch.id));
  const startedFile = started && !finished.has(started.batchId) ? started.filePath : null;
  const workers = [...activeWorkers.values()].sort((left, right) => left.worker - right.worker);
  const workerFiles = [...new Set(workers.flatMap(worker => worker.filePath ? [worker.filePath] : []))].slice(0, 3);
  const currentFiles = workers.length ? workerFiles : startedFile ? [startedFile] : next ? [...new Set(next.featureIds.flatMap(id => features.get(id)?.entryPoints.map(point => point.filePath) ?? []))].slice(0, 3) : [];
  const running = review ? ['queued', 'prepared', 'running'].includes(review.status) : false;
  const batchesTotal = planned.length || workerReportedBatchCount || null;
  const batchesDone = planned.length ? planned.filter(batch => finished.has(batch.id)).length : finished.size;
  const visibleProblems = new Map(problems);
  for (const [candidateId, problem] of candidateProblems) {
    if (!retractedPreviewIds.has(candidateId)) visibleProblems.set(problem.key, problem);
  }
  return {
    stageLabel: reviewStageLabel(review),
    currentFiles: running ? currentFiles : [],
    workers: running ? workers : [],
    batchesDone: batchesTotal === null ? batchesDone : Math.min(batchesDone, batchesTotal),
    batchesTotal,
    problems: [...visibleProblems.values()],
  };
}
