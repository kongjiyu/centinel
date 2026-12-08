import { plainReviewText } from '../reviewNarrative';
import { reviewHandover } from '../reviewHandover';
import { save } from '@tauri-apps/api/dialog';
import { writeTextFile } from '@tauri-apps/api/fs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, ExternalLink, History, List, MessageSquare, Paperclip, RotateCcw, Send, ShieldAlert, X } from 'lucide-react';
import { api } from '../api/client';
import { CommandPageHeader, StatusBadge } from '../components/CommandUI';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { readReviewActivityPreview, rememberReviewActivity } from '../reviewActivityCache';
import { ReviewIssues, ReviewTableAction, reviewIssueCategory, shortReviewIssueTitle, type LiveReviewIssue } from '../components/ReviewIssues';
import { effectiveFindingStatus } from '../findingStatus';
import { riskLevelRank } from '../riskPolicy';
import { featureDisplayName } from '../reviewFeatures';
import { buildReviewNarrative, formatReviewDuration, type ReviewNarrative } from '../reviewNarrative';
import { mergeReviewFindings, reviewEvidenceFindings, reviewTraceabilityFindings } from '../reviewEvidenceFindings';
import { groupFindings } from '../findingGroups';
import { rankFindingEvidence } from '../findingEvidenceRanking';
import type { ReviewHarnessTrace } from '../reviewHarness';
import { FindingsPanel, findingRiskLevel } from '../components/FindingsPanel';
import { findingToDynamicDraft } from '../dynamic/findingDraft';
import { Modal } from '../components/Modal';
import { reviewCoverageGaps, unverifiedPartLocation, unverifiedPartReason, type ReviewUnverifiedReason } from '../reviewCoverage';
import { suggestedLinkCount } from '../requirementLinks';
import {
  awaitsReviewDecision,
  reviewLifecycleTone,
  createReviewActivityViewModel,
  isExecutedReviewStatus,
  formatReviewTimestamp,
  parseReviewConfig,
  parseReviewProgress,
  truncateReviewSourceName,
  type ReviewLifecycleState,
} from '../reviewViewModel';
import type { EvidenceSufficiencyAssessment, Finding, Project, RequirementMapping, ReviewDecisionRecord, ReviewSourceManifest, ReviewTraceabilitySnapshot, Screen, StaticSession } from '../types';
import { PdfVisualCoverage } from '../components/PdfVisualCoverage';
import { formatEntityId } from '../utils/entityId';
import { reviewFailureMessage, userFacingError } from '../utils/userFacingError';
import './ReviewActivityScreen.css';

type Props = {
  accountId?: string | null;
  findingId?: string;
  initialTab?: 'Findings';
  projectId: string;
  sessionId: string;
  onNavigate: (screen: Screen) => void;
};

type EvidenceReadStatus = 'not-requested' | 'loading' | 'loaded' | 'unavailable' | 'failed';
type ReviewEvidenceReadState = {
  projectId: string | null;
  sessionId: string | null;
  findings: EvidenceReadStatus;
  sourceManifest: EvidenceReadStatus;
  traceability: EvidenceReadStatus;
};
type SupportiveDocument = { id: string; name: string };
type RetrySourceChoice = 'frozen' | 'latest';
type RetryRequest = { sourceChoice: RetrySourceChoice; idempotencyKey: string };

type TraceabilityState = 'complete' | 'incomplete' | 'missing';

function reportNamePart(value: string | undefined, fallback: string) {
  const cleaned = value?.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100)
    .replace(/[\uD800-\uDBFF]$/, '').replace(/[. ]+$/, '');
  return cleaned || fallback;
}

/** Collapse the validation dimensions into the single reviewer-facing state. */
export function traceabilityOverallState(states: TraceabilityState[]): TraceabilityState {
  if (states.includes('missing')) return 'missing';
  if (states.includes('incomplete')) return 'incomplete';
  return 'complete';
}

function decisionLabel(decision: ReviewDecisionRecord['decision']): string {
  if (decision === 'approved') return 'Approved review';
  if (decision === 'changes_requested') return 'Changes requested';
  return 'Comment';
}

function supportiveDocuments(config: Record<string, unknown>): SupportiveDocument[] {
  if (!Array.isArray(config.supportiveDocuments)) return [];
  return config.supportiveDocuments.flatMap((value, index) => {
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name) return [];
    return [{ id: typeof record.id === 'string' ? record.id : `supportive-document-${index}`, name }];
  });
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const separator = result.indexOf(',');
      resolve(separator >= 0 ? result.slice(separator + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function hasExplicitReviewScope(session: StaticSession): { artifacts: boolean; requirements: boolean } {
  const config = parseReviewConfig(session);
  const savedScope = (session.scope ?? {}) as Record<string, unknown>;
  const readIds = (value: unknown) => Array.isArray(value) && value.some(item => typeof item === 'string' && item.trim());
  return {
    artifacts: readIds(savedScope.artifactIds) || readIds(config.artifactIds) || readIds(config.selectedArtifactIds),
    requirements: readIds(savedScope.requirementIds) || readIds(config.requirementIds) || readIds(config.selectedRequirementIds),
  };
}

const EVIDENCE_GAP_PREVIEW = 3;
type EvidenceGap = EvidenceSufficiencyAssessment['gaps'][number];

/** Show gaps that share a title and next step once, so repeated per-requirement gaps stay readable. */
function groupEvidenceGaps(gaps: EvidenceGap[]): Array<{ title: string; remediation: string; gaps: EvidenceGap[] }> {
  const groups = new Map<string, { title: string; remediation: string; gaps: EvidenceGap[] }>();
  for (const gap of gaps) {
    const key = `${gap.title}\u0000${gap.remediation}`;
    const group = groups.get(key);
    if (group) group.gaps.push(gap);
    else groups.set(key, { title: gap.title, remediation: gap.remediation, gaps: [gap] });
  }
  return [...groups.values()];
}

function createRetryIdempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `retry-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function ReviewActivityScreen({ accountId, findingId, initialTab, projectId, sessionId, onNavigate }: Props) {
  const [project, setProject] = useState<Project | null>(null);
  const [session, setSession] = useState<StaticSession | null>(null);
  const [storedFindings, setFindings] = useState<Finding[]>([]);
  const [findingsError, setFindingsError] = useState<string | null>(null);
  const [evidenceReads, setEvidenceReads] = useState<ReviewEvidenceReadState>({
    projectId: null, sessionId: null, findings: 'not-requested', sourceManifest: 'not-requested', traceability: 'not-requested',
  });
  const evidenceRequestSequence = useRef(0);
  const screenRequestSequence = useRef(0);
  const activeScreenRead = useRef<{ identity: string; requestId: number } | null>(null);
  const [requirementMappings, setRequirementMappings] = useState<Record<string, RequirementMapping[]>>({});
  const [sourceManifest, setSourceManifest] = useState<ReviewSourceManifest | null>(null);
  const [traceabilitySnapshot, setTraceabilitySnapshot] = useState<ReviewTraceabilitySnapshot | null>(null);
  const [harnessTrace, setHarnessTrace] = useState<ReviewHarnessTrace | null>(null);
  const [harnessLoading, setHarnessLoading] = useState(false);
  const [harnessError, setHarnessError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<ReviewDecisionRecord[]>([]);
  const [decisionsError, setDecisionsError] = useState<string | null>(null);
  const [decisionOffset, setDecisionOffset] = useState(0);
  const [hasOlderDecisions, setHasOlderDecisions] = useState(false);
  const [loadingOlderDecisions, setLoadingOlderDecisions] = useState(false);
  const [olderDecisionsError, setOlderDecisionsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [composerFeedback, setComposerFeedback] = useState('');
  const [composerFiles, setComposerFiles] = useState<File[]>([]);
  const [sendingFeedback, setSendingFeedback] = useState(false);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryPanelOpen, setRetryPanelOpen] = useState(false);
  const [retryRequest, setRetryRequest] = useState<RetryRequest | null>(null);
  const [retrySubmissionError, setRetrySubmissionError] = useState<string | null>(null);
  const [startingIteration, setStartingIteration] = useState(false);
  const [preparedChild, setPreparedChild] = useState<StaticSession | null>(null);
  const [evidenceAssessment, setEvidenceAssessment] = useState<EvidenceSufficiencyAssessment | null>(null);
  const evidenceFindings = useMemo(() => session ? reviewEvidenceFindings(session, evidenceAssessment, sourceManifest?.artifacts) : [], [session, evidenceAssessment, sourceManifest]);
  const [contradictionDrafts, setContradictionDrafts] = useState<Record<string, { decision: 'authoritative_left' | 'authoritative_right' | 'not_conflict'; rationale: string }>>({});
  const [savingContradiction, setSavingContradiction] = useState<string | null>(null);
  const [contradictionNotice, setContradictionNotice] = useState<string | null>(null);
  const feedbackRef = useRef<HTMLTextAreaElement>(null);

  const loadReviewEvidence = useCallback(async () => {
    const requestId = ++evidenceRequestSequence.current;
    const identity = { projectId, sessionId };
    const isCurrent = () => evidenceRequestSequence.current === requestId;
    setEvidenceReads(previous => ({
      projectId,
      sessionId,
      findings: previous.projectId === projectId && previous.sessionId === sessionId && previous.findings === 'loaded' ? 'loaded' : 'loading',
      sourceManifest: previous.projectId === projectId && previous.sessionId === sessionId && previous.sourceManifest === 'unavailable' ? 'unavailable' : 'loading',
      traceability: previous.projectId === projectId && previous.sessionId === sessionId && previous.traceability === 'unavailable' ? 'unavailable' : 'loading',
    }));

    const readFindings = async () => {
      try {
        if (typeof api.listStaticFindings !== 'function') throw new Error('Findings endpoint is unavailable.');
        const nextFindings = await api.listStaticFindings(projectId, sessionId);
        if (!Array.isArray(nextFindings) || nextFindings.some(finding => !finding || finding.projectId !== projectId || finding.sessionId !== sessionId)) {
          throw new Error('Findings identity mismatch.');
        }
        if (!isCurrent()) return;
        setFindings(nextFindings);
        setFindingsError(null);
        setEvidenceReads(previous => isCurrent() ? { ...previous, ...identity, findings: 'loaded' } : previous);
      } catch (cause) {
        if (!isCurrent()) return;
        setFindingsError(userFacingError(cause, 'Findings could not be loaded.'));
        setEvidenceReads(previous => ({ ...previous, ...identity, findings: 'failed' }));
      }
    };

    const readSourceManifest = async () => {
      if (typeof api.getReviewSourceManifest !== 'function') {
        if (isCurrent()) setEvidenceReads(previous => ({ ...previous, ...identity, sourceManifest: 'unavailable' }));
        return;
      }
      try {
        const nextManifest = await api.getReviewSourceManifest(projectId, sessionId);
        if (!nextManifest || nextManifest.projectId !== projectId || nextManifest.sessionId !== sessionId
          || !['available', 'unavailable', 'incomplete'].includes(nextManifest.status)
          || !Array.isArray(nextManifest.sources)
          || (nextManifest.artifactCount !== null && typeof nextManifest.artifactCount !== 'number')
          || nextManifest.sources.some(source => source.sessionId !== sessionId)
          || (nextManifest.artifacts !== undefined && !Array.isArray(nextManifest.artifacts))
          || (Array.isArray(nextManifest.artifacts) && nextManifest.artifacts.some(artifact => !artifact || typeof artifact.id !== 'string' || typeof artifact.fileName !== 'string' || typeof artifact.filePath !== 'string' || typeof artifact.contentHash !== 'string'))
          || (Array.isArray(nextManifest.artifacts) && nextManifest.artifactCount !== null && nextManifest.artifactCount !== nextManifest.artifacts.length)) {
          throw new Error('Source manifest identity or shape is invalid.');
        }
        if (!isCurrent()) return;
        setSourceManifest(nextManifest);
        setEvidenceReads(previous => isCurrent() ? { ...previous, ...identity, sourceManifest: nextManifest.status === 'unavailable' ? 'unavailable' : 'loaded' } : previous);
      } catch {
        if (!isCurrent()) return;
        setEvidenceReads(previous => ({ ...previous, ...identity, sourceManifest: 'failed' }));
      }
    };

    const readTraceability = async () => {
      if (typeof api.getReviewTraceability !== 'function') {
        if (isCurrent()) setEvidenceReads(previous => ({ ...previous, ...identity, traceability: 'unavailable' }));
        return;
      }
      try {
        const nextSnapshot = await api.getReviewTraceability(projectId, sessionId);
        if (!nextSnapshot || nextSnapshot.projectId !== projectId || nextSnapshot.sessionId !== sessionId
          || !['available', 'unavailable'].includes(nextSnapshot.status)
          || !Array.isArray(nextSnapshot.records)
          || (nextSnapshot.status === 'available' && (!nextSnapshot.summary || ['complete', 'incomplete', 'missing', 'attention'].some(key => typeof nextSnapshot.summary?.[key as keyof typeof nextSnapshot.summary] !== 'number')))) {
          throw new Error('Traceability identity or shape is invalid.');
        }
        if (!isCurrent()) return;
        setTraceabilitySnapshot(nextSnapshot);
        setEvidenceReads(previous => isCurrent() ? { ...previous, ...identity, traceability: nextSnapshot.status === 'unavailable' ? 'unavailable' : 'loaded' } : previous);
      } catch {
        if (!isCurrent()) return;
        setEvidenceReads(previous => ({ ...previous, ...identity, traceability: 'failed' }));
      }
    };

    await Promise.all([readFindings(), readSourceManifest(), readTraceability()]);
  }, [projectId, sessionId]);

  const load = useCallback(async ({ silent = false, foreground = false }: { silent?: boolean; foreground?: boolean } = {}) => {
    const identity = `${projectId}:${sessionId}`;
    if ((silent || foreground) && activeScreenRead.current?.identity === identity) return;
    const loadRequestId = ++screenRequestSequence.current;
    activeScreenRead.current = { identity, requestId: loadRequestId };
    const isCurrentLoad = () => screenRequestSequence.current === loadRequestId;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [projectResult, sessionResult] = await Promise.all([
        api.project(projectId),
        api.getStaticSession(projectId, sessionId),
      ]);
      if (!isCurrentLoad()) return;
      if (sessionResult.projectId === projectId && sessionResult.id === sessionId) rememberReviewActivity(accountId, sessionResult);
      setProject(projectResult);
      setSession(sessionResult);
      // Show the workspace while evidence loads; its independent gate keeps
      // decisions disabled and makes a stalled evidence request discoverable.
      if (!silent) setLoading(false);
      await loadReviewEvidence();
      if (!isCurrentLoad()) return;

      try {
        const firstDecisions = await api.listReviewDecisions(projectId, sessionId);
        if (!isCurrentLoad()) return;
        setDecisions(firstDecisions);
        setDecisionOffset(firstDecisions.length);
        setHasOlderDecisions(firstDecisions.length === 50);
        setOlderDecisionsError(null);
        setDecisionsError(null);
      } catch (cause) {
        if (!isCurrentLoad()) return;
        setDecisions([]);
        setDecisionOffset(0);
        setHasOlderDecisions(false);
        setOlderDecisionsError(null);
        setDecisionsError(userFacingError(cause, 'Decision history could not be loaded.'));
      }

      if (typeof api.getReviewEvidenceSufficiency === 'function') {
        try {
          const value = await api.getReviewEvidenceSufficiency(projectId, sessionId);
          if (!isCurrentLoad()) return;
          setEvidenceAssessment(value?.reviewId === sessionId && value.projectId === projectId && Array.isArray(value.gaps) && Array.isArray(value.contradictions) ? value : null);
        }
        catch { if (isCurrentLoad()) setEvidenceAssessment(null); }
      }
      if (typeof api.listStaticSessions === 'function') {
        try {
          const children = (await api.listStaticSessions(projectId)).filter(item => item.parentSessionId === sessionId);
          if (!isCurrentLoad()) return;
          setPreparedChild(children.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null);
        } catch { /* child discovery is additive */ }
      }

      if (!silent) {
        // Traceability is an evidence view, so an unavailable mapping endpoint
        // should not prevent the review activity itself from loading. Older test
        // doubles and saved workspaces may not expose these optional calls yet.
        try {
          const nextRequirements = typeof api.listRequirements === 'function'
            ? await api.listRequirements(projectId)
            : [];
          if (!isCurrentLoad()) return;
          if (typeof api.listRequirementMappings === 'function') {
            const mappingEntries = await Promise.all(nextRequirements.map(async requirement => {
              try {
                return [requirement.id, await api.listRequirementMappings(projectId, requirement.id)] as const;
              } catch {
                return [requirement.id, []] as const;
              }
            }));
            if (!isCurrentLoad()) return;
            setRequirementMappings(Object.fromEntries(mappingEntries));
          } else {
            setRequirementMappings({});
          }
        } catch {
          if (!isCurrentLoad()) return;
          setRequirementMappings({});
        }
      }
    } catch (cause) {
      if (isCurrentLoad()) setError(userFacingError(cause, 'Review activity could not be loaded.'));
    } finally {
      if (activeScreenRead.current?.requestId === loadRequestId) activeScreenRead.current = null;
      if (isCurrentLoad() && !silent) setLoading(false);
    }
  }, [accountId, loadReviewEvidence, projectId, sessionId]);

  useEffect(() => {
    void load();
    return () => { screenRequestSequence.current += 1; };
  }, [load]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'hidden') {
        void load({ foreground: true, silent: session?.id === sessionId && session.projectId === projectId });
      }
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load, projectId, sessionId, session?.id, session?.projectId]);

  useEffect(() => () => { evidenceRequestSequence.current += 1; }, [projectId, sessionId]);

  // The durable runner records a flat checkpoint plus step events. Fetch its
  // evidence independently so legacy progress cannot hide the saved activity.
  useEffect(() => {
    let disposed = false;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setHarnessTrace(null);
    setHarnessError(null);
    setHarnessLoading(false);
    if (typeof api.getReviewHarness !== 'function') return;
    setHarnessLoading(true);
    const refresh = async () => {
      if (reading) return;
      reading = true;
      clearTimeout(timer);
      try {
        const trace = await api.getReviewHarness(projectId, sessionId);
        if (disposed) return;
        if (trace.review.id !== sessionId) throw new Error('Review history mismatch');
        setHarnessTrace(trace);
        setHarnessError(null);
        if (trace.review.status === 'queued' || trace.review.status === 'running') timer = setTimeout(() => void refresh(), 1500);
      } catch {
        if (!disposed) {
          setHarnessError('Saved execution details could not be loaded. Reopen the review to try again; finding evidence remains available.');
          if (session?.status === 'queued' || session?.status === 'running') timer = setTimeout(() => void refresh(), 3000);
        }
      } finally {
        reading = false;
        if (!disposed) setHarnessLoading(false);
      }
    };
    const refreshOnReturn = () => {
      if (document.visibilityState !== 'hidden') void refresh();
    };
    void refresh();
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [projectId, sessionId, session?.status]);

  useEffect(() => {
    if (!session || (session.status !== 'queued' && session.status !== 'running')) return undefined;
    const timer = setInterval(() => { void load({ silent: true }); }, 3000);
    return () => clearInterval(timer);
  }, [load, session?.status]);

  const loadOlderDecisions = async () => {
    if (loadingOlderDecisions || !hasOlderDecisions) return;
    setLoadingOlderDecisions(true);
    setOlderDecisionsError(null);
    try {
      const nextPage = await api.listReviewDecisions(projectId, sessionId, 50, decisionOffset);
      setDecisions(previous => {
        const seen = new Set(previous.map(decision => decision.id));
        return [...previous, ...nextPage.filter(decision => !seen.has(decision.id))];
      });
      setDecisionOffset(previous => previous + nextPage.length);
      setHasOlderDecisions(nextPage.length === 50);
    } catch {
      setOlderDecisionsError('Older decisions could not be loaded. Try again.');
    } finally {
      setLoadingOlderDecisions(false);
    }
  };

  const findings = useMemo(() => mergeReviewFindings(storedFindings, [
    ...evidenceFindings,
    ...(session && isExecutedReviewStatus(session.status) ? reviewTraceabilityFindings(session, traceabilitySnapshot, harnessTrace?.analysisMap, storedFindings) : []),
  ]), [storedFindings, evidenceFindings, session, traceabilitySnapshot, harnessTrace?.analysisMap]);
  const embeddedDecision = session?.currentDecision;
  const currentDecision = embeddedDecision && embeddedDecision.decision !== 'commented'
    ? embeddedDecision
    : decisions.find(decision => decision.decision !== 'commented') ?? null;
  const evidenceMatchesCurrent = evidenceReads.projectId === projectId && evidenceReads.sessionId === sessionId;
  const currentEvidenceReads = evidenceMatchesCurrent ? evidenceReads : {
    projectId: null, sessionId: null, findings: 'not-requested' as const,
    sourceManifest: 'not-requested' as const, traceability: 'not-requested' as const,
  };
  const viewModel = session
    ? createReviewActivityViewModel(session, findings, decisions, currentDecision)
    : null;
  const state = viewModel?.state ?? 'In progress';
  const narrative = useMemo(() => session ? buildReviewNarrative({
    session, trace: harnessTrace, findings, findingsError, findingsLoading: currentEvidenceReads.findings === 'not-requested' || currentEvidenceReads.findings === 'loading',
    assessment: evidenceAssessment, traceability: traceabilitySnapshot, decision: currentDecision,
  }) : null, [session, harnessTrace, findings, findingsError, currentEvidenceReads.findings, evidenceAssessment, traceabilitySnapshot, currentDecision]);
  const config = session ? parseReviewConfig(session) : {};
  const isCurrentSession = Boolean(session && session.id === sessionId && session.projectId === projectId);
  const explicitScope = session ? hasExplicitReviewScope(session) : { artifacts: false, requirements: false };
  const evidenceReadStates = [currentEvidenceReads.findings, currentEvidenceReads.sourceManifest, currentEvidenceReads.traceability];
  const evidenceReadFailed = evidenceReadStates.includes('failed');
  const evidenceReadPending = evidenceReadStates.some(status => status === 'not-requested' || status === 'loading');
  const decisionEvidenceIssue = !evidenceMatchesCurrent || evidenceReadPending
    ? 'Review evidence is still loading. Approval is available after the required evidence loads.'
    : evidenceReadFailed
      ? 'Required Review evidence could not be loaded. Retry evidence before making a decision.'
      : sourceManifest?.status === 'incomplete'
        ? 'The saved source manifest is incomplete, so the reviewed scope cannot be verified for a decision.'
        : sourceManifest?.status === 'available' && sourceManifest.artifactCount == null
          ? 'The saved source manifest has no verified artifact count, so the reviewed scope cannot be verified for a decision.'
          : currentEvidenceReads.sourceManifest === 'unavailable' && explicitScope.artifacts
            ? 'This legacy Review has an explicit artifact selection but no saved source manifest, so its scope cannot be verified for a decision.'
            : currentEvidenceReads.traceability === 'unavailable' && explicitScope.requirements
              ? 'This legacy Review has an explicit requirement selection but no saved traceability evidence, so its scope cannot be verified for a decision.'
              : null;
  const canDecide = isCurrentSession && awaitsReviewDecision(state) && !currentDecision && !submitting && !findingsError && !decisionEvidenceIssue;
  const canCancel = Boolean(session && (session.status === 'queued' || session.status === 'running')) && !cancelling;
  const retryable = Boolean(session && (session.status === 'failure' || session.status === 'failed' || session.status === 'blocked' || session.status === 'cancelled'));
  const canRetry = retryable && !retrying;
  const providerPaused = Boolean(session && session.status === 'blocked' && parseReviewProgress(session.progressJson)?.stage === 'provider_paused');
  const originalSourcesAvailable = Boolean(session && sourceManifest?.sessionId === session.id && sourceManifest.projectId === projectId
    && sourceManifest.status === 'available');

  const saveContradiction = async (contradictionId: string) => {
    const draft = contradictionDrafts[contradictionId];
    if (!draft || draft.rationale.trim().length < 8) {
      setError('Explain the evidence decision in at least 8 characters.');
      return;
    }
    setSavingContradiction(contradictionId);
    setError(null);
    try {
      const disposition = await api.saveContradictionDisposition(projectId, sessionId, contradictionId, {
        decision: draft.decision, rationale: draft.rationale.trim(),
      });
      setEvidenceAssessment(previous => previous ? {
        ...previous,
        contradictions: previous.contradictions.map(item => item.id === contradictionId ? { ...item, disposition } : item),
      } : previous);
      setContradictionNotice('Evidence decision saved. Retry the review to reassess its frozen sources.');
    } catch (cause) {
      setError(userFacingError(cause, 'The evidence decision could not be saved.'));
    } finally {
      setSavingContradiction(null);
    }
  };
  const coverageGaps = session ? reviewCoverageGaps(session) : null;
  const suggestedLinks = suggestedLinkCount(requirementMappings);
  const objective = viewModel?.objective ?? null;
  const objectiveDocuments = supportiveDocuments(config);
  const openFindings = () => onNavigate({ name: 'review-activity', projectId, sessionId, initialTab: 'Findings' });
  const openFinding = (id: string) => onNavigate({ name: 'review-finding', projectId, sessionId, findingId: id });

  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const submitApproval = async () => {
    if (!session || !approvalOpen || !canDecide) return;
    setSubmitting(true);
    setApprovalError(null);
    try {
      await api.submitReviewDecision(projectId, session.id, { decision: 'approved' });
      setApprovalOpen(false);
      await load();
    } catch (cause) {
      setApprovalError(userFacingError(cause, 'The review decision could not be saved.'));
    } finally {
      setSubmitting(false);
    }
  };

  const sendFeedback = async () => {
    if (!session || sendingFeedback || (!composerFeedback.trim() && composerFiles.length === 0)) return;
    setSendingFeedback(true);
    setFeedbackNotice(null);
    try {
      const attachments = await Promise.all(composerFiles.map(async file => ({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        content: await fileToBase64(file),
      })));
      await api.submitReviewDecision(projectId, session.id, {
        decision: 'commented',
        comment: composerFeedback.trim(),
        attachments,
      });
      setComposerFeedback('');
      setComposerFiles([]);
      setFeedbackNotice('Feedback added to this review.');
      await load({ silent: true });
    } catch (cause) {
      setFeedbackNotice(`Feedback could not be sent. Your draft and attachments are still here; ${userFacingError(cause, 'check the file type or size and try again.')}`);
    } finally {
      setSendingFeedback(false);
    }
  };

  const cancelReview = async () => {
    if (!session || !canCancel) return;
    setCancelling(true);
    setError(null);
    try {
      await api.cancelStaticSession(projectId, session.id);
      await load();
    } catch (cause) {
      setError(userFacingError(cause, 'The review could not be cancelled. Try again.'));
    } finally {
      setCancelling(false);
    }
  };

  const startPreparedIteration = async () => {
    if (!preparedChild || startingIteration) return;
    setStartingIteration(true);
    setError(null);
    try {
      const started = await api.startPreparedReviewIteration(projectId, preparedChild.id, {
        idempotencyKey: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${preparedChild.id}`,
      });
      onNavigate({ name: 'review-activity', projectId, sessionId: started.id, reviewName: started.name });
    } catch (cause) {
      setError(userFacingError(cause, 'The revised review could not be started. The prepared review remains available.'));
    } finally {
      setStartingIteration(false);
    }
  };

  const openRetryPanel = () => {
    if (!session || !canRetry) return;
    setRetryRequest(null);
    setRetrySubmissionError(null);
    setRetryPanelOpen(true);
    setError(null);
  };

  const retryReview = async () => {
    if (!session || !canRetry || typeof api.retryStaticSession !== 'function') return;
    const sourceChoice: RetrySourceChoice = providerPaused ? 'frozen' : 'latest';
    const request = retryRequest?.sourceChoice === sourceChoice ? retryRequest.idempotencyKey : createRetryIdempotencyKey();
    setRetryRequest({ sourceChoice, idempotencyKey: request });
    setRetrying(true);
    setRetrySubmissionError(null);
    try {
      const retried = await api.retryStaticSession(projectId, session.id, {
        refreshSourceManifest: sourceChoice === 'latest',
        ...(providerPaused ? { resumeProviderPause: true } : {}),
        idempotencyKey: request,
      });
      if (!retried?.id) throw new Error('The service did not return the retried review.');
      onNavigate({ name: 'review-activity', projectId, sessionId: retried.id, reviewName: retried.name });
    } catch (cause) {
      setRetrySubmissionError(userFacingError(cause, 'The retry request could not be created. The original attempt remains available.'));
    } finally {
      setRetrying(false);
    }
  };

  const retryWithLatestSources = async () => {
    if (!session || !canRetry || typeof api.retryStaticSession !== 'function') return;
    const sourceChoice: RetrySourceChoice = 'latest';
    const request = retryRequest?.sourceChoice === sourceChoice ? retryRequest.idempotencyKey : createRetryIdempotencyKey();
    setRetryRequest({ sourceChoice, idempotencyKey: request });
    setRetrying(true);
    setRetrySubmissionError(null);
    try {
      const retried = await api.retryStaticSession(projectId, session.id, {
        refreshSourceManifest: true,
        resumeProviderPause: true,
        idempotencyKey: request,
      });
      if (!retried?.id) throw new Error('The service did not return the retried review.');
      onNavigate({ name: 'review-activity', projectId, sessionId: retried.id, reviewName: retried.name });
    } catch (cause) {
      setRetrySubmissionError(userFacingError(cause, 'The retry request could not be created. The original attempt remains available.'));
    } finally {
      setRetrying(false);
    }
  };

  const resumeWithFrozenSources = async () => {
    if (!session || !canRetry || !providerPaused || !originalSourcesAvailable || typeof api.retryStaticSession !== 'function') return;
    const sourceChoice: RetrySourceChoice = 'frozen';
    const request = retryRequest?.sourceChoice === sourceChoice ? retryRequest.idempotencyKey : createRetryIdempotencyKey();
    setRetryRequest({ sourceChoice, idempotencyKey: request });
    setRetrying(true);
    setRetrySubmissionError(null);
    try {
      const retried = await api.retryStaticSession(projectId, session.id, {
        refreshSourceManifest: false,
        resumeProviderPause: true,
        idempotencyKey: request,
      });
      if (!retried?.id) throw new Error('The service did not return the resumed review.');
      onNavigate({ name: 'review-activity', projectId, sessionId: retried.id, reviewName: retried.name });
    } catch (cause) {
      setRetrySubmissionError(userFacingError(cause, 'The review could not be resumed. The original attempt remains available.'));
    } finally {
      setRetrying(false);
    }
  };

  if (loading || (session && !isCurrentSession)) {
    const preview = readReviewActivityPreview(accountId, projectId, sessionId);
    return <div className="screen review-activity-screen">
      {preview ? <section className="review-activity-surface" aria-label="Last saved Review activity">
        <h2>Last saved Review activity</h2>
        <p role="status">Checking for current progress. Saved at {formatReviewTimestamp(preview.updatedAt)}.</p>
        <ol className="review-activity-timeline">{preview.stages.map(stage => (
          <li key={stage.id} className="review-narrative-stage">
            <div className="review-stage-heading"><h3>{stage.title}</h3><span>{stage.status}</span></div>
          </li>
        ))}</ol>
      </section> : <LoadingSkeleton variant="rows" rows={5} label="Loading review activity" />}
    </div>;
  }
  if (!session || !viewModel) return <div className="screen review-activity-screen"><div className="command-inline-alert" role="alert"><AlertCircle size={16} aria-hidden="true" /> <span>{error || 'Review activity could not be loaded.'}</span><button type="button" className="btn-link" onClick={() => void load()}>Try again</button></div></div>;
  if (findingId || initialTab === 'Findings') return (
    <div className="screen command-review-activity review-activity-screen">
      <CommandPageHeader eyebrow={`Review / ${project?.name || 'Project'}`} title={`${session.name} ${formatEntityId(session.id)}`}
        onBack={findingId ? undefined : () => onNavigate({ name: 'review-activity', projectId, sessionId })} />
      {findingId && (evidenceReadPending || harnessLoading) && !findings.some(finding => finding.id === findingId)
        ? <LoadingSkeleton variant="panel" label="Loading finding evidence" />
        : <FindingsPanel projectId={projectId} sessionId={sessionId} presentation="project" pageSize={5}
            reviewRead={{ findings, loading: evidenceReadPending, error: findingsError, refresh: loadReviewEvidence }}
            focusFindingId={findingId} onOpenFinding={openFinding} onBackToFindings={findingId ? openFindings : undefined}
            readOnly={session.status === 'queued' || session.status === 'running'}
            onOpenReview={id => onNavigate({ name: 'review-activity', projectId, sessionId: id })}
            onVerifyWithDynamic={finding => onNavigate({ name: 'dynamic-testing', projectId, draft: findingToDynamicDraft(finding) })} />}
    </div>
  );
  const showApproval = awaitsReviewDecision(state) && !currentDecision;
  const executed = isExecutedReviewStatus(session.status);
  const exportReviewReport = async () => {
    if (reportBusy) return;
    setReportBusy(true);
    setReportError(null);
    try {
      const { markdown } = await api.exportProjectReport(projectId, { reviewId: session.id });
      if (!markdown) throw new Error('The Review report did not contain Markdown.');
      const filename = `Centinel_${reportNamePart(project?.name, 'Project')}_${reportNamePart(session.name, 'Review')}_report.md`;
      if (typeof (window as Window & { __TAURI_IPC__?: unknown }).__TAURI_IPC__ === 'function') {
        const destination = await save({ title: 'Save Review report', defaultPath: filename, filters: [{ name: 'Markdown', extensions: ['md'] }] });
        if (destination) await writeTextFile(destination, markdown);
      } else {
        const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (cause) {
      setReportError(userFacingError(cause, 'The Review report could not be exported.'));
    } finally {
      setReportBusy(false);
    }
  };
  const blockerCount = approvalOpen
    ? reviewHandover({ findings, findingsError, state, manifest: sourceManifest, traceability: traceabilitySnapshot, assessment: evidenceAssessment }).blockers.length
    : 0;

  return (
    <div className={`screen command-review-activity review-activity-screen${awaitsReviewDecision(state) ? ' has-feedback-composer' : ''}`}>
      <CommandPageHeader
        eyebrow={`Review / ${project?.name || 'Project'}`}
        title={`${session.name} ${formatEntityId(session.id)}`}
        onBack={() => onNavigate({ name: 'project-detail', projectId })}
        actions={executed || showApproval ? <section className="review-activity-actions" aria-label={showApproval ? 'Review decision actions' : 'Review follow-up actions'}>
          {executed && <button type="button" className="btn-secondary" onClick={() => void exportReviewReport()} disabled={reportBusy}><Download size={15} aria-hidden="true" /> {reportBusy ? 'Exporting…' : 'Export report'}</button>}
          {showApproval && <button data-testid="review-decision-approve" className="btn-primary" type="button" onClick={() => { setApprovalError(null); setApprovalOpen(true); }} disabled={!canDecide}><CheckCircle2 size={15} aria-hidden="true" /> Approve review</button>}
        </section> : canRetry ? <button type="button" className="btn-primary" onClick={openRetryPanel}><RotateCcw size={16} aria-hidden="true" /> {state === 'Paused' ? 'Resume review' : 'Retry review'}</button> : undefined}
      />

      {preparedChild && preparedChild.status === 'prepared' && (
        <section className="review-iteration-ready" role="status" aria-labelledby="review-iteration-ready-heading">
          <div><History size={17} aria-hidden="true" /><div><h2 id="review-iteration-ready-heading">Revised review prepared</h2><p>{preparedChild.name} will {preparedChild.parentSessionId ? 'preserve its parent lineage and ' : ''}run only when you start it.</p></div></div>
          <button type="button" className="btn-primary" onClick={() => void startPreparedIteration()} disabled={startingIteration}>{startingIteration ? 'Starting…' : 'Start revised review'}</button>
        </section>
      )}
      <Modal isOpen={retryPanelOpen && retryable} title={providerPaused ? 'Resume review?' : 'Retry review?'} width={440} onClose={retrying ? () => undefined : () => setRetryPanelOpen(false)}>
        <p>{providerPaused
          ? 'Resume with the original saved sources. Completed work is reused only when its saved evidence is valid; the remaining work runs again.'
          : 'Start a new attempt with the latest available versions of the selected sources?'}</p>
        {providerPaused && !originalSourcesAvailable && <p role="status">The original saved sources are unavailable. Retry with the latest sources instead.</p>}
        {retrySubmissionError && <p className="form-error" role="alert">{retrySubmissionError}</p>}
        {providerPaused ? <div className="review-resume-actions">
          <button type="button" className="btn-secondary" onClick={() => setRetryPanelOpen(false)} disabled={retrying} data-autofocus>Cancel</button>
          <button type="button" className="btn-secondary" onClick={() => void retryWithLatestSources()} disabled={retrying}>Retry with latest sources</button>
          <button type="button" className="btn-primary" onClick={() => void resumeWithFrozenSources()} disabled={retrying || !originalSourcesAvailable}>
            {retrying && retryRequest?.sourceChoice === 'frozen' ? 'Resuming…' : 'Resume with original sources'}
          </button>
        </div> : <div className="form-actions">
          <button type="button" className="btn-secondary" onClick={() => setRetryPanelOpen(false)} disabled={retrying} data-autofocus>Cancel</button>
          <button type="button" className="btn-primary" onClick={() => void retryReview()} disabled={retrying}>{retrying ? 'Starting review…' : 'Retry review'}</button>
        </div>}
      </Modal>
          <ReviewActivityContent
            stateDetails={<>
              {error && <p role="alert">{error}</p>}
              {reportError && <p role="alert">{reportError}</p>}
              {coverageGaps && (
                <details><summary>Coverage gaps</summary>
                  <div>
                    <p>The verified checks and findings are ready to inspect. {coverageGaps.total} part{coverageGaps.total === 1 ? '' : 's'} of the code could not be verified, so {coverageGaps.total === 1 ? 'it has' : 'they have'} no clean result and cannot close earlier findings.</p>
                    {coverageGaps.parts.length > 0 && <ul aria-label="Parts that could not be verified">{coverageGaps.parts.map((part, index) => <li key={`${part.reason}-${index}`}>
                      <strong>{unverifiedPartLocation(part)}</strong>
                      <span>{unverifiedPartReason(part)}</span>
                    </li>)}</ul>}
                    {coverageGaps.total > coverageGaps.parts.length && <p>{coverageGaps.total - coverageGaps.parts.length} more part{coverageGaps.total - coverageGaps.parts.length === 1 ? ' is' : 's are'} listed in Activity.</p>}
                    <span className="review-evidence-remediation">Check the listed parts before approving the Review.</span>
                  </div>
                </details>
              )}
              {awaitsReviewDecision(state) && !currentDecision && decisionEvidenceIssue && !evidenceReadPending && !approvalOpen && (
                <details><summary>Approval evidence</summary>
                  <div><p>{decisionEvidenceIssue}</p></div>
                  {evidenceReadFailed && <button type="button" className="btn-secondary" onClick={() => void loadReviewEvidence()} disabled={evidenceReadPending}>{evidenceReadPending ? 'Retrying evidence…' : 'Retry evidence'}</button>}
                </details>
              )}
              <PdfVisualCoverage assessment={evidenceAssessment} />
              {evidenceAssessment?.readiness === 'blocked' && (
                <details><summary>Blocking evidence</summary>
                  <div>
                    <p>{evidenceAssessment.availableArtifactCount} of {evidenceAssessment.artifactCount} artifacts are currently available.</p>
                    <ul>{groupEvidenceGaps(evidenceAssessment.gaps).map(group => group.gaps[0].code === 'traceability_mappings_incomplete' ? <li key={group.gaps[0].id} className="review-requirement-links-gap">
                      <strong>{group.title}</strong>
                      <span>{suggestedLinks > 0
                        ? `Centinel suggested ${suggestedLinks} link${suggestedLinks === 1 ? '' : 's'} from this review's evidence — confirm them so requirement coverage can be checked.`
                        : `${group.gaps.length} requirement${group.gaps.length === 1 ? ' is' : 's are'} not linked to code yet.`}</span>
                      <button type="button" className="btn-link" onClick={() => onNavigate({ name: 'requirements', projectId })}>{suggestedLinks > 0 ? 'Confirm suggested links' : 'Link requirements to code'}</button>
                    </li> : <li key={group.gaps[0].id}>
                      <strong>{group.title}{group.gaps.length > 1 ? ` (${group.gaps.length})` : ''}</strong>
                      {group.gaps.length === 1 ? <span>{group.gaps[0].detail}</span> : <>
                        <ul className="review-evidence-gap-items">{group.gaps.slice(0, EVIDENCE_GAP_PREVIEW).map(gap => <li key={gap.id}>{gap.detail}</li>)}</ul>
                        {group.gaps.length > EVIDENCE_GAP_PREVIEW && <details className="review-evidence-gap-more"><summary>Show {group.gaps.length - EVIDENCE_GAP_PREVIEW} more</summary>
                          <ul className="review-evidence-gap-items">{group.gaps.slice(EVIDENCE_GAP_PREVIEW).map(gap => <li key={gap.id}>{gap.detail}</li>)}</ul></details>}
                      </>}
                      <span className="review-evidence-remediation">Next: {group.remediation}</span></li>)}</ul>
                    {evidenceAssessment.contradictions.length > 0 && <div className="review-contradictions" aria-label="Conflicting evidence">
                      <p>{evidenceAssessment.contradictions.length} possible evidence conflict{evidenceAssessment.contradictions.length === 1 ? '' : 's'} require a reviewer decision.</p>
                      {evidenceAssessment.contradictions.map((conflict, index) => {
                        const draft = contradictionDrafts[conflict.id] ?? { decision: 'not_conflict' as const, rationale: '' };
                        return <div className="review-contradiction" key={conflict.id}>
                          <h3>Conflict {index + 1}</h3>
                          <blockquote><strong>Claim A</strong><p>{conflict.left.text}</p><small>{conflict.left.locator?.filePath ?? 'Source location unavailable'}{conflict.left.locator?.lineStart ? `:${conflict.left.locator.lineStart}` : ''}</small></blockquote>
                          <blockquote><strong>Claim B</strong><p>{conflict.right.text}</p><small>{conflict.right.locator?.filePath ?? 'Source location unavailable'}{conflict.right.locator?.lineStart ? `:${conflict.right.locator.lineStart}` : ''}</small></blockquote>
                          {conflict.disposition ? <p role="status"><strong>Resolved:</strong> {conflict.disposition.decision === 'authoritative_left' ? 'Claim A is authoritative' : conflict.disposition.decision === 'authoritative_right' ? 'Claim B is authoritative' : 'Not a conflict'}. {conflict.disposition.rationale}</p>
                            : session.status === 'blocked' && <div className="review-contradiction-form">
                              <fieldset><legend>How should this conflict be handled?</legend>
                                {([['authoritative_left', 'Claim A is authoritative'], ['authoritative_right', 'Claim B is authoritative'], ['not_conflict', 'These claims are not conflicting']] as const).map(([value, label]) =>
                                  <label key={value}><input type="radio" name={`contradiction-${conflict.id}`} checked={draft.decision === value} onChange={() => setContradictionDrafts(previous => ({ ...previous, [conflict.id]: { ...draft, decision: value } }))} /> {label}</label>)}</fieldset>
                              <label htmlFor={`contradiction-rationale-${conflict.id}`}>Reason for this decision</label>
                              <textarea id={`contradiction-rationale-${conflict.id}`} value={draft.rationale} onChange={event => setContradictionDrafts(previous => ({ ...previous, [conflict.id]: { ...draft, rationale: event.target.value } }))} rows={3} maxLength={2000} />
                              <button type="button" className="btn-primary" onClick={() => void saveContradiction(conflict.id)} disabled={savingContradiction === conflict.id}>{savingContradiction === conflict.id ? 'Saving…' : 'Save evidence decision'}</button>
                            </div>}
                        </div>;
                      })}
                      {contradictionNotice && <p role="status">{contradictionNotice}</p>}
                    </div>}
                  </div>
                </details>
              )}
            </>}
            onOpenSettings={() => onNavigate({ name: 'settings' })}
            liveEvents={harnessTrace?.events}
            liveProgress={harnessTrace?.review.progress}
            liveUpdatesDelayed={Boolean(harnessError)}
            onViewAll={openFindings}
            onCancel={session.status === 'queued' || session.status === 'running' ? () => void cancelReview() : undefined}
            cancelling={cancelling}
            objective={objective}
            supportiveDocuments={objectiveDocuments}
            narrative={narrative!}
            sourceManifest={sourceManifest}
            findings={findings}
            storedIds={new Set(storedFindings.map(finding => finding.id))}
            analysisMap={harnessTrace?.analysisMap}
            traceability={traceabilitySnapshot}
            onIssueStatus={session.status !== 'running' && session.status !== 'queued' ? async (id, status) => {
              await api.updateFinding(projectId, id, status);
              setFindings(previous => previous.map(item => item.id === id ? { ...item, status } : item));
              await load({ silent: true });
            } : undefined}
            onIssueReply={session.status !== 'running' && session.status !== 'queued' ? async (finding, reply) => {
              await api.submitReviewDecision(projectId, session.id, {
                decision: 'commented',
                comment: `Issue: ${finding.title} (#${finding.id})\n\n${reply}`,
              });
              await load({ silent: true });
            } : undefined}
            onOpenFinding={openFinding}
            harnessLoading={harnessLoading}
            harnessError={harnessError}
            session={session}
            state={state}
            findingsError={findingsError}
            decisions={decisions}
            decisionsError={decisionsError}
            hasOlderDecisions={hasOlderDecisions}
            loadingOlderDecisions={loadingOlderDecisions}
            olderDecisionsError={olderDecisionsError}
            onLoadOlderDecisions={() => void loadOlderDecisions()}
            currentDecision={currentDecision}
          />
      {awaitsReviewDecision(state) && (
        <FeedbackComposer
          value={composerFeedback}
          files={composerFiles}
          submitting={sendingFeedback}
          notice={feedbackNotice}
          onChange={setComposerFeedback}
          onFilesChange={setComposerFiles}
          onSubmit={() => void sendFeedback()}
          inputRef={feedbackRef}
        />
      )}

      <Modal isOpen={approvalOpen && showApproval} title="Approve review?" width={520} descriptionId="review-approval-description" onClose={() => { if (!submitting) setApprovalOpen(false); }}>
        <div className="review-approval-context">
          <CheckCircle2 size={22} aria-hidden="true" />
          <div>
            <span>{project?.name || 'Project'}</span>
            <strong>{session.name}</strong>
            <small className="mono">{formatEntityId(session.id)}</small>
          </div>
        </div>
        <p id="review-approval-description" className="review-approval-description">Confirm to record your approval for this Review.</p>
        {blockerCount > 0 && <div className="review-approval-warning">
          <ShieldAlert size={18} aria-hidden="true" />
          <p>{blockerCount} confirmed {blockerCount === 1 ? 'blocker will remain open' : 'blockers will remain open'} after approval.</p>
        </div>}
        {(approvalError || decisionEvidenceIssue) && <p className="form-error" role="alert">{approvalError || decisionEvidenceIssue}</p>}
        {evidenceReadFailed && <button type="button" className="btn-link" onClick={() => void loadReviewEvidence()}>Retry evidence</button>}
        <div className="form-actions review-approval-actions">
          <button type="button" className="btn-secondary" data-autofocus disabled={submitting} onClick={() => setApprovalOpen(false)}>Cancel</button>
          <button type="button" className="btn-primary" disabled={!canDecide} onClick={() => void submitApproval()}>{submitting ? 'Approving…' : 'Confirm approval'}</button>
        </div>
      </Modal>
    </div>
  );
}

function ReviewActivityContent({
  onOpenFinding, liveEvents, liveProgress, liveUpdatesDelayed, onViewAll, onCancel, cancelling, objective, supportiveDocuments,
  narrative,
  sourceManifest,
  findings,
  storedIds, analysisMap, traceability, onIssueStatus, onIssueReply,
  harnessLoading,
  harnessError,
  session,
  state,
  findingsError,
  decisions,
  decisionsError,
  hasOlderDecisions,
  loadingOlderDecisions,
  olderDecisionsError,
  onLoadOlderDecisions,
  currentDecision,
  onOpenSettings,
  stateDetails,
}: {
  stateDetails: React.ReactNode;
  onOpenSettings: () => void;
  onOpenFinding: (id: string) => void;
  liveEvents?: ReviewHarnessTrace['events'];
  liveProgress?: ReviewHarnessTrace['review']['progress'];
  liveUpdatesDelayed: boolean;
  onViewAll: () => void;
  onCancel?: () => void;
  cancelling: boolean;
  objective: string | null;
  supportiveDocuments: SupportiveDocument[];
  narrative: ReviewNarrative;
  sourceManifest: ReviewSourceManifest | null;
  findings: Finding[];
  storedIds: ReadonlySet<string>;
  analysisMap?: ReviewHarnessTrace['analysisMap'];
  traceability: ReviewTraceabilitySnapshot | null;
  onIssueStatus: React.ComponentProps<typeof ReviewIssues>['onStatus'];
  onIssueReply: React.ComponentProps<typeof ReviewIssues>['onReply'];
  harnessLoading: boolean;
  harnessError: string | null;
  session: StaticSession;
  state: ReviewLifecycleState;
  findingsError: string | null;
  decisions: ReviewDecisionRecord[];
  decisionsError: string | null;
  hasOlderDecisions: boolean;
  loadingOlderDecisions: boolean;
  olderDecisionsError: string | null;
  onLoadOlderDecisions: () => void;
  currentDecision: ReviewDecisionRecord | null;
}) {
  const savedTitles = new Set(findings.map(finding => finding.title));
  const lastPreviewByBatch = new Map((liveEvents ?? []).filter(event => event.reviewId === session.id
    && ['review_live_finding_titles', 'review_batch_needs_verification'].includes(event.event)
    && typeof event.detail?.batchId === 'string').map(event => [event.detail!.batchId, event]));
  const liveFindings = session.status === 'running' ? (liveEvents ?? []).flatMap(event => {
    if (event.reviewId !== session.id || event.event !== 'review_live_finding_titles'
      || typeof event.detail?.batchId === 'string' && lastPreviewByBatch.get(event.detail.batchId) !== event) return [];
    const rows: Record<string, unknown>[] = Array.isArray(event.detail?.issues) ? event.detail.issues
      : Array.isArray(event.detail?.titles) ? [...event.detail.titles].reverse().map(title => ({ title })) : [];
    return rows.flatMap((row, index): (LiveReviewIssue & { time: string; findingId: undefined })[] => {
      if (!row || typeof row.title !== 'string' || row.title.length > 160 || savedTitles.has(row.title)) return [];
      const filePath = typeof row.filePath === 'string' ? row.filePath : undefined;
      const lineNumber = typeof row.lineNumber === 'number' && Number.isSafeInteger(row.lineNumber) && row.lineNumber > 0 ? row.lineNumber : undefined;
      const domain = row.domain === 'security' || row.domain === 'business' || row.domain === 'technical' || row.domain === 'personnel' ? row.domain : undefined;
      const issueType = typeof row.issueType === 'string' ? row.issueType : undefined;
      return [{
        key: typeof row.key === 'string' ? row.key : `${event.detail?.batchId ?? event.id ?? event.createdAt}:${index}`,
        title: row.title, provisional: event.detail?.provisional === true, filePath, lineNumber,
        category: reviewIssueCategory({ title: row.title, category: typeof row.category === 'string' ? row.category : '', location: { domain, issueType } }),
        time: event.createdAt, findingId: undefined,
      }];
    });
  }) : [];
  const uniqueLiveIssues = [...new Map(liveFindings.map(issue => [JSON.stringify([issue.category, issue.title, issue.filePath, issue.lineNumber]), issue])).values()];
  const sidebarIssues = [...groupFindings(findings).map(group => ({
    key: group.key, title: group.title, time: group.members.reduce((latest, finding) => finding.createdAt > latest ? finding.createdAt : latest, ''),
    findingId: group.representative.id, evidence: rankFindingEvidence(group.members, false)[0],
  })), ...uniqueLiveIssues.map(finding => ({ ...finding, evidence: undefined }))]
    .sort((a, b) => b.time.localeCompare(a.time));
  const recentFindings = sidebarIssues.slice(0, 5);
  const moreIssues = sidebarIssues.length - recentFindings.length;
  const [goalOpen, setGoalOpen] = useState(false);
  const reviewedTime = state === 'Completed' || awaitsReviewDecision(state) ? narrative.timing.endedAt : null;
  const goalText = objective ?? '';
  const shortGoal = goalText.length > 200 ? goalText.slice(0, 200).replace(/\s+\S*$/, '').trimEnd() + '…' : goalText;
  const config = parseReviewConfig(session);
  const currentStage = (narrative.active ? liveProgress?.stage : undefined) ?? parseReviewProgress(session.progressJson)?.stage
    ?? narrative.stages.find(stage => stage.state === 'In progress')?.id;
  const stepEvent = liveEvents?.findLast(event => event.stage === currentStage && event.event === 'harness_step_started');
  const latestStep = stepEvent?.detail?.step;
  const executionId = stepEvent?.detail?.executionId;
  const stepHasEnded = executionId != null && liveEvents?.some(event => event.detail?.executionId === executionId
    && ['harness_step_completed', 'harness_step_failed', 'harness_step_cancelled'].includes(event.event));
  const activeStepInput = stepHasEnded ? undefined : stepEvent?.detail?.input;
  const focusDomain = activeStepInput && typeof activeStepInput === 'object' && 'focusDomain' in activeStepInput ? activeStepInput.focusDomain : undefined;
  const focusedCategory = latestStep === 'challenge_support'
    ? focusDomain === 'security' ? 'Security'
      : focusDomain === 'document' ? 'Document'
        : focusDomain === 'personnel' ? 'Human manual' : undefined
    : undefined;
  const startedBatch = liveEvents?.filter(event => event.event === 'review_assessment_batch_started').at(-1)?.detail;
  const plannedBatches = liveEvents?.findLast(event => event.event === 'review_batches_planned')?.detail?.batches;
  const planned = Array.isArray(plannedBatches) ? plannedBatches : [];
  const batchInput = liveEvents?.findLast(event => event.event === 'harness_step_started' && event.detail?.step === 'build_request')?.detail?.input;
  const batchId = batchInput && typeof batchInput === 'object' && 'batchId' in batchInput ? batchInput.batchId : undefined;
  const plannedIndex = typeof batchId === 'string' ? planned.findIndex(item => item?.id === batchId) : -1;
  const selectedBatch = planned[plannedIndex];
  const batch = startedBatch ?? (selectedBatch ? {
    batchNumber: plannedIndex + 1, batchCount: planned.length, featureIds: selectedBatch.featureIds,
    filePath: sourceManifest?.artifacts?.find(artifact => artifact.id === selectedBatch.sources?.[0]?.artifactId)?.filePath,
  } : undefined);
  const namesFor = (ids: unknown) => Array.isArray(ids) ? [...new Set(analysisMap?.features
    .filter(feature => ids.includes(feature.id)).map(feature => featureDisplayName(feature.label)) ?? [])].slice(0, 4) : [];
  const describeScope = (names: string[], path: unknown) => [
    new Intl.ListFormat('en').format(names.map(name => '@{' + name.replace(/[{}]/g, '') + '}')),
    typeof path === 'string' ? '`' + path.replaceAll('`', '') + '`' : '',
  ].filter(Boolean).join(' in ');
  const phase = liveProgress?.assessmentPhase ?? startedBatch?.phase ?? parseReviewProgress(session.progressJson)?.assessmentPhase;
  const phaseMatchesBatch = !phase || !startedBatch?.phase || phase === startedBatch.phase;
  const scope = phaseMatchesBatch ? describeScope(namesFor(batch?.featureIds), batch?.filePath) : '';
  const focus: Record<string, string> = {
    freezing_sources: 'I’ll read the selected sources and requirements to discover behaviors and their paths.',
    indexing_context: 'I’ll prepare the source and requirement evidence so related behaviors can be traced together.',
    deterministic_analysis: 'I’ll check the requirements and run built-in checks on the selected code before tracing behaviors.',
    model_analysis: phase === 'environment'
      ? `I’ll check ${scope || 'the remaining selected sources'} for issues outside the behavior traces, including configuration where available.`
      : phase === 'documents'
        ? `I’ll check ${scope || 'the selected documents'} for requirement gaps and inconsistencies.`
        : `I’ll trace ${scope || 'the selected behaviors'} to see how inputs are handled and which outcomes the code supports.`,
    persisting_evidence: 'I’ll reconcile supported issues with previous results and save the evidence for approval.',
  };
  const events = liveEvents?.filter(event => event.reviewId === session.id) ?? [];
  const resultEvents = ['review_analysis_batch_saved', 'review_analysis_batch_unverified', 'review_batch_needs_verification'];
  const rejection = events.findLast(event => event.event === 'review_assessment_rejected')?.detail;
  const batchReason = (reason: unknown) => typeof reason === 'string'
    && ['response_shape', 'finding_shape', 'domain_coverage', 'source_evidence', 'semantic_support', 'uncertain_citation', 'model_timeout', 'provider_paused', 'cancelled'].includes(reason)
    ? unverifiedPartReason({ reason: reason as ReviewUnverifiedReason, files: [], features: [] }) : undefined;
  const recordedCount = (value: unknown, singular: string, plural = singular + 's') =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? `${value} ${value === 1 ? singular : plural}` : undefined;
  const conciseObservation = (value: string) => {
    const line = value.replace(/\s+/g, ' ').trim();
    if (line.length <= 260) return line;
    let preview = line.slice(0, 259).replace(/\s+\S*$/, '');
    if ((preview.match(/`/g)?.length ?? 0) % 2) preview = preview.slice(0, preview.lastIndexOf('`'));
    return preview.trimEnd() + '…';
  };
  const history = events.flatMap((event, index) => {
    const id = event.id ?? `${event.createdAt}:${index}`;
    if (event.event === 'review_candidate_support_saved') {
      const counts = [
        [event.detail?.supportedCount, 'supported by the saved source'],
        [event.detail?.contradictedCount, 'contradicted by the saved source'],
        [event.detail?.insufficientCount, 'still missing enough evidence'],
      ] as const;
      const outcomes = counts.flatMap(([count, description]) => typeof count === 'number' && Number.isSafeInteger(count) && count > 0
        ? [`${count} ${count === 1 ? 'candidate' : 'candidates'} ${description}`] : []);
      return outcomes.length ? [{
        id, label: 'Verify reported issues', plan: 'I checked the reported issues against the saved source.',
        result: `The verification found ${new Intl.ListFormat('en').format(outcomes)}.`,
      }] : [];
    }
    if (resultEvents.includes(event.event)) {
      if (event.detail?.batchId && events.slice(index + 1).some(item =>
        resultEvents.includes(item.event) && item.detail?.batchId === event.detail?.batchId)) return [];
      const previous = events.slice(0, index).findLast(item => item.event === 'review_assessment_batch_started'
        && (item.detail?.batchId == null || item.detail.batchId === event.detail?.batchId));
      const batchEvents = event.detail?.batchId == null ? [event] : events.slice(0, index + 1).filter(item =>
        resultEvents.includes(item.event) && item.detail?.batchId === event.detail?.batchId);
      const latestFeatures = new Map(batchEvents.flatMap(item => Array.isArray(item.detail?.features) ? item.detail.features : [])
        .map(feature => [feature.id, feature]));
      const featureIds = previous?.detail?.featureIds ?? [...latestFeatures.keys()];
      const names = namesFor(featureIds);
      const scope = describeScope(names, undefined);
      const finishedPhase = previous?.detail?.phase;
      const observation = [...latestFeatures.values()].flatMap(feature =>
        Array.isArray(feature.assessments) ? feature.assessments : [])
        .filter(assessment => typeof assessment?.summary === 'string' && assessment.summary.trim())
        .sort((a, b) => Number(b.status === 'assessed') - Number(a.status === 'assessed'))[0]?.summary;
      const limitation = batchReason(event.detail?.reason);
      const latestRepair = event.detail?.reason === 'domain_coverage' ? events.slice(0, index).findLast(item =>
        item.event === 'review_assessment_repair_scheduled' && item.detail?.batchId === event.detail?.batchId
        && item.detail?.reason === 'domain_coverage') : undefined;
      const domainLabels: Record<string, string> = { security: 'security', business: 'business rules', technical: 'technical behavior', personnel: 'human error' };
      const missingDomains = [...new Set((Array.isArray(latestRepair?.detail?.coverageFeedback) ? latestRepair.detail.coverageFeedback : [])
        .flatMap(item => item && typeof item.domain === 'string' && Object.hasOwn(domainLabels, item.domain) ? [domainLabels[item.domain]] : []))];
      const coverageLimitation = missingDomains.length
        ? `I could not verify every required check for ${new Intl.ListFormat('en').format(missingDomains)}.`
        : limitation;
      const scopeSummary = batchEvents.findLast(item => typeof item.detail?.scopeSummary === 'string')?.detail?.scopeSummary;
      const savedObservation = typeof scopeSummary === 'string' && scopeSummary.trim() ? scopeSummary : observation ?? '';
      const result = [conciseObservation(savedObservation), coverageLimitation].filter(Boolean).join(' ');
      if (!names.length && !latestFeatures.size) {
        const label = finishedPhase === 'documents' ? 'Check documents' : 'Check additional sources';
        return [{ id, label, plan: `I’ll review ${describeScope([], previous?.detail?.filePath) || 'the selected files'}.`,
          result: result || 'I finished this check. No outcome summary was saved.' }];
      }
      const target = scope || 'the selected behavior paths';
      return [{ id, label: `Check ${target}`,
        plan: `I’ll trace ${describeScope(names, previous?.detail?.filePath) || target} now.`,
        result: result || 'The check finished without a saved explanation for these behaviors.' }];
    }
    if (event.event !== 'harness_step_completed') return [];
    const step = event.detail?.step;
    const output = event.detail?.output as Record<string, unknown> | undefined;
    if (step === 'load_grounding') {
      const loaded = [recordedCount(output?.confirmedRequirements, 'confirmed requirement'), recordedCount(output?.enabledRules, 'enabled rule')].filter(Boolean);
      return [{ id, label: 'Prepare requirement evidence', plan: 'I’ll load the confirmed requirements and enable the rules for this review.',
        result: loaded.length ? `I found ${loaded.join(' and ')} for this review.` : 'I finished preparing requirement evidence.' }];
    }
    if (step === 'run_rules') {
      const candidates = recordedCount(output?.findingCount, 'candidate');
      return [{ id, label: 'Run code checks', plan: 'I’ll run the built-in code checks and collect candidates for source verification.',
        result: candidates ? `The built-in checks reported ${candidates} for source verification.` : 'The built-in checks finished.' }];
    }
    if (step === 'correlate_findings') return [{ id, label: 'Update the results', plan: 'I’ll compare the saved issues with the available project history.',
      result: output?.checkedProjectHistory === true ? 'I checked the saved issues against the available project history.' : 'The comparison step finished.' }];
    return [];
  });
  const currentBatch = currentStage === 'model_analysis' && phaseMatchesBatch && startedBatch?.batchId
    ? events.findLast(event => resultEvents.includes(event.event) && event.detail?.batchId === startedBatch.batchId)
    : undefined;
  const currentResultId = currentBatch && (currentBatch.id ?? `${currentBatch.createdAt}:${events.indexOf(currentBatch)}`);
  const waitingForEvidence = !stepHasEnded && ['index_sources', 'run_model', 'challenge_support'].includes(String(latestStep));
  const waitStartedAt = stepEvent ? Date.parse(stepEvent.createdAt) : NaN;
  const waitSeconds = Number.isFinite(waitStartedAt) ? Date.now() - waitStartedAt : 0;
  const waitDuration = waitingForEvidence && waitSeconds >= 1000 ? ` · ${formatReviewDuration(waitSeconds)}` : '';
  const currentResult = currentResultId && !waitingForEvidence ? history.find(entry => entry.id === currentResultId) : undefined;
  const labels: Record<string, string> = {
    freezing_sources: latestStep === 'load_grounding' ? 'Prepare requirement evidence' : 'Discover behaviors and paths',
    indexing_context: 'Prepare source evidence',
    deterministic_analysis: 'Run code checks',
    model_analysis: phase === 'documents' ? 'Check documents' : phase === 'environment' ? 'Check the environment'
      : `Check ${(phaseMatchesBatch && describeScope(namesFor(batch?.featureIds), undefined)) || 'selected behaviors'}`,
    persisting_evidence: 'Update the results',
  };
  const current = narrative.active ? currentResult ?? {
    plan: waitingForEvidence && latestStep === 'challenge_support'
      ? `I’m checking whether the saved source supports the reported issues${scope ? ` for ${scope}` : ''}.`
      : currentStage === 'freezing_sources' && latestStep === 'load_grounding'
      ? 'I’ll load the confirmed requirements and enable the rules for this review.'
      : focus[currentStage ?? ''] ?? 'Waiting for review progress.',
    label: !stepHasEnded && latestStep === 'index_sources' ? `Preparing the source index${waitDuration}`
      : !stepHasEnded && latestStep === 'run_model' ? `Waiting for the model${waitDuration}`
        : !stepHasEnded && latestStep === 'challenge_support' ? `Verifying reported issues${waitDuration}`
          : labels[currentStage ?? ''] ?? 'Start review',
  } : undefined;
  const visibleHistory = currentResult ? history.filter(entry => entry.id !== currentResult.id) : history;
  const openIssues = findings.filter(finding => !['dismissed', 'fixed'].includes(effectiveFindingStatus(finding)));
  const evidenceVerified = (finding: Finding) => finding.location?.sourceLocator?.citationEvidence?.verification === 'verified';
  const priorityIssue = [...openIssues].filter(finding => !finding.evidenceGap)
    .sort((a, b) => Number(evidenceVerified(b)) - Number(evidenceVerified(a))
      || riskLevelRank(findingRiskLevel(a)) - riskLevelRank(findingRiskLevel(b)))[0];
  const completed = state === 'Completed' || awaitsReviewDecision(state);
  const domainChecks = analysisMap?.features.flatMap(feature => feature.assessments) ?? [];
  const passedChecks = domainChecks.filter(check => check.status === 'assessed' && check.outcome === 'no_issue_identified');
  const assessedCount = domainChecks.filter(check => check.status === 'assessed').length;
  const positiveResult = passedChecks[0]?.summary;
  const gaps = reviewCoverageGaps(session);
  const revision = sourceManifest?.gitRefs?.length
    ? sourceManifest.gitRefs.map(ref => `${ref.repository} at \`${ref.commit.slice(0, 12)}\``).join(', ')
    : sourceManifest?.snapshotId ? `snapshot \`${sourceManifest.snapshotId}\`` : 'revision unavailable';
  const prose = (value: string, limit = 240) => {
    const line = plainReviewText(value).replace(/\s+/g, ' ').trim();
    return line.length > limit ? line.slice(0, limit).replace(/\s+\S*$/, '').replace(/[,:;]$/, '') + '…' : line;
  };
  const sentence = (value: string) => /[.!?…]$/.test(value) ? value : value + '.';
  const priorityTitle = priorityIssue ? shortReviewIssueTitle(priorityIssue.title).replace(/[.!?]+$/, '') : '';
  const priorityDescription = priorityIssue ? prose(priorityIssue.description) : '';
  const priorityDetail = priorityTitle && priorityDescription.toLowerCase().startsWith(sentence(priorityTitle).toLowerCase())
    ? priorityDescription.slice(sentence(priorityTitle).length).trim()
    : priorityDescription.toLowerCase() === priorityTitle.toLowerCase() ? '' : priorityDescription;
  const nextStep = priorityIssue && evidenceVerified(priorityIssue) ? prose(priorityIssue.recommendation) : '';
  const hasLimitations = Boolean(gaps || !analysisMap || analysisMap.status !== 'assessed'
    || analysisMap.coverage.unresolvedEdgeCount || analysisMap.coverage.limitations.length);
  const completion = completed ? [
    findingsError ? 'Verdict: issue evidence is unavailable.'
      : openIssues.length ? 'Verdict: issues need attention.'
        : hasLimitations ? 'Verdict: verification is incomplete.'
          : 'Verdict: no open issues were recorded in the reviewed scope.',
    `The ${config.scopeMode === 'focused' ? 'focused' : 'full'} Static Review covered ${narrative.reviewedSourceCount === undefined
      ? 'the selected sources' : `${narrative.reviewedSourceCount} selected ${narrative.reviewedSourceCount === 1 ? 'file' : 'files'}`} (${revision}).`,
    assessedCount ? `Evidence was recorded for ${assessedCount} of ${domainChecks.length} static checks, with ${passedChecks.length} reporting no issue in the inspected code.`
      : 'No completed behavior checks were recorded.',
    positiveResult?.trim() ? sentence(`One check found that ${prose(positiveResult).replace(/^[A-Z](?=[a-z])/, letter => letter.toLowerCase())}`) : '',
    priorityIssue && !findingsError
      ? sentence(`${evidenceVerified(priorityIssue) ? 'Top finding with verified source evidence' : 'Top reported issue'}: ${priorityTitle}`)
        + (priorityDetail ? ' ' + sentence(priorityDetail) : '') : '',
    gaps ? `${gaps.total} ${gaps.total === 1 ? 'part remains' : 'parts remain'} unverified.`
      : hasLimitations ? 'Some paths or checks remain unverified.' : '',
    'Runtime behavior was outside this Static Review.',
    findingsError ? 'Next, reload the saved issues.'
      : nextStep ? sentence(`Next: ${nextStep}`)
      : priorityIssue ? `Next, verify the evidence for ${priorityTitle}.`
      : hasLimitations || openIssues.length ? 'Next, verify the remaining evidence gaps.' : '',
  ].filter(Boolean).join(' ') : undefined;
  return (
    <div className="review-activity-body">
      <section className="review-activity-surface" aria-label="Review activity conversation">
        <ReviewIssues key={`issues-${session.id}`} findings={findings} storedIds={storedIds} map={analysisMap} traceability={traceability}
          progress={current}
          history={visibleHistory}
          duration={narrative.timing.duration}
          focusedCategory={currentStage === 'model_analysis' ? focusedCategory : undefined}
          completion={completion}
          liveIssues={uniqueLiveIssues}
          coverageInterrupted={['Failed', 'Blocked', 'Cancelled', 'Paused'].includes(state)} issuesUnavailable={Boolean(findingsError)}
          onView={onOpenFinding} onStatus={onIssueStatus} onReply={onIssueReply} />
        {harnessError && !harnessLoading && <p role="status">{narrative.active && liveUpdatesDelayed
          ? 'Live updates delayed. Showing the last saved activity while Centinel reconnects.' : harnessError}</p>}
        {currentDecision && (
          <div className="review-decision-recorded" role="status">
            <History size={15} aria-hidden="true" />
            <div><strong>{decisionLabel(currentDecision.decision)}</strong><p>{currentDecision.comment || 'No written rationale was supplied.'} This activity decision is recorded separately from finding status.</p></div>
          </div>
        )}
        {decisionsError && <p className="review-history-unavailable" role="status">Decision history could not be loaded. The activity data above remains available.</p>}
        {decisions.length > 0 && <DecisionHistory decisions={decisions} hasOlder={hasOlderDecisions} loadingOlder={loadingOlderDecisions} olderError={olderDecisionsError} onLoadOlder={onLoadOlderDecisions} />}
        {findingsError && <p className="review-history-unavailable" role="status">Findings could not be loaded. Decisions are disabled until the evidence can be reloaded.</p>}
      </section>
      <aside className="review-activity-metadata" aria-label="Review details">
        <section className="review-metadata-state">
          <div><h3>State</h3><StatusBadge label={state} tone={reviewLifecycleTone(state)} /></div>
          {['Blocked', 'Paused', 'Failed'].includes(state) && <p>{reviewFailureMessage(session.failureReason)}</p>}
          {state === 'Failed' && batchReason(rejection?.reason) && <p>{batchReason(rejection?.reason)}</p>}
          {state === 'Failed' && /model provider|provider unavailable|no model/i.test(session.failureReason ?? '') && <button type="button" className="btn-link" onClick={onOpenSettings}>Open Settings</button>}
          {state === 'Cancelled' && <p>The activity stopped before a completed result was recorded.</p>}
          {stateDetails}
        </section>
        <section><h3>Version</h3>
          {sourceManifest?.gitRefs?.length ? sourceManifest.gitRefs.map(ref => {
              const branch = ref.commit === config.repositoryRevision && typeof config.repositoryBranch === 'string' ? config.repositoryBranch : ref.branch;
              const tooltip = [ref.commit, ref.subject].filter(Boolean).join('\n');
              return <dl className="review-metadata-version" key={JSON.stringify([ref.repository, ref.commit, ref.branch])}>
                <div><dt>Repository</dt><dd>{ref.repository}</dd></div>
                <div><dt>Branch</dt><dd>{branch ? <code title={tooltip}>{branch}</code> : 'Unavailable'}</dd></div>
                <div><dt>Commit</dt><dd><code title={tooltip}>{ref.commit.slice(0, 12)}</code></dd></div>
              </dl>;
          }) : <dl><div><dt>Snapshot</dt><dd>{sourceManifest?.snapshotId ? <code>{sourceManifest.snapshotId}</code> : 'Unavailable'}</dd></div></dl>}
        </section>
        <section>
          <div className="review-sidebar-findings-heading">
            <h3>Issues</h3>
            <button type="button" className="review-sidebar-findings-all" aria-label="All issues" title="All issues" onClick={onViewAll}>
              <List size={16} aria-hidden="true" />
            </button>
          </div>
          <div className={recentFindings.length > 0 ? 'review-sidebar-findings-frame' : undefined} aria-live="polite">
            {recentFindings.length > 0 ? <table className="review-sidebar-findings" aria-label="Recent issues">
              <thead><tr><th scope="col">Found</th><th scope="col">Source Affected</th></tr></thead>
              <tbody>{recentFindings.map(({ key, title, findingId, evidence, ...preview }) => (
                <tr key={key}><th scope="row"><button type="button" className="review-sidebar-finding-jump" onClick={() => {
                  const target = document.getElementById(`review-finding-${findingId ?? key}`);
                  const category = target?.closest<HTMLDetailsElement>('.review-issue-category');
                  if (category) category.open = true;
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView?.({ block: 'center' });
                }}>{shortReviewIssueTitle(title)}</button></th><td>
                  <span className="review-sidebar-source">
                    {evidence?.lines ? <>
                      <strong>{evidence.lines} {evidence.lines === 1 ? 'line' : 'lines'}</strong>
                      <span>Across {evidence.highlightedFiles} {evidence.highlightedFiles === 1 ? 'file' : 'files'}</span>
                    </> : evidence?.files.length ? <strong>{evidence.files.length} {evidence.files.length === 1 ? 'file' : 'files'}</strong>
                      : 'filePath' in preview && preview.filePath ? <strong>{'lineNumber' in preview && preview.lineNumber ? '1 line · ' : ''}1 file</strong> : <strong>0</strong>}
                  </span>
                  {findingId && <button type="button" className="review-sidebar-finding-open" aria-label={`Open issue detail: ${title}`}
                    title="Open issue detail" onClick={() => onOpenFinding(findingId)}><ExternalLink size={16} aria-hidden="true" /></button>}
                </td></tr>
              ))}</tbody>
              {moreIssues > 0 && <tfoot className="review-sidebar-issue-footer"><tr><td colSpan={2}><ReviewTableAction onClick={onViewAll}>{moreIssues} more {moreIssues === 1 ? 'issue' : 'issues'}</ReviewTableAction></td></tr></tfoot>}
            </table> : <p>{findingsError ? 'Issues unavailable' : 'No issues recorded yet'}</p>}
          </div>
        </section>
        <section><h3>Risk</h3><dl>
          {['Critical', 'High', 'Medium', 'Low'].map(level => <div key={level}><dt className="review-risk-label" data-risk={level.toLowerCase()}>{level}</dt><dd>{findingsError ? '—' : findings.filter(finding => findingRiskLevel(finding)?.toLowerCase() === level.toLowerCase()).length}</dd></div>)}
        </dl></section>
        <section><h3>Review</h3><dl>
          <div><dt>Review scope</dt><dd>{config.scopeMode === 'focused' ? 'Focused Review' : 'Full Review'}</dd></div>
          <div><dt>Duration</dt><dd>{narrative.timing.duration}</dd></div>
          <div><dt>Source reviewed</dt><dd>{narrative.reviewedSourceCount ?? '—'}</dd></div>
          <div><dt>Reviewed time</dt><dd>{reviewedTime ? formatReviewTimestamp(reviewedTime) : state === 'Completed' || awaitsReviewDecision(state) ? 'Unavailable' : 'Review incomplete'}</dd></div>
        </dl>
          {objective && <section className="review-overview-objective" aria-label="Goal">
            <div className="review-goal-heading">
              <h3>Goal</h3>
              {shortGoal !== goalText && <button type="button" className="btn-link" onClick={() => setGoalOpen(true)}>Expand</button>}
            </div>
            <p className="review-goal-text">{shortGoal}</p>
            <Modal isOpen={goalOpen} title="Review goal" width={640} onClose={() => setGoalOpen(false)}>
              <p className="review-goal-text">{goalText}</p>
            </Modal>
            {supportiveDocuments.length > 0 && <div className="review-source-tags" aria-label="References">{supportiveDocuments.map(document => <span key={document.id} className="review-source-tag" title={document.name}>{document.name}</span>)}</div>}
          </section>}
        </section>
        {onCancel && <section><button className="btn-secondary" type="button" onClick={onCancel} disabled={cancelling}><X size={15} aria-hidden="true" /> {cancelling ? 'Cancelling…' : 'Cancel review'}</button></section>}
      </aside>
    </div>
  );
}

function FeedbackComposer({ value, files, submitting, notice, onChange, onFilesChange, onSubmit, inputRef }: {
  value: string;
  files: File[];
  submitting: boolean;
  notice: string | null;
  onChange: (value: string) => void;
  onFilesChange: (files: File[]) => void;
  onSubmit: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement>;
}) {
  const [expanded, setExpanded] = useState(false);
  const composerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const composer = composerRef.current;
    const surface = composer?.closest('.review-activity-screen')?.querySelector('.review-activity-surface');
    if (!composer || !surface) return;
    const align = () => {
      const { left, width } = surface.getBoundingClientRect();
      composer.style.setProperty('--review-composer-center', `${left + width / 2}px`);
      composer.style.setProperty('--review-composer-width', `${Math.max(0, width - 24)}px`);
    };
    align();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(align);
    observer?.observe(surface);
    window.addEventListener('resize', align);
    return () => { observer?.disconnect(); window.removeEventListener('resize', align); };
  }, []);
  return (
    <aside ref={composerRef} className={`review-feedback-composer${expanded ? ' is-expanded' : ''}`} aria-label="Review feedback">
      <form onSubmit={event => { event.preventDefault(); onSubmit(); }}>
        <label className="visually-hidden" htmlFor="review-feedback-message">Write feedback about this review</label>
        <div className="review-feedback-entry"><textarea ref={inputRef} id="review-feedback-message" rows={expanded ? 3 : 1} value={value} onFocus={() => setExpanded(true)} onBlur={() => { if (!value.trim() && files.length === 0) setExpanded(false); }} onChange={event => onChange(event.target.value)} placeholder="Write feedback…" />
          <div className="review-feedback-controls">
            <label className="review-attach-button" htmlFor="review-feedback-attachments" title="Attach supportive documents"><Paperclip size={20} aria-hidden="true" /><span className="visually-hidden">Attach supportive documents</span></label>
            <input id="review-feedback-attachments" className="visually-hidden" type="file" multiple accept=".txt,.md,.pdf,.png,.jpg,.jpeg,.webp" onChange={event => onFilesChange(Array.from(event.target.files ?? []))} />
            <button className="btn-primary review-feedback-send" type="submit" aria-label={submitting ? 'Sending feedback' : 'Send feedback'} title={submitting ? 'Sending feedback' : 'Send feedback'} disabled={submitting || (!value.trim() && files.length === 0)}><Send size={20} aria-hidden="true" /></button>
          </div>
        </div>
        {files.length > 0 && <div className="review-feedback-files" role="group" aria-label="Attached supportive documents">{files.map((file, index) => <span key={`${file.name}-${file.size}-${index}`}><Paperclip size={13} aria-hidden="true" />{truncateReviewSourceName(file.name)}<button type="button" title={`Remove ${file.name}`} aria-label={`Remove ${file.name}`} onClick={() => onFilesChange(files.filter((_, fileIndex) => fileIndex !== index))}><X size={12} aria-hidden="true" /></button></span>)}</div>}
        {notice && <p className="review-feedback-notice" role="status">{notice}</p>}
      </form>
    </aside>
  );
}

function DecisionHistory({ decisions, hasOlder, loadingOlder, olderError, onLoadOlder }: { decisions: ReviewDecisionRecord[]; hasOlder: boolean; loadingOlder: boolean; olderError: string | null; onLoadOlder: () => void }) {
  return (
    <section className="review-decision-history" aria-labelledby="activity-history-heading">
      <div className="review-section-heading"><div><h2 id="activity-history-heading">Human decision history</h2><p>Human feedback is kept separate from the automated activity log.</p></div></div>
      {decisions.map(decision => <DecisionRecord key={decision.id} decision={decision} />)}
      {olderError && <p className="review-history-unavailable" role="alert">{olderError}</p>}
      {hasOlder && <button className="btn-secondary review-decision-history-more" type="button" onClick={onLoadOlder} disabled={loadingOlder}>{loadingOlder ? 'Loading older decisions…' : 'Load older decisions'}</button>}
    </section>
  );
}

function DecisionRecord({ decision }: { decision: ReviewDecisionRecord }) {
  return <article className="review-human-history-record"><MessageSquare size={14} aria-hidden="true" /><div><strong>{decisionLabel(decision.decision)}</strong><p>{decision.comment || 'No written rationale was supplied.'}</p>{decision.attachments && decision.attachments.length > 0 && <div className="review-source-tags" role="group" aria-label="Feedback attachments">{decision.attachments.map(attachment => <DecisionAttachmentAction key={attachment.id} decision={decision} attachment={attachment} />)}</div>}<span>{decision.reviewer || 'Reviewer not supplied'} · {formatReviewTimestamp(decision.createdAt) || 'Time not supplied'}</span></div></article>;
}

function DecisionAttachmentAction({ decision, attachment }: { decision: ReviewDecisionRecord; attachment: NonNullable<ReviewDecisionRecord['attachments']>[number] }) {
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!signedUrl || expiresAt === null) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      setSignedUrl(null);
      setError('Download link expired. Request a new one.');
      return;
    }
    const timeout = window.setTimeout(() => {
      setSignedUrl(null);
      setError('Download link expired. Request a new one.');
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [signedUrl, expiresAt]);

  async function prepareDownload() {
    setLoading(true);
    setError(null);
    setSignedUrl(null);
    try {
      const result = await api.getReviewDecisionAttachmentDownload(decision.projectId, decision.sessionId, decision.id, attachment.id);
      const url = new URL(result.signedUrl);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Unsupported download link');
      const nextExpiry = Date.parse(result.expiresAt);
      if (!Number.isFinite(nextExpiry) || nextExpiry <= Date.now()) throw new Error('Expired download link');
      setExpiresAt(nextExpiry);
      setSignedUrl(url.toString());
    } catch {
      setError('Could not prepare the download link. Try again.');
    } finally {
      setLoading(false);
    }
  }

  return <div className="review-decision-attachment" aria-live="polite">
    <button type="button" className="review-source-tag review-source-tag-action" title={attachment.fileName} aria-label={`${signedUrl ? 'Refresh' : 'Get'} download link for ${attachment.fileName}`} onClick={() => void prepareDownload()} disabled={loading}>
      <Paperclip size={14} aria-hidden="true" /> {loading ? 'Preparing…' : attachment.fileName}
    </button>
    {signedUrl && <a className="review-decision-attachment-link" href={signedUrl} target="_blank" rel="noopener noreferrer" download>Download {attachment.fileName}</a>}
    {error && <span className="review-decision-attachment-error" role="alert">{error}</span>}
  </div>;
}
