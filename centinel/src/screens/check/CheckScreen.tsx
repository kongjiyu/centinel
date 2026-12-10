import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, Clock, Code, Download, FileText, Flag, Folder, Image, Info, ListX, LoaderCircle, MessageCircle, MonitorCheck, OctagonAlert, Plus, Sparkles, Square, TriangleAlert } from 'lucide-react';
import { UnitTestsSummary } from './UnitTestsSummary';
import { CodeReviewFile, CodeReviewWorkers } from './CodeReviewWorkers';
import { RunScreenshotButton, RunTimeline } from './RunTimeline';
import { api } from '../../api/client';
import { PdfVisualCoverage } from '../../components/PdfVisualCoverage';
import { laneNumber } from '../../autotest/presentation';
import { LoadingSkeleton } from '../../components/LoadingSkeleton';
import { Icon } from '../../components/Icon';
import { checkProblemSummary, type StuckTest, type CheckProblem, type CheckResult } from '../../check/result';
import type { ProblemAttachment } from '../../check/conversation';
import { checkName } from '../../check/checkName';
import { checkingSources, readinessGaps } from '../../check/readiness';
import { stopPreparingCheck } from '../../check/runner';
import { exportCheckSummary } from '../../check/exportCheckSummary';
import { markCheckViewed, updateCheck, useCheck } from '../../check/store';
import { readPrefs } from '../../check/projectPrefs';
import { type CheckRecord } from '../../check/types';
import { useCheckData, type CheckData } from '../../check/useCheckData';
import type { RiskLevel } from '../../riskPolicy';
import type { Project, Screen } from '../../types';
import { reviewFailureMessage, userFacingError } from '../../utils/userFacingError';
import { BrowserTiles } from './BrowserTiles';
import { StartupQuestionDialog } from './StartupQuestionDialog';
import { useCheckLibrary } from './CheckSourceLibrary';
import type { Artifact } from '../../types';
import { CheckActionLabel, CheckFollowUp, CheckProjectHeader, CheckProjectLayout } from './CheckProjectWorkspace';
import { CheckProjectSidebar } from '../project/ProjectSidePanel';
import './Check.css';
import { animateCheckTransition } from '../../check/checkTransition';

type Navigate = (screen: Screen) => void;

/** Renders `code` spans from saved text as code; everything else stays plain text. */
export function InlineText({ text }: { text: string }) {
  const parts = text.split(/(`[^`\n]+`)/g);
  return <>{parts.map((part, index) => part.length > 2 && part.startsWith('`') && part.endsWith('`') ? <code key={index} className="ck-code">{part.slice(1, -1)}</code> : part)}</>;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}` : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return minutes ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function CheckScreen({ checkId, onNavigate, projects }: { checkId: string; onNavigate: Navigate; projects?: Project[] }) {
  const check = useCheck(checkId);
  const [expanded, setExpanded] = useState(false);
  const [explanation, setExplanation] = useState<{ checkId: string; attachment: ProblemAttachment }>();
  const library = useCheckLibrary(projects ? check?.projectId : undefined);
  const data = useCheckData(check);
  const showResult = !!check && !!data && (check.phase === 'failed' || check.phase === 'done' || data.result.finished);
  useLayoutEffect(() => {
    if (data) animateCheckTransition(checkId, document.querySelector<HTMLElement>('.ck-detail-content'));
  }, [checkId, !!data]);
  useEffect(() => {
    if (!showResult) return;
    const markVisible = () => {
      if (document.visibilityState === 'visible') markCheckViewed(checkId);
    };
    markVisible();
    document.addEventListener('visibilitychange', markVisible);
    return () => document.removeEventListener('visibilitychange', markVisible);
  }, [checkId, showResult]);
  if (!check) {
    return (
      <div className="ck-screen ck-empty">
        <h1 className="ck-title">This check is not on this device</h1>
        <p className="ck-sub">Checks are listed on the computer where they were started. The project and its saved results are still under Details.</p>
        <button type="button" className="ck-button is-primary" onClick={() => onNavigate({ name: 'new-check' })}><Icon icon={Plus} />New check</button>
      </div>
    );
  }
  if (!data) return null;
  const project = projects?.find(item => item.id === check.projectId);
  const header = projects && <CheckProjectHeader check={check} project={project} onNavigate={onNavigate} library={library} checkHeading={{
    name: checkName(check),
    duration: showResult && data.evidenceLoaded && check.phase !== 'failed' ? resultDuration(check, data) : undefined,
    problems: showResult && data.evidenceLoaded && check.phase !== 'failed' ? checkProblemSummary(data.result) : undefined,
    report: showResult && data.evidenceLoaded && <CheckReportAction key={check.id} check={check} data={data} toolbar />,
  }} />;
  const content = showResult && !data.evidenceLoaded
    ? <div className="ck-screen"><section className="ck-panel">{header}
      <CheckInterruptionNotices check={check} data={data} />
      {data.loadError ? <p role="status">{data.loadError}</p>
      : <LoadingSkeleton className="ck-result-skeleton" label="Loading the saved result" />}</section></div>
    : showResult ? <ResultView check={check} data={data} onNavigate={onNavigate} header={header}
      onExplain={project && typeof api.sendConversationRequest === 'function'
        ? attachment => setExplanation({ checkId, attachment }) : undefined} />
      : <LiveView check={check} data={data} onNavigate={onNavigate} header={header} />;
  const startup = <StartupQuestionDialog session={data.autoTest?.id === check.autoTestId ? data.autoTest : null} />;
  if (!projects) return <>{startup}{content}</>;
  return <>{startup}<CheckProjectLayout projectHeader
    expanded={expanded} onCloseSidebar={() => setExpanded(false)}
    composer={<CheckFollowUp key={check.id} check={check} projects={projects} onNavigate={onNavigate} available={showResult} library={library}
      explainProblem={explanation?.checkId === checkId ? explanation.attachment : undefined} />}
    sidebar={project && <CheckProjectSidebar key={check.id} project={project} check={check} data={data} onNavigate={onNavigate} open={expanded} onToggle={() => setExpanded(value => !value)}
      onAsk={typeof api.sendConversationRequest === 'function' ? attachment => { setExpanded(false); setExplanation({ checkId, attachment }); } : undefined} />}>
    {content}
  </CheckProjectLayout></>;
}

/* ------------------------------------------------------------------ Live */

type StepState = 'done' | 'current' | 'upcoming' | 'failed' | 'paused';

const PREP_TEXT: Record<NonNullable<CheckRecord['prepStep']>, string> = {
  project: 'Reading the project folder',
  documents: 'Adding your documents',
  github: 'Importing the repository from GitHub',
  readiness: checkingSources,
  review: 'Starting the code review',
  browser: 'Starting the browser tests',
};

function liveSteps(check: CheckRecord, data: CheckData) {
  const { result, autoTest } = data;
  const steps: Array<{ id: string; label: string; state: StepState }> = [];
  steps.push({ id: 'read', label: check.phase === 'preparing' ? PREP_TEXT[check.prepStep ?? 'project'] : 'Read the project', state: check.phase === 'preparing' ? 'current' : 'done' });
  if (check.autoTestId) {
    const started = !!autoTest && ['exploring', 'planning', 'testing', 'summarizing', 'completed'].includes(autoTest.stage);
    const failedEarly = autoTest?.stage === 'failed' && !autoTest.launch?.url;
    steps.push({ id: 'app', label: started ? 'Started the app' : 'Start the app', state: autoTest?.startupQuestion ? 'paused' : failedEarly ? 'failed' : started ? 'done' : check.phase === 'preparing' ? 'upcoming' : 'current' });
  }
  const paused = result.codeState === 'paused';
  const browserActive = check.mode !== 'code' && result.browserState !== 'paused';
  steps.push({ id: 'find', label: check.reviewId ? browserActive ? 'Find and prove problems' : 'Find problems in the code' : 'Test in the browser', state: paused ? 'paused' : check.phase === 'preparing' || !check.reviewId && steps.some(step => step.state === 'current' || step.state === 'paused') ? 'upcoming' : 'current' });
  steps.push({ id: 'result', label: 'Result', state: 'upcoming' });
  return steps;
}

function StageStrip({ steps }: { steps: ReturnType<typeof liveSteps> }) {
  return (
    <ol className="ck-steps" aria-label="Progress">
      {steps.map(step => (
        <li key={step.id} className={`is-${step.state}`} aria-current={step.state === 'current' ? 'step' : undefined}>
          {step.state === 'done' && <Icon icon={Check} />}
          {step.state === 'current' && <Icon icon={LoaderCircle} className="ci-spin" />}
          {step.state === 'failed' && <Icon icon={TriangleAlert} shape="triangle" />}
          {step.state === 'paused' && <Icon icon={Info} />}
          {step.state === 'upcoming' && step.id === 'result' && <Icon icon={Flag} />}
          <span>{step.state === 'paused' ? step.id === 'app' ? 'Awaiting startup answer' : 'Paused' : step.label}</span>
        </li>
      ))}
    </ol>
  );
}

function CheckInterruptionNotices({ check, data }: { check: CheckRecord; data: CheckData }) {
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const { review, autoTest, result } = data;
  const reviewReason = review?.failureReason ?? '';
  const paused = result.codeState === 'paused' || /assessment_paused|source_index.*paused|indexing.*paused/i.test(reviewReason);
  const blocked = review?.status === 'blocked';
  const hasReviewInterruption = !!review && (paused || blocked || result.codeState === 'failed');
  const browserFailed = autoTest?.stage === 'failed';
  const browserInterrupted = browserFailed && autoTest.error?.reason === 'interrupted' && check.mode === 'both';
  const retryStartup = result.browserState === 'paused' && check.mode === 'browser';
  const retry = async () => {
    if (!check.projectId || retrying) return;
    setRetrying(true);
    setRetryError(null);
    try {
      const run = await api.startAutoTest(check.projectId, {
        folder: check.folder, startupPermission: readPrefs(check.projectId).mode,
        ...(check.focus ? { request: check.focus } : {}),
      });
      updateCheck(check.id, { autoTestId: run.id, phase: 'running', finishedAt: undefined, viewedAt: undefined });
    } catch (cause) {
      setRetryError(userFacingError(cause, 'Browser startup could not be retried.'));
    } finally { setRetrying(false); }
  };
  if (!hasReviewInterruption && !browserFailed) return null;
  return <div className="ck-interruption-notices" aria-label="Check interruptions">
    {hasReviewInterruption && <div className="ck-setup-step" role="status">
      <Icon icon={paused ? Info : TriangleAlert} />
      <div><strong>{paused ? 'Code review paused' : blocked ? 'Code review blocked' : 'Code review stopped'}</strong>
        <p>{reviewFailureMessage(reviewReason || (paused ? 'The AI provider paused the review. Resume it when provider access is available.' : ''))}</p>
      </div>
    </div>}
    {browserFailed && <div className="ck-setup-step" role="status">
      <Icon icon={TriangleAlert} />
      <div><strong>{autoTest.launch?.url ? 'Browser tests stopped' : 'Browser check blocked before startup'}</strong>
        <p>{userFacingError(autoTest.error?.message, 'The browser run ended without recording a reason.')}</p>
        {check.requestedMode === 'both' && <p>This check switched to Code only.</p>}
        {retryError && <p role="alert">{retryError}</p>}
      </div>
      {(retryStartup || browserInterrupted) && check.projectId && <button type="button" className="ck-button is-small"
        onClick={() => void retry()} disabled={retrying}>{retrying ? 'Retrying…' : browserInterrupted ? 'Retry browser tests' : 'Retry browser startup'}</button>}
    </div>}
  </div>;
}

/** The running check. embedded: shown inside the project side panel, without the screen's own frame (25 Nov 2026). */
export function LiveView({ check, data, onNavigate, header, embedded = false, conversationProgress = false, stopInComposer = false }: { check: CheckRecord; data: CheckData; onNavigate: Navigate; header?: React.ReactNode; embedded?: boolean; conversationProgress?: boolean; stopInComposer?: boolean }) {
  const now = useNow(!conversationProgress);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const { result, review, findings, autoTest, live } = data;
  const wantsCode = check.mode !== 'browser';
  const wantsBrowser = check.mode !== 'code';

  const stop = async () => {
    if (check.prepStep === 'readiness') {
      stopPreparingCheck(check.id);
      return;
    }
    if (!check.projectId) return;
    setStopping(true);
    setStopError(null);
    try {
      await Promise.all([
        check.reviewId && result.codeState === 'running' ? api.cancelStaticSession(check.projectId, check.reviewId) : null,
        check.autoTestId && result.browserState === 'running' ? api.cancelAutoTest(check.projectId, check.autoTestId) : null,
      ]);
    } catch (cause) {
      setStopError(userFacingError(cause, 'The check could not be stopped. Try again.'));
    } finally {
      setStopping(false);
    }
  };

  const liveItems = result.codeState === 'running' || !data.evidenceLoaded ? live.problems : result.foundInCode;
  const codeItems = liveItems.filter(item => !item.documentIssue);
  const documentItems = liveItems.filter(item => item.documentIssue);
  const runningTests = (autoTest?.tests ?? []).filter(test => test.state === 'running');
  const lane = (name: string, state: string, content: React.ReactNode) => conversationProgress
    ? <details className="pc-progress-lane"><summary><span>{name}</span><span>{state === 'done' ? 'Completed' : state === 'running' ? 'In progress' : state === 'paused' ? 'Paused' : 'Not checked'}</span></summary>{content}</details>
    : content;

  const frame = (body: React.ReactNode) => embedded ? <div className="ck-live is-embedded">{body}</div> : (
    <div className="ck-screen ck-live">
      <div className="ck-glow is-low" aria-hidden="true" />
      <div className="ck-panel">{body}</div>
    </div>
  );
  return frame(
      <>
        {header}
        <header className="ck-live-head">
          {!conversationProgress && (header || embedded ? <h2 className="ck-live-status">Checking <span className="ci-pair ck-elapsed"><Icon icon={Clock} /><span className="ci-text">{formatElapsed(now - Date.parse(check.createdAt))}</span></span></h2>
            : <h1 className="ck-title">Checking {check.title || check.projectName}<span className="ci-pair ck-elapsed"><Icon icon={Clock} /><span className="ci-text">{formatElapsed(now - Date.parse(check.createdAt))}</span></span></h1>)}
          {!stopInComposer && ((check.phase === 'preparing' && check.prepStep === 'readiness') || check.phase === 'running' && (!conversationProgress || result.codeState === 'running' || result.browserState === 'running'))
            && <button type="button" className="ck-button" onClick={() => void stop()} disabled={stopping}><Icon icon={Square} />{stopping ? 'Stopping…' : 'Stop'}</button>}
        </header>
        <StageStrip steps={liveSteps(check, data)} />
        {stopError && <p className="ck-inline-message" role="alert"><Icon icon={TriangleAlert} shape="triangle" />{stopError}</p>}
        <CheckInterruptionNotices check={check} data={data} />
        {check.notes.length > 0 && <ul className="ck-notes">{check.notes.map(note => <li key={note}><Icon icon={Info} />{note}</li>)}</ul>}
        {!embedded && <GapNotes items={readinessGaps(check.readiness)} />}
        {data.loadError && <p className="ck-inline-message is-quiet" role="status"><Icon icon={Info} />{data.loadError}</p>}

        <div className="ck-live-sections" aria-live="polite">
          {wantsCode && lane('Code', result.codeState, (
            <div className="ck-live-sections">
              {result.codeState === 'running' && (
                <section className="ck-col" aria-label="Code review">
                  <div className="ck-col-head">
                    <span className="ci-pair"><Icon icon={Code} /><span className="ci-text">Code review</span></span>
                    {!live.workers.length && (live.currentFiles[0]
                      ? <CodeReviewFile path={live.currentFiles[0]} key={live.currentFiles[0]} />
                      : <span>{live.stageLabel}</span>)}
                  </div>
                  <CodeReviewWorkers workers={live.workers} />
                </section>
              )}
              <section className="ck-col" aria-label="Found in the code">
                <div className="ck-col-head">
                  <span className="ci-pair"><Icon icon={Code} /><span className="ci-text">Found in the code{codeItems.length > 0 && <span className="ck-tabular"> · {codeItems.length}</span>}</span></span>
                </div>
                {check.phase === 'preparing' && !check.reviewId && <p className="ck-col-note"><Icon icon={LoaderCircle} className="ci-spin" />{PREP_TEXT[check.prepStep ?? 'project']}</p>}
                {result.codeState === 'done' && data.evidenceLoaded && <p className="ck-col-note"><Icon icon={Check} />Code review finished{findings.length ? '' : ' with no problems'}.</p>}
                {codeItems.length > 0 && <ul className="ck-live-list">
                  {codeItems.map(item => (
                    <li key={item.key} className="ck-live-item">
                      <span className="ck-live-title">{item.title}{item.location && <small className="ck-mono">{item.location}</small>}</span>
                      <span className="ck-mark"><Icon icon={Code} />Code</span>
                    </li>
                  ))}
                </ul>}
                {result.codeState === 'running' && !liveItems.length && review && <p className="ck-col-empty">Problems appear here as soon as each one is confirmed.</p>}
              </section>
              {documentItems.length > 0 && <section className="ck-col" aria-label="Document Issues">
                <div className="ck-col-head">
                  <span className="ci-pair"><Icon icon={FileText} /><span className="ci-text">Document Issues <span className="ck-tabular">· {documentItems.length}</span></span></span>
                </div>
                <ul className="ck-live-list">
                  {documentItems.map(item => <li key={item.key} className="ck-live-item">
                    <span className="ck-live-title">{item.title}{item.location && <small className="ck-mono">{item.location}</small>}</span>
                    <span className="ck-mark"><Icon icon={Code} />Code</span>
                  </li>)}
                </ul>
              </section>}
            </div>
          ))}
          {wantsBrowser && lane('Browser', result.browserState, (
            <section className="ck-col" aria-label="Proving in the browser">
              <div className="ck-col-head">
                <span className="ci-pair"><Icon icon={MonitorCheck} /><span className="ci-text">{wantsCode ? 'Proving in the browser' : 'Testing in the browser'}</span></span>
              </div>
              {autoTest ? <BrowserTiles session={autoTest} /> : (
                <div className="ck-stage"><div className="ck-stage-waiting"><Icon icon={check.phase === 'preparing' ? LoaderCircle : Info} className={check.phase === 'preparing' ? 'ci-spin' : ''} /><span>{check.phase === 'preparing' ? 'Waiting for the project to be ready' : check.autoTestId ? 'Connecting to the browser tests…' : 'Browser tests are not running for this check.'}</span></div></div>
              )}
              {result.proven.length > 0 && (
                <>
                  <h3 className="ck-live-browser-findings ci-pair">
                    <Icon icon={MonitorCheck} /><span>Found in the browser<span className="ck-tabular"> · {result.proven.length}</span></span>
                  </h3>
                  <ul className="ck-live-list">
                    {result.proven.map(problem => (
                      <li key={problem.key} className="ck-live-item">
                        <span className="ck-live-title">{problem.title}{problem.location && <small className="ck-mono">{problem.location}</small>}</span>
                        <span className="ck-mark is-browser"><Icon icon={MonitorCheck} />Browser</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {runningTests.length > 0 && <span className="ck-visually-hidden">{runningTests.map(test => `${test.name} in browser ${test.laneId ? laneNumber(test.laneId) : ''}`).join(', ')}</span>}
            </section>
          ))}
        </div>
      </>
  );
}

/* ---------------------------------------------------------------- Result */

const RISK: Record<RiskLevel, { label: string; icon: typeof Info; shape?: 'triangle' }> = {
  critical: { label: 'Critical', icon: OctagonAlert },
  high: { label: 'High', icon: TriangleAlert, shape: 'triangle' },
  medium: { label: 'Medium', icon: TriangleAlert, shape: 'triangle' },
  low: { label: 'Low', icon: Info },
};

function ProblemRow({ problem, open, onToggle, check, onExplain }: {
  problem: CheckProblem; open: boolean; onToggle(): void; check: CheckRecord;
  onExplain?(attachment: ProblemAttachment): void;
}) {
  const reference = problem.findingId && check.reviewId ? { findingId: problem.findingId, reviewId: check.reviewId }
    : problem.testId && check.autoTestId ? { testId: problem.testId, autoTestId: check.autoTestId } : undefined;
  const risk = problem.risk ? RISK[problem.risk] : null;
  const bodyId = `ck-problem-${problem.key.replace(/[^\w-]/g, '')}`;
  return (
    <li className={`ck-row${open ? ' is-open' : ''}`}>
      <button type="button" className="ck-row-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span className="ck-row-title">{problem.title}{problem.location && <small className="ck-mono">{problem.location}</small>}</span>
        {risk && <span className={`ck-risk is-${problem.risk}`}><Icon icon={risk.icon} shape={risk.shape} />{risk.label}</span>}
        {problem.marks.includes('code') && <span className="ck-mark"><Icon icon={Code} />Code</span>}
        {problem.marks.includes('browser') && <span className="ck-mark is-browser"><Icon icon={MonitorCheck} />Browser</span>}
        <Icon icon={open ? ChevronUp : ChevronDown} className="ck-chevron" />
      </button>
      {open && (
        <div className="ck-row-body ck-problem-body" id={bodyId}>
          <div className={`ck-pair${problem.codeSummary && problem.browserChecks ? '' : ' is-single'}`}>
            {problem.codeSummary && (
              <div className="ck-evidence">
                <small className="ci-pair"><Icon icon={problem.documentIssue ? FileText : Code} /><span className="ci-text">{problem.documentIssue || problem.citationWarning ? 'Review evidence' : 'In the code'}</span></small>
                <p><InlineText text={problem.codeSummary} /></p>
                {problem.codeEvidence && <pre className="ck-excerpt">{problem.codeEvidence}</pre>}
                {problem.recommendation && <div className="ck-fix"><strong>Suggested fix</strong><p><InlineText text={problem.recommendation} /></p></div>}
              </div>
            )}
            {problem.browserChecks && (
              <div className="ck-evidence">
                <small className="ci-pair"><Icon icon={MonitorCheck} /><span className="ci-text">In the browser</span></small>
                {problem.browserChecks.map((item, index) => (
                  <dl key={index} className="ck-expect">
                    <div><dt>Expected</dt><dd>{item.expected}</dd></div>
                    <div><dt>The page showed</dt><dd>{item.observed}</dd></div>
                  </dl>
                ))}
              </div>
            )}
          </div>
          {problem.runId && check.projectId && (
            <div className="ck-run-steps">
              <small className="ci-pair"><Icon icon={MonitorCheck} /><span className="ci-text">Steps in the browser</span></small>
              <RunTimeline projectId={check.projectId} runId={problem.runId} checkFailed checkSummary={problem.browserChecks?.[0]?.expected ?? null} />
            </div>
          )}
          <div className="ck-links">
            {onExplain && reference && <button type="button" className="ck-button is-small" onClick={() => onExplain({ label: problem.title, reference })}>
              <Icon icon={MessageCircle} />Ask about this problem
            </button>}
            {problem.runId && check.projectId && <>
              <RunScreenshotButton projectId={check.projectId} runId={problem.runId} />
            </>}
          </div>
          {problem.aiExplanation && (
            <div className="ck-ai">
              <small className="ci-pair"><Icon icon={Sparkles} /><span className="ci-text">AI explanation</span></small>
              <p><InlineText text={problem.aiExplanation} /></p>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** Short lines for parts that could not be checked, shown with the part they belong to. */
export function GapNotes({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="ck-gaps">
      {items.map(item => <li key={item}><Icon icon={Info} /><span>{item}</span></li>)}
    </ul>
  );
}

function stuckTitle(items: StuckTest[]) {
  return !items.length ? 'Browser test notes' : items.every(item => item.unclear) ? 'Browser tests with an unclear result' : 'Browser tests that could not finish';
}

/** A browser test that could not finish: its reason, and its steps showing where it stopped. */
function StuckRow({ item, projectId, open, onToggle }: { item: StuckTest; projectId: string; open: boolean; onToggle(): void }) {
  const bodyId = `ck-stuck-${item.key.replace(/[^\w-]/g, '')}`;
  return (
    <li className={`ck-row is-stuck${open ? ' is-open' : ''}`}>
      <button type="button" className="ck-row-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span className="ck-row-title">{item.name}<small>{item.why}</small></span>
        <span className="ck-mark is-stuck"><Icon icon={TriangleAlert} shape="triangle" />{item.unclear ? 'Unclear' : 'Could not finish'}</span>
        <Icon icon={open ? ChevronUp : ChevronDown} className="ck-chevron" />
      </button>
      {open && (
        <div className="ck-row-body" id={bodyId}>
          {item.reason && <p className="ck-stuck-reason">{item.reason}</p>}
          <div className="ck-run-steps">
            <small className="ci-pair"><Icon icon={MonitorCheck} /><span className="ci-text">Steps in the browser</span></small>
            <RunTimeline projectId={projectId} runId={item.runId} shownReason={item.reason} />
          </div>
        </div>
      )}
    </li>
  );
}

function NumberCard({ icon, label, children }: { icon: typeof Info; label: string; children: React.ReactNode }) {
  return (
    <div className="ck-number">
      <p className="ci-pair"><Icon icon={icon} /><span className="ci-text">{label}</span></p>
      <div className="ck-number-value">{children}</div>
    </div>
  );
}

function RequirementsValue({ result }: { result: CheckResult }) {
  const tally = result.requirements;
  if (!tally) return <span className="ck-number-text">No requirements in this check</span>;
  if (tally.notMet === 0 && tally.notChecked === 0) return <span className="ck-number-text">All {tally.total} met</span>;
  return <><b>{tally.notMet}</b><small>of {tally.total}{tally.notChecked ? ` · ${tally.notChecked} not checked` : ''}</small></>;
}

function resultDuration(check: CheckRecord, data: CheckData) {
  const finished = Date.parse(check.finishedAt ?? data.review?.updatedAt ?? data.autoTest?.updatedAt ?? check.updatedAt);
  const elapsed = finished - Date.parse(check.createdAt);
  return Number.isFinite(elapsed) ? formatDuration(Math.max(0, elapsed)) : undefined;
}

function CheckReportAction({ check, data, toolbar }: { check: CheckRecord; data: CheckData; toolbar?: boolean }) {
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const exportReport = async () => {
    setExporting(true);
    setExportMessage(null);
    try {
      if (!check.projectId || !check.reviewId || data.result.codeState !== 'done') {
        if (await exportCheckSummary(check, data)) setExportMessage('Check report exported.');
        return;
      }
      const report = await api.exportProjectReport(check.projectId, { reviewId: check.reviewId });
      const target = report.downloads.pdf ?? report.downloads.markdown;
      if (!target) throw new Error('The report has no download link.');
      if (typeof window !== 'undefined' && '__TAURI_IPC__' in (window as object)) { const shell = await import('@tauri-apps/api/shell'); await shell.open(target); }
      else globalThis.open(target, '_blank', 'noopener');
      setExportMessage('The report opened in your browser.');
    } catch (cause) {
      setExportMessage(userFacingError(cause, 'The report could not be created. Try again.'));
    } finally {
      setExporting(false);
    }
  };

  if (!data.review && !data.autoTest) return null;
  return <div className="ck-report-action">
    <button type="button" className={toolbar ? "ck-toolbar-item" : "ck-button"} aria-label="Export" onClick={() => void exportReport()} disabled={exporting}>
      <Icon icon={Download} />{toolbar ? <CheckActionLabel>{exporting ? 'Creating report…' : 'Export'}</CheckActionLabel> : <span>{exporting ? 'Creating report…' : 'Export'}</span>}
    </button>
    {exportMessage && <p className="ck-report-status" role="status">{exportMessage}</p>}
  </div>;
}

function ResultView({ check, data, onNavigate, header, onExplain }: {
  check: CheckRecord; data: CheckData; onNavigate: Navigate; header?: React.ReactNode;
  onExplain?(attachment: ProblemAttachment): void;
}) {
  const { result } = data;
  const duration = resultDuration(check, data);
  const documentIssues = result.foundInCode.filter(item => item.documentIssue);
  const codeIssues = result.foundInCode.filter(item => !item.documentIssue);
  const firstKey = (result.proven[0] ?? codeIssues[0] ?? documentIssues[0])?.key ?? null;
  const [openKey, setOpenKey] = useState<string | null>(firstKey);
  const userToggled = useRef(false);
  // Results arrive after the first render; open the top problem once, unless the person already chose.
  useEffect(() => { if (!userToggled.current && firstKey) setOpenKey(current => current ?? firstKey); }, [firstKey]);
  const toggle = (key: string) => { userToggled.current = true; setOpenKey(current => current === key ? null : key); };
  const groups: Array<{ id: string; label: string; icon: typeof Info; items: CheckProblem[] }> = [
    { id: 'proven', label: 'Proven in the browser', icon: MonitorCheck, items: result.proven },
    { id: 'code', label: check.mode === 'browser' ? 'Check coverage gaps' : 'Found in code', icon: check.mode === 'browser' ? Info : Code, items: codeIssues },
    { id: 'document', label: 'Document Issues', icon: FileText, items: documentIssues },
  ];


  return (
    <div className="ck-screen ck-result">
      <div className="ck-glow is-low" aria-hidden="true" />
      <div className="ck-panel">
        {header}
        <header className="ck-result-head">
          <div>
            {!header && <p className="ck-context">
              <span className="ci-pair"><Icon icon={Folder} /><span className="ci-text">{check.projectName}</span></span>
              {(check.phase === 'failed' || duration) && <>
                <span aria-hidden="true">·</span>
                <span className="ci-pair"><Icon icon={Clock} /><span className="ci-text">{check.phase === 'failed' ? 'did not start' : `checked in ${duration}`}</span></span>
              </>}
            </p>}
            {header ? <h2 className="ck-verdict">{result.verdict}</h2> : <h1 className="ck-verdict">{result.verdict}</h1>}
            {result.verdictDetail && <p className="ck-sub is-left">{result.verdictDetail}</p>}
          </div>
          {!header && <CheckReportAction check={check} data={data} />}
        </header>

        <CheckInterruptionNotices check={check} data={data} />
        {check.phase === 'failed' ? (
          <>
            <GapNotes items={readinessGaps(check.readiness)} />
            <div className="ck-actions-row">
              <button type="button" className="ck-button is-primary" onClick={() => onNavigate({ name: 'new-check' })}><Icon icon={Plus} />Start a new check</button>
            </div>
          </>
        ) : (
          <>
            <div className="ck-numbers">
              {check.mode !== 'code' && <NumberCard icon={MonitorCheck} label="Proven in the browser">
                {result.browserState === 'paused' ? <span className="ck-number-text">Paused</span> : result.browserState === 'not_requested' || result.browserState === 'not_started' ? <span className="ck-number-text">Not run</span> : <b>{result.proven.length}</b>}
              </NumberCard>}
              {check.mode !== 'browser' && <NumberCard icon={Code} label="Found in code">
                {result.codeState === 'not_requested' || result.codeState === 'not_started' ? <span className="ck-number-text">Not run</span> : <b>{result.foundInCode.length}</b>}
              </NumberCard>}
              <NumberCard icon={ListX} label="Requirements not met">{data.requirementsState === 'unavailable'
                ? <span className="ck-number-text">Requirements unavailable</span>
                : data.requirementsState === 'loading' ? <span className="ck-number-text">Loading…</span> : <RequirementsValue result={result} />}</NumberCard>
            </div>

            {groups.filter(group => group.items.length || (group.id === 'code' && result.codeGaps.length)).map(group => (
              <section key={group.id} className="ck-group" aria-label={group.label}>
                <h2 className="ck-group-title ci-pair"><Icon icon={group.icon} /><span className="ci-text">{group.label}</span></h2>
                {/* Parts of the code the review could not check are shown with the code problems (19 Nov 2026). */}
                {group.id === 'code' && <GapNotes items={result.codeGaps} />}
                {group.items.length > 0 && (
                  <ul className="ck-rows">
                    {group.items.map(problem => <ProblemRow key={problem.key} problem={problem} open={openKey === problem.key} onToggle={() => toggle(problem.key)} check={check} onExplain={onExplain} />)}
                  </ul>
                )}
              </section>
            ))}
            {(result.stuckTests.length > 0 || result.browserGaps.length > 0) && (
              <section className="ck-group" aria-label={stuckTitle(result.stuckTests)}>
                <h2 className="ck-group-title ci-pair"><Icon icon={result.stuckTests.length ? TriangleAlert : Info} shape={result.stuckTests.length ? 'triangle' : undefined} /><span className="ci-text">{stuckTitle(result.stuckTests)}</span></h2>
                <GapNotes items={result.browserGaps} />
                {result.stuckTests.length > 0 && check.projectId && (
                  <ul className="ck-rows">
                    {result.stuckTests.map(item => <StuckRow key={item.key} item={item} projectId={check.projectId!} open={openKey === item.key} onToggle={() => toggle(item.key)} />)}
                  </ul>
                )}
              </section>
            )}

            {result.requirements && result.requirements.notMetNames.length > 0 && (
              <section className="ck-group" aria-label="Requirements not met">
                <h2 className="ck-group-title ci-pair"><Icon icon={ListX} /><span className="ci-text">Requirements not met</span></h2>
                <ul className="ck-plain-list">{result.requirements.notMetNames.map(name => <li key={name}>{name}</li>)}</ul>
              </section>
            )}
          </>
        )}

        <footer className="ck-foot">
          <PdfVisualCoverage assessment={data.evidenceAssessment} />
          {/* How the check worked, folded away (19 Nov 2026: no separate Not checked section). */}
          {result.notes.length > 0 && (
            <details className="ck-about">
              <summary className="ci-pair"><Icon icon={Info} /><span className="ci-text">How this was tested</span></summary>
              <ul className="ck-method-notes">{result.notes.map(note => <li key={note}>{note}</li>)}</ul>
            </details>
          )}
          {result.browserTestCount > 0 && <p className="ci-pair"><Icon icon={Check} /><span className="ci-text">{result.passedBrowserTests} of {result.browserTestCount} browser tests passed.</span></p>}
          {result.unitTests && <UnitTestsSummary result={result.unitTests} />}
          {check.projectId && (
            <nav className="ck-details" aria-label="Details">
              <span>Details</span>
              <button type="button" className="ck-link" onClick={() => onNavigate({ name: 'project-detail', projectId: check.projectId! })}><Icon icon={Folder} />Project<Icon icon={ArrowRight} /></button>
            </nav>
          )}
        </footer>
      </div>
    </div>
  );
}
