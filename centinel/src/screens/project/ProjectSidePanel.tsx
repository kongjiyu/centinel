import { approvalTarget } from '../../check/resultApproval';
import { ResultApproval } from '../check/ResultApproval';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Download, LayoutList, LoaderCircle, Lock, Play, RotateCcw, Globe, ShieldCheck } from 'lucide-react';
import { api } from '../../api/client';
import { checkProblemSummary } from '../../check/result';
import { isRequirementDiscoverySource } from '../../check/requirementGroups';
import { problemCountTone, ProblemCountIcon } from '../../components/ProblemCountIcon';
import { Icon } from '../../components/Icon';
import { CornersIn, CornersOut } from '../../components/cornerIcons';
import { MODE_LABEL, useProjectPrefs, type PermissionMode } from '../../check/projectPrefs';
import type { LatestResult } from '../../check/latestResult';
import type { CheckProblem } from '../../check/result';
import type { ProblemAttachment } from '../../check/conversation';
import { ProjectOverviewMain, ProjectOverviewRail, ReviewState, problemLook, useReviewTrace } from './ProjectOverview';
import { RequirementsSection, SourcesSection } from './ProjectManage';
import { rememberRetriedReview, useChecks } from '../../check/store';
import type { ReviewLiveView } from '../../check/live';
import { parseReviewProgress } from '../../reviewViewModel';
import { CodeReviewWorkers } from '../check/CodeReviewWorkers';
import { projectLocalFolder } from '../../check/projectWorkspace';
import type { CheckData } from '../../check/useCheckData';
import type { CheckRecord } from '../../check/types';
import type { Artifact, EvidenceSufficiencyAssessment, Project, Screen } from '../../types';
import { userFacingError } from '../../utils/userFacingError';
import './ProjectConversation.css';

type Navigate = (screen: Screen) => void;
const DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };

/**
 * The project side panel (DESIGN.md §4.4). Collapsed: the latest check's problem count, numbers and problems.
 * Expanded over the conversation: risk counts, every problem with its evidence, requirements and sources
 * to manage, how it is tested and checks. Everything is read from saved records.
 */
export function ProjectSidePanel({ project, latest, onOpen, open, onToggle, artifacts, onSourcesChanged, codeFiles, mode, accountGiven, checks, onNavigate, onRunFullCheck, onRunAgain, checkLabel, onOpenCheck, onAsk, evidenceAssessment, live, loadError, approvalCheck }: {
  approvalCheck?: CheckRecord | null;
  project: Project; latest: LatestResult; onOpen(): void; open: boolean; onToggle(): void;
  artifacts: Artifact[]; onSourcesChanged(): void; codeFiles: number;
  mode: PermissionMode; accountGiven: boolean;
  checks: ReturnType<typeof useChecks>; onNavigate: Navigate; onRunFullCheck?(): void; onRunAgain?(problem: CheckProblem): void; checkLabel?: string;
  /** The check page's features in the panel (25 Nov 2026): ask about a problem and PDF page coverage. */
  onAsk?(attachment: ProblemAttachment): void; evidenceAssessment?: EvidenceSufficiencyAssessment | null;
  /** Opens a saved check in this panel instead of on its own page. */
  onOpenCheck?(check: ReturnType<typeof useChecks>[number]): void;
  live?: ReviewLiveView;
  loadError?: string | null;
}) {
  const [exporting, setExporting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const retryRequest = useRef<{ reviewId: string; key: string }>();
  const documents = artifacts.filter(isRequirementDiscoverySource);
  const [message, setMessage] = useState<string | null>(null);
  const { result, review } = latest;
  const problems = result ? [...result.proven, ...result.foundInCode] : [];
  const problemSummary: Partial<ReturnType<typeof checkProblemSummary>> = result ? checkProblemSummary(result) : {};
  const running = !!result && !result.finished;
  const reviewDone = !!review && result?.codeState === 'done';
  const tally = result?.requirements ?? null;
  const hasFolder = !!projectLocalFolder(project);
  const download = async () => {
    if (!review) return;
    setExporting(true);
    setMessage(null);
    try {
      const report = await api.exportProjectReport(project.id, { reviewId: review.id, ...(approvalCheck?.reviewId === review.id ? { check: { id: approvalCheck.id, ...approvalTarget(approvalCheck) } } : {}) });
      const target = report.downloads.pdf ?? report.downloads.markdown;
      if (!target) throw new Error('The report has no download link.');
      if (typeof window !== 'undefined' && '__TAURI_IPC__' in (window as object)) { const shell = await import('@tauri-apps/api/shell'); await shell.open(target); }
      else globalThis.open(target, '_blank', 'noopener');
      setMessage('The report opened in your browser.');
    } catch (cause) {
      setMessage(userFacingError(cause, 'The report could not be created. Try again.'));
    } finally {
      setExporting(false);
    }
  };
  // Provider pauses resume with the saved context. Other retries refresh the sources.
  const retryable = !!review && ['failure', 'failed', 'blocked', 'cancelled'].includes(review.status);
  const retry = async () => {
    if (!review || retrying) return;
    const request = retryRequest.current?.reviewId === review.id ? retryRequest.current
      : { reviewId: review.id, key: globalThis.crypto?.randomUUID?.() ?? `retry-${review.id}-${Date.now()}` };
    retryRequest.current = request;
    setRetrying(true);
    setMessage(null);
    try {
      const providerPaused = review.status === 'blocked' && parseReviewProgress(review.progressJson)?.stage === 'provider_paused';
      const next = await api.retryStaticSession(project.id, review.id, {
        refreshSourceManifest: !providerPaused, idempotencyKey: request.key, ...(providerPaused ? { resumeProviderPause: true } : {}),
      });
      if (!next?.id || next.id === review.id || next.projectId !== project.id) throw new Error('The service did not return a new review attempt.');
      rememberRetriedReview(next, project.name);
      setMessage('Opened the retried code review.');
      onNavigate({ name: 'project', projectId: project.id, reviewId: next.id });
      retryRequest.current = undefined;
    } catch (cause) {
      setMessage(userFacingError(cause, 'The code review could not start again. Try again.'));
    } finally {
      setRetrying(false);
    }
  };

  const latestLabel = checkLabel ?? `Latest check${latest.at ? ` · ${new Date(latest.at).toLocaleDateString(undefined, DAY)}` : ''}`;
  const toggleLabel = open ? 'Back to the conversation' : 'Show the whole project';
  const trace = useReviewTrace(project.id, open && review ? review.id : null);

  const summary = latest.loading ? <p className="pc-empty"><Icon icon={LoaderCircle} className="ci-spin" /> Loading…</p>
    : !result ? <p className="pc-empty">No check has run yet. Use Run a full check.</p>
    : <>
      <p className={`pc-latest-verdict${!running && problems.length ? ` problem-count-tone is-${problemCountTone(problemSummary)}` : ''}`}>
        {running ? <Icon icon={LoaderCircle} className="ci-spin" /> : <ProblemCountIcon summary={problemSummary} />}
        <span>{running ? 'A check is running' : problems.length ? `${problems.length} problem${problems.length === 1 ? '' : 's'}` : problemSummary.coverageIncomplete ? 'Check incomplete' : 'No problems found'}{open && !running && result.proven.length > 0 ? `. ${result.proven.length} proven in the browser.` : ''}</span>
      </p>
      {!open && !running && result.proven.length > 0 && <p className="pc-latest-sub">{result.proven.length} proven in the browser</p>}
      {!running && (
        <div className="pc-latest-numbers">
          <div><small>Browser</small><b>{result.browserState === 'not_requested' || result.browserState === 'not_started' ? '–' : result.proven.length}</b></div>
          <div><small>Code</small><b>{result.codeState === 'not_requested' || result.codeState === 'not_started' ? '–' : result.foundInCode.length}</b></div>
          <div><small>Not met</small><b>{tally ? tally.notMet : '–'}</b>{tally ? <small className="pc-of"> /{tally.total}</small> : null}</div>
        </div>
      )}
    </>;

  return (
    <aside className={`pc-side${open ? ' is-open' : ''}`} aria-label="What Centinel knows">
      <div className="pc-side-top">
        <div className="pc-side-heading">
          <h2>{open ? project.name : latestLabel}</h2>
          {open && <ReviewState review={review} />}
          {open && <span className="pc-side-meta">{latestLabel}</span>}
        </div>
        <div className="pc-side-actions">
          {open && reviewDone && <button type="button" className="ck-button is-primary is-small" onClick={() => void download()} disabled={exporting}><Icon icon={Download} />{exporting ? 'Creating report…' : 'Download report'}</button>}
          {open && retryable && <button type="button" className="ck-button is-small" onClick={() => void retry()} disabled={retrying}><Icon icon={RotateCcw} />{retrying ? 'Starting…' : 'Retry the code review'}</button>}
          {open && !retryable && hasFolder && onRunFullCheck && <button type="button" className="ck-button is-small" onClick={onRunFullCheck} disabled={running}><Icon icon={Play} shape="play" />Run a full check</button>}
          <button type="button" className="pc-side-toggle" onClick={onToggle} aria-expanded={open} aria-controls="pc-side-more"
            aria-label={toggleLabel} title={toggleLabel}>
            <Icon icon={open ? CornersIn : CornersOut} />
          </button>
        </div>
      </div>
      {open && (message || loadError) && <p className="pc-empty pc-side-message" role="status">{message || loadError}</p>}
      {!open ? (
        <div className="pc-side-body">
          <section className="pc-side-col pc-side-latest">
            {summary}
            {result && problems.length > 0 && <>
              <h2>Problems</h2>
              <ul className="pc-latest-problems">
                {problems.map(problem => {
                  const look = problemLook(problem);
                  return <li key={problem.key}><Icon icon={look.icon} shape={look.shape} className={look.className} /><span title={problem.title}>{problem.title}</span></li>;
                })}
              </ul>
            </>}
            {result && <button type="button" className="ck-link pc-open-result" onClick={onOpen}><Icon icon={LayoutList} />Open the full result</button>}
          </section>
        </div>
      ) : (
        <div className="pc-side-body" id="pc-side-more">
          <section className="pc-side-col pc-side-main pc-side-extra" aria-label="Latest check">
            {latest.loading && !loadError && <p className="pc-empty" role="status">Loading the selected Check…</p>}
            {result?.codeState === 'running' && (live?.workers.length
              ? <CodeReviewWorkers workers={live.workers} />
              : <p className="pc-empty" role="status">{live?.stageLabel ?? 'The code review is queued.'}</p>)}
            {approvalCheck && <ResultApproval check={approvalCheck} updatedAt={latest.autoTest?.updatedAt ?? latest.review?.updatedAt} />}
            <ProjectOverviewMain projectId={project.id} latest={latest} trace={trace}
              onReplay={onRunAgain} onAsk={onAsk} evidenceAssessment={evidenceAssessment} />
          </section>
          <section className="pc-side-col pc-side-extra">
            <ProjectOverviewRail latest={latest} trace={trace}>
              <RequirementsSection key={project.id} projectId={project.id} requirements={latest.requirements} tally={tally} documents={documents}
                reviewStatusKey={review ? `${review.id}:${review.status}` : undefined}
                analysisMap={review && trace?.review.id === review.id ? trace.analysisMap : null}
                findings={latest.findings.filter(finding => finding.sessionId === review?.id)}
                tests={latest.autoTest?.tests ?? []} onChanged={latest.reload} />
              <SourcesSection project={project} artifacts={artifacts} onChanged={onSourcesChanged} />
              <section aria-label="How it is tested">
                <h3>How it is tested</h3>
                <ul>
                  <li><Icon icon={Globe} /><span>{hasFolder ? 'Centinel starts the app itself' : 'No folder on this computer, so browser tests cannot run'}</span></li>
                  <li><Icon icon={ShieldCheck} /><span>{MODE_LABEL[mode]} mode</span></li>
                  {accountGiven && <li><Icon icon={Lock} /><span>Test account given in the conversation</span></li>}
                </ul>
              </section>
              <section aria-label="Checks">
                <h3>Checks</h3>
                {checks.length ? (
                  <ul>
                    {checks.slice(0, 5).map(check => (
                      <li key={check.id}>
                        <button type="button" className="pc-check-link" title={check.title || undefined} onClick={() => onOpenCheck ? onOpenCheck(check) : onNavigate({ name: 'check', checkId: check.id })}>
                          {check.phase === 'done' ? <ProblemCountIcon summary={check} /> : <Icon icon={LoaderCircle} />}
                          <time dateTime={check.createdAt}>{new Date(check.createdAt).toLocaleDateString(undefined, DAY)}</time>
                          <span className={check.phase === 'done' ? `problem-count-tone is-${problemCountTone(check)}` : undefined}>{check.phase === 'done' ? `${check.problemCount ?? 0} ${check.problemCount === 1 ? 'problem' : 'problems'}` : check.phase === 'failed' ? 'Did not start' : 'Running'}</span>
                          <Icon icon={ChevronRight} className="pc-check-link-chevron" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="pc-empty">No checks on this computer yet.</p>}
              </section>
            </ProjectOverviewRail>
          </section>
        </div>
      )}
    </aside>
  );
}


export function CheckProjectSidebar({ project, check, data, onNavigate, open, onToggle, onAsk }: {
  project: Project; check: CheckRecord; data: CheckData; onNavigate: Navigate; open: boolean; onToggle(): void;
  onAsk?(attachment: ProblemAttachment): void;
}) {
  const prefs = useProjectPrefs(project.id);
  const checks = useChecks().filter(item => item.projectId === project.id);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!open || typeof api.listArtifacts !== 'function') return;
    let active = true;
    void api.listArtifacts(project.id).then(items => { if (active) setArtifacts(items); }).catch(() => undefined);
    return () => { active = false; };
  }, [open, project.id, version]);
  return <ProjectSidePanel project={project} approvalCheck={check} open={open} onToggle={onToggle} checkLabel="This check"
    latest={{ review: data.review, autoTest: data.autoTest,
      result: data.requirementsState === 'unavailable' ? { ...data.result, requirements: null } : data.result, requirements: data.requirements,
      findings: data.findings, at: check.finishedAt ?? check.createdAt, loading: false, reload: () => setVersion(value => value + 1) }}
    onOpen={() => { if (open) onToggle(); else document.querySelector<HTMLElement>('.ck-detail-content')?.scrollTo?.({ top: 0 }); }}
    artifacts={artifacts} onSourcesChanged={() => setVersion(value => value + 1)}
    codeFiles={artifacts.filter(item => item.source === 'repository').length}
    mode={prefs.mode} accountGiven={prefs.accountReminderShown} checks={checks} onNavigate={onNavigate}
    onAsk={onAsk} evidenceAssessment={data.evidenceAssessment} live={data.live} loadError={data.loadError} />;
}
