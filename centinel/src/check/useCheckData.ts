import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import type { AutoTestSession } from '../autotest/types';
import type { ReviewHarnessTrace } from '../reviewHarness';
import type { EvidenceSufficiencyAssessment, Finding, Requirement, StaticSession } from '../types';
import { browserStartupFailed, checkProblemSummary, buildCheckResult, hasCoverageGaps, isTerminal, type CheckResult } from './result';
import { reviewLiveView, type ReviewLiveView } from './live';
import { updateCheck } from './store';
import type { CheckRecord } from './types';

export type CheckData = {
  review: StaticSession | null;
  findings: Finding[];
  trace: ReviewHarnessTrace | null;
  autoTest: AutoTestSession | null;
  requirements: Requirement[];
  result: CheckResult;
  live: ReviewLiveView;
  loadError: string | null;
  requirementsState?: 'loading' | 'ready' | 'unavailable';
  evidenceLoaded?: boolean;
  evidenceAssessment?: EvidenceSufficiencyAssessment | null;
};

const REVIEW_POLL_MS = 3000;
const BROWSER_POLL_MS = 2000;

/** Polls the saved records behind one check until both parts reach a final state. */
export function useCheckData(check: CheckRecord | undefined, savedBrowserSession?: AutoTestSession, readOnly = false): CheckData | null {
  const [review, setReview] = useState<StaticSession | null>(null);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [trace, setTrace] = useState<ReviewHarnessTrace | null>(null);
  const [evidenceAssessment, setEvidenceAssessment] = useState<EvidenceSufficiencyAssessment | null>(null);
  const [loadedAutoTest, setAutoTest] = useState<AutoTestSession | null>(null);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [requirementsState, setRequirementsState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const projectId = check?.projectId;
  const reviewId = check?.reviewId;
  const autoTestId = check?.autoTestId;
  const currentBrowserSession = savedBrowserSession?.id === autoTestId && savedBrowserSession?.projectId === projectId ? savedBrowserSession : undefined;
  const hasBrowserSession = !!currentBrowserSession;
  const autoTest = currentBrowserSession ?? loadedAutoTest;
  const findingsLoadedFor = useRef<string | null>(null);

  useEffect(() => { setReview(null); setFindings([]); setTrace(null); setEvidenceAssessment(null); findingsLoadedFor.current = null; }, [reviewId]);
  useEffect(() => { setAutoTest(null); }, [autoTestId]);

  useEffect(() => {
    if (!projectId || !reviewId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const session = await api.getStaticSession(projectId, reviewId);
        if (!active) return;
        setReview(session);
        setLoadError(null);
        const running = ['queued', 'prepared', 'running'].includes(session.status);
        if (running) {
          const nextTrace = await api.getReviewHarness(projectId, reviewId).catch(() => null);
          if (active && nextTrace) setTrace(nextTrace);
        } else if (findingsLoadedFor.current !== `${reviewId}:${session.status}`) {
          const [nextFindings, nextTrace] = await Promise.all([
            api.listStaticFindings(projectId, reviewId),
            api.getReviewHarness(projectId, reviewId).catch(() => null),
          ]);
          if (!active) return;
          setFindings(nextFindings);
          if (nextTrace) setTrace(nextTrace);
          findingsLoadedFor.current = `${reviewId}:${session.status}`;
          if (typeof api.getReviewEvidenceSufficiency === 'function') {
            void api.getReviewEvidenceSufficiency(projectId, reviewId).then(next => {
              if (active && next?.reviewId === reviewId && next.projectId === projectId) setEvidenceAssessment(next);
            }).catch(() => undefined);
          }
        }
        if (running && active) timer = setTimeout(tick, REVIEW_POLL_MS);
      } catch {
        if (!active) return;
        setLoadError('Centinel could not refresh this check. It will keep trying.');
        timer = setTimeout(tick, REVIEW_POLL_MS * 2);
      }
    };
    void tick();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [projectId, reviewId]);

  useEffect(() => {
    if (!projectId || !autoTestId || hasBrowserSession) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const session = await api.autoTest(projectId, autoTestId);
        if (!active) return;
        setAutoTest(session);
        if (['reading', 'starting', 'exploring', 'planning', 'testing', 'summarizing'].includes(session.stage)) timer = setTimeout(tick, BROWSER_POLL_MS);
      } catch {
        if (active) timer = setTimeout(tick, BROWSER_POLL_MS * 3);
      }
    };
    void tick();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [projectId, autoTestId, hasBrowserSession]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    setRequirementsState('loading');
    const load = async () => {
      if (reviewId && typeof api.getReviewTraceability === 'function') {
        const snapshot = await api.getReviewTraceability(projectId, reviewId);
        if (snapshot.status !== 'available' || snapshot.projectId !== projectId || snapshot.sessionId !== reviewId) throw new Error('Frozen requirements unavailable');
        if (review?.scope?.requirementIds?.some(id => !snapshot.records.some(record => record.requirementId === id))) throw new Error('Selected frozen requirements unavailable');
        return snapshot.records.map(record => ({
          id: record.requirementId, projectId, title: record.title, description: record.description,
          category: record.category, priority: '', createdAt: record.capturedAt,
        }));
      }
      return typeof api.listRequirements === 'function' ? api.listRequirements(projectId) : [];
    };
    void load().then(items => {
      if (active) { setRequirements(items); setRequirementsState('ready'); }
    }).catch(() => {
      if (active) { setRequirements([]); setRequirementsState('unavailable'); }
    });
    return () => { active = false; };
  }, [projectId, review?.status, autoTest?.stage]);

  const result = useMemo(() => check ? buildCheckResult({ check, review, findings, autoTest, requirements, evidenceAssessment }) : null, [check, review, findings, autoTest, requirements, evidenceAssessment]);
  const live = useMemo(() => reviewLiveView(review, trace), [review, trace]);

  // Record the outcome once so the sidebar can show it without loading every check.
  const reviewReady = !reviewId || review?.id === reviewId;
  const browserReady = !autoTestId || autoTest?.id === autoTestId;
  const fallbackCheckId = !readOnly && check?.mode === 'both' && ['running', 'done'].includes(check.phase)
    && browserReady && browserStartupFailed(autoTest) ? check.id : undefined;
  useEffect(() => {
    if (fallbackCheckId) updateCheck(fallbackCheckId, { mode: 'code', requestedMode: 'both' });
  }, [fallbackCheckId]);

  useEffect(() => {
    if (readOnly || !check || !result || !['running', 'done'].includes(check.phase) || !reviewReady || !browserReady) return;
    if (!result.finished || !isTerminal(result.codeState) || !isTerminal(result.browserState)) return;
    if (reviewId && review && !['queued', 'prepared', 'running'].includes(review.status) && findingsLoadedFor.current === null) return;
    const summary = { ...checkProblemSummary(result), coverageIncomplete: hasCoverageGaps(result) };
    if (check.phase === 'done') {
      if (check.problemCount === undefined || check.problemCount === summary.problemCount
        && (check.highProblemCount !== summary.highProblemCount || check.problemRisk !== summary.problemRisk || check.coverageIncomplete !== summary.coverageIncomplete)) {
        updateCheck(check.id, summary);
      }
      return;
    }
    updateCheck(check.id, { phase: 'done', ...summary, finishedAt: new Date().toISOString() });
  }, [readOnly, check, result, reviewReady, browserReady, reviewId, review, autoTest, autoTestId]);

  if (!check || !result) return null;
  const evidenceLoaded = reviewReady && browserReady && (!reviewId || !review
    || ['queued', 'prepared', 'running'].includes(review.status) || findingsLoadedFor.current === `${reviewId}:${review.status}`);
  return { review, findings, trace, autoTest, requirements, result, live, loadError, requirementsState, evidenceLoaded, evidenceAssessment };
}
