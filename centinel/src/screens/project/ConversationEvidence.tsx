import { Fragment, useId, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, Code, ListX, MonitorCheck } from 'lucide-react';
import { Icon } from '../../components/Icon';
import type { ConversationReference, SavedConversationExplanation } from '../../check/conversationTypes';
import { getCheck, listChecks } from '../../check/store';
import { CHECK_MODES, type CheckRecord } from '../../check/types';
import { useCheckData } from '../../check/useCheckData';
import { InlineText } from '../check/CheckScreen';
import { RunTimeline } from '../check/RunTimeline';
import { CheckIssuePreview, SavedProjectProblem } from './ProjectOverview';

type EvidenceSection = SavedConversationExplanation['sections'][number];

function checkForEvidence(section: EvidenceSection, projectId: string, references: ConversationReference[]): CheckRecord | undefined {
  const { check, evidenceId } = section;
  if (!check || !evidenceId) return;
  const reference = references.find(({ findingId, testId, checkId, reviewId, autoTestId }) => !findingId && !testId && (
    reviewId && autoTestId ? evidenceId === `check:${checkId ?? `${reviewId}:${autoTestId}`}`
      : reviewId ? evidenceId === `review:${reviewId}` : autoTestId && evidenceId === `browser:${autoTestId}`));
  if (!reference) return;
  const { reviewId, autoTestId } = reference;
  const matches = (check: CheckRecord) => check.projectId === projectId && check.reviewId === reviewId && check.autoTestId === autoTestId;
  const exact = reference.checkId ? getCheck(reference.checkId) : undefined;
  if (exact && matches(exact)) return exact;
  if (!reference.checkId) {
    const local = listChecks().filter(matches);
    if (local.length === 1) return local[0];
  }
  return {
    id: reference.checkId ?? evidenceId, projectId, projectName: section.title,
    createdAt: '', updatedAt: '', phase: 'done', mode: check.mode,
    focus: '', reviewId, autoTestId, notes: [], documents: [],
  };
}

function SavedCheckDisclosure({ record, projectId, heading, children, counts }: {
  record?: CheckRecord; projectId: string; heading: ReactNode; children: ReactNode;
  counts: { browser?: string | number; code?: string | number; noRequirements: boolean };
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const data = useCheckData(record, undefined, true);
  const result = data?.evidenceLoaded && !data.loadError ? data.result : undefined;
  const unchecked = result?.finished ? result.notChecked.length + result.stuckTests.length : 0;
  const requirements = data?.requirementsState === 'ready' ? result?.requirements : undefined;
  const requirementsLabel = result && data?.requirementsState === 'ready' || !record && counts.noRequirements
    ? 'No requirements in this check'
    : record && !data?.loadError && (!result || data?.requirementsState === 'loading') ? 'Loading…' : 'Unavailable';
  return <>
    <button type="button" className="pc-saved-check-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      <Icon icon={ChevronRight} className="pc-ov-chevron" />{heading}
      {unchecked > 0 && <span className="pc-saved-check-unchecked">{unchecked} unchecked</span>}
    </button>
    <dl className="pc-check-card-counts">
      {counts.browser !== undefined && <div><dt><Icon icon={MonitorCheck} />Proven in the browser</dt>
        <dd>{result ? result.browserState === 'done' ? result.proven.length : 'Not checked' : counts.browser}</dd></div>}
      {counts.code !== undefined && <div><dt><Icon icon={Code} />Found in code</dt>
        <dd>{result ? result.codeState === 'done' ? result.foundInCode.length : 'Not checked' : counts.code}</dd></div>}
      <div><dt><Icon icon={ListX} />Requirements not met</dt><dd>{requirements
        ? <>{requirements.notMet}{requirements.notChecked > 0 && <small> · {requirements.notChecked} not checked</small>}</>
        : requirementsLabel}</dd></div>
    </dl>
    <div id={id} hidden={!open}>
      {open && <>
        {record && (result && data ? <CheckIssuePreview projectId={projectId} data={data} mode={record.mode} />
          : <p className="pc-label" role="status">{data?.loadError ? 'The full saved result is unavailable here.' : 'Loading saved result…'}</p>)}
        {children}
      </>}
    </div>
  </>;
}

export function ConversationEvidence({ explanation, projectId, references = [], onOpenProblem }: {
  explanation: SavedConversationExplanation; projectId: string; onOpenProblem?: (evidenceId: string, browserRunId?: string) => void;
  references?: ConversationReference[];
}) {
  const renderSavedProblem = (section: SavedConversationExplanation['sections'][number]) => section.problem
    ? <SavedProjectProblem problem={section.problem} projectId={projectId}
      limitations={section.limitations} /> : null;

  const renderSavedCheck = (section: SavedConversationExplanation['sections'][number], index: number) => {
    const check = section.check;
    if (!check) return null;
    const record = checkForEvidence(section, projectId, references);
    const title = record?.title?.trim() || section.title;
    const code = check.code;
    const browser = check.browser;
    const modules = code?.modules ?? [];
    const moduleFiles = new Set(modules.flatMap(item => item.files));
    const affectedFiles = code?.affectedFiles ?? [];
    const resultLabel = (value: string) => ({ pending_approval: 'Completed', completed: 'Completed', done: 'Completed', success: 'Completed',
      passed: 'Passed', failed: 'Failed', uncertain: 'Unclear', blocked: 'Could not finish', not_tested: 'Not run', cancelled: 'Stopped' }[value] ?? value.replaceAll('_', ' '));
    const displayMode = record?.mode ?? check.mode;
    const mode = CHECK_MODES.find(item => item.value === displayMode)?.label;
    const codeCoverageNotes = ['Some Code coverage is incomplete.', 'Some Code coverage remains unchecked.'];
    const codeCoverageIncomplete = code?.coverageIncomplete || section.limitations?.some(limit => codeCoverageNotes.includes(limit));
    const codeStatus = code?.status ? resultLabel(code.status) : undefined;
    const codeResult = codeStatus === 'Completed' && codeCoverageIncomplete ? 'Completed with gaps' : codeStatus;
    const browserResult = browser?.status ? resultLabel(browser.status) : undefined;
    const singlePartResult = displayMode === 'code' ? codeResult : displayMode === 'browser' ? browserResult : undefined;
    const detailLimitations = (section.limitations ?? []).filter(limit => ![...codeCoverageNotes,
      'The Browser test list is partial.', 'The Browser Check stopped before it finished. Remaining behavior is unchecked.',
      'Some Browser behavior remains unchecked.', 'Some Browser results are incomplete. Remaining behavior is unchecked.'].includes(limit));
    const browserCoverageNote = browser?.testCountPartial
      ? ['failed', 'cancelled'].includes(browser.status ?? '') ? 'The Browser Check stopped before it finished. Remaining behavior is unchecked.' : 'Some Browser behavior remains unchecked.'
      : browser?.assertionCountPartial || (browser?.testsWithoutVerdict ?? 0) > 0 ? 'Some Browser results are incomplete. Remaining behavior is unchecked.' : '';
    return <section key={section.evidenceId ?? index} className="pc-card pc-check-card pc-saved-check" aria-label={`Check ${title}`}>
      <SavedCheckDisclosure record={record} projectId={projectId} counts={{
        browser: displayMode !== 'code' ? browser?.provenProblemCount ?? (browserCoverageNote ? 'Not confirmed' : 'Unavailable') : undefined,
        code: displayMode !== 'browser' ? code?.problemCount ?? 'Unavailable' : undefined,
        noRequirements: displayMode === 'code' && code?.requirements?.length === 0 && !code.requirementsUnavailable,
      }} heading={<span className="pc-check-card-title">
          <span className="pc-saved-reference-label">Saved Check</span>
          <strong className="pc-saved-check-name">{title}</strong>
          <span className="pc-saved-check-mode">{mode}{singlePartResult && <> · {singlePartResult}</>}</span>
        </span>}>
      {codeCoverageIncomplete && <p className="pc-label">Some Code coverage remains unchecked.</p>}
      {browserCoverageNote && <p className="pc-label">{browserCoverageNote}</p>}
        {renderCheckContext()}
      </SavedCheckDisclosure>
    </section>;

    function renderCheckContext() {
      const context = <div className="pc-check-details">
      {section.summary && section.summary !== code?.summary && <p><InlineText text={section.summary} /></p>}
      {code && <section className="pc-saved-group" aria-label="Found in code">
        <h3>Code findings</h3>
        {displayMode === 'both' && codeResult && <p className="pc-ov-meta">{codeResult}</p>}
        {code.summary && <p><InlineText text={code.summary} /></p>}
        {!!code.problems?.length && <div className="pc-ov-issues">
          {code.problems.map((problem, problemIndex) => <SavedProjectProblem key={problem.findingId ?? problemIndex} problem={problem} projectId={projectId} />)}
        </div>}
        {code.problemCount === 0 && <p>No Code problems were recorded.</p>}
        {code.problemCount === null && <p>The Code problem count is unavailable.</p>}
        {!!code.moreProblems && <p className="pc-label">{code.moreProblems} more Code problems are in the saved Review.</p>}
        {!!code.coverage?.length && <div className="pc-saved-coverage" aria-label="Requirement coverage">
          <h5>Requirement coverage</h5><ul>{code.coverage.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul>
        </div>}
        {code.requirementsUnavailable ? <p role="status">Requirement coverage is unavailable for this Review.</p>
          : code.requirements?.length ? <div className="pc-table-scroll" tabIndex={0} role="region" aria-label="Saved requirements and coverage">
            <table className="pc-requirements-table" aria-label="Saved requirements and coverage"><thead><tr><th scope="col">Requirement</th><th scope="col">Review mapping status</th></tr></thead>
              <tbody>{code.requirements.map(requirement => <tr key={requirement.id}><th scope="row">{requirement.title || requirement.id}</th><td>{resultLabel(requirement.state)}</td></tr>)}</tbody>
            </table>
          </div> : <p>No requirements were saved for this Review.</p>}
        {!!(modules.length || affectedFiles.length) && <div className="pc-table-scroll" tabIndex={0} role="region" aria-label="Saved module and affected-file evidence">
          <table className="pc-module-table" aria-label="Saved module and affected-file evidence">
            <thead><tr>{modules.length > 0 && <th scope="col">Module</th>}<th scope="col">Affected files</th></tr></thead>
            <tbody>
              {modules.flatMap(module => module.files.map(path => <tr key={`${module.module}:${path}`}>
                {modules.length > 0 && <th scope="row">{module.module} <small>Inferred</small></th>}<td><code title={path}>{path}</code></td>
              </tr>))}
              {affectedFiles.filter(path => !moduleFiles.has(path)).map(path => <tr key={`file:${path}`}>
                {modules.length > 0 && <th scope="row">—</th>}<td><code title={path}>{path}</code></td>
              </tr>)}
            </tbody>
          </table>
        </div>}
        {!!code.qualityEvidence?.length && <div className="pc-saved-quality">
          <h5>Saved quality examples</h5><ul>{code.qualityEvidence.map((item, itemIndex) => <li key={itemIndex}>
            <strong>{item.quality}</strong>{item.path && <> · <code title={item.path}>{item.path}</code></>} · <InlineText text={item.impact} />
          </li>)}</ul>
        </div>}
      </section>}

      {browser && <section className="pc-saved-group" aria-label="Proven in the browser">
        <h3>Browser tests</h3>
        {displayMode === 'both' && browserResult && <p className="pc-ov-meta">{browserResult}</p>}
        <div className="pc-table-scroll"><table aria-label="Saved Browser measurements"><tbody>
          <tr><th scope="row">Failed Browser assertions</th><td>{browser.failedAssertionCount === null || browser.failedAssertionCount === undefined ? 'Unavailable' : `${browser.failedAssertionCount}${browser.assertionCountPartial ? ' · partial count' : ''}`}</td></tr>
          {browser.passedTestCount !== null && browser.passedTestCount !== undefined && <tr><th scope="row">Passed Browser tests</th><td>{browser.passedTestCount}</td></tr>}
          {browser.testsWithoutVerdict !== null && browser.testsWithoutVerdict !== undefined && <tr><th scope="row">Browser tests without a verdict</th><td>{browser.testsWithoutVerdict}</td></tr>}
          {browser.testCount !== null && browser.testCount !== undefined && <tr><th scope="row">Browser tests saved</th><td>{browser.testCount}{browser.testCountPartial ? ' so far' : ''}</td></tr>}
        </tbody></table></div>
        {!!browser.tests?.length && <div className="pc-table-scroll" tabIndex={0} role="region" aria-label="Saved Browser test evidence">
          <table className="pc-browser-tests" aria-label="Saved Browser test evidence"><thead><tr><th scope="col">Test</th><th scope="col">Result</th><th scope="col">Assertion results</th></tr></thead>
            <tbody>{browser.tests.map(test => <tr key={test.id}><th scope="row">{test.name}</th><td>{resultLabel(test.state)}</td><td>
              {(test.checks.length > 0 || test.runId || test.earlierAttempt?.runId) ? <details open={['failed', 'blocked'].includes(test.state)}>
                <summary>{test.checks.length ? `${test.checks.length} saved ${test.checks.length === 1 ? 'assertion' : 'assertions'}` : 'No assertion results saved'}</summary>
                {test.evidenceAttempt === 'earlier' && <p>Saved observations and steps are from an earlier Browser attempt.</p>}
                {!!test.checks.length && <ul>{test.checks.map((item, itemIndex) => <li key={itemIndex}>
                  <strong>{item.check}</strong>{item.expected && <span>Expected: {item.expected}</span>}{item.observed && <span>Observed: {item.observed}</span>}{item.verdict && <span>{resultLabel(item.verdict)}</span>}
                </li>)}</ul>}
                {test.explanation && <p><strong>{test.explanationFromEarlier ? 'Possible cause from an earlier Browser attempt (AI explanation).' : 'Possible cause (AI explanation).'}</strong> <InlineText text={test.explanation} /></p>}
                {test.runId && <RunTimeline projectId={projectId} runId={test.runId} checkFailed={test.browserProof === true}
                  checkSummary={test.checks.find(assertion => assertion.verdict === 'failed')?.expected ?? null} />}
                {test.earlierAttempt && <details className="pc-prior-attempt">
                  <summary>Earlier Browser attempt</summary>
                  {!!test.earlierAttempt.checks.length && <ul>{test.earlierAttempt.checks.map((item, itemIndex) => <li key={itemIndex}>
                    <strong>{item.check}</strong>{item.expected && <span>Expected: {item.expected}</span>}{item.observed && <span>Observed: {item.observed}</span>}{item.verdict && <span>{resultLabel(item.verdict)}</span>}
                  </li>)}</ul>}
                  {test.earlierAttempt.runId && <RunTimeline projectId={projectId} runId={test.earlierAttempt.runId}
                    checkFailed={test.earlierAttempt.checks.some(assertion => assertion.verdict === 'failed')}
                    checkSummary={test.earlierAttempt.checks.find(assertion => assertion.verdict === 'failed')?.expected ?? null} />}
                  {test.earlierAttempt.explanation && <p><strong>Possible cause from an earlier Browser attempt (AI explanation).</strong> <InlineText text={test.earlierAttempt.explanation} /></p>}
                </details>}
              </details> : 'No assertion results saved.'}
            </td></tr>)}</tbody>
          </table>
        </div>}
        {!!browser.moreTests && <p className="pc-label">{browser.moreTests} more Browser tests are in the saved run.</p>}
      </section>}
      {!!detailLimitations.length && <ul>{detailLimitations.map((limit, limitIndex) => <li key={limitIndex}>{limit}</li>)}</ul>}
      </div>;
      return record ? <details className="pc-check-details pc-saved-evidence-details"><summary>Saved evidence and measurements</summary>{context}</details> : context;
    }
  };

  return <div className="pc-inline-evidence">
    {explanation.sections.map((section, index) => (section.presentation === 'problem' || !section.presentation) && section.problem
      ? <Fragment key={section.evidenceId ?? index}>{renderSavedProblem(section)}</Fragment>
      : (section.presentation === 'check' || !section.presentation) && section.check ? renderSavedCheck(section, index)
      : <section key={section.evidenceId ?? index} className="pc-evidence-section" aria-label={section.title}>
      <header className="pc-evidence-section-heading"><h3>{section.title}</h3>
        {onOpenProblem && section.evidenceId && /^(finding|check|review|browser):/.test(section.evidenceId) && <button type="button" className="ck-button is-small pc-saved-open-original"
          aria-label={section.evidenceId.startsWith('finding:') ? 'Open original problem' : 'Open original Check'}
          title={section.evidenceId.startsWith('finding:') ? 'Open original problem' : 'Open original Check'}
          onClick={() => onOpenProblem(section.evidenceId!, section.originalBrowserRunId)}><Icon icon={ArrowUpRight} /></button>}
      </header>
      {section.summary && <p><InlineText text={section.summary} /></p>}
      {!!section.facts?.length && <div className="pc-table-scroll"><table aria-label={`Saved facts for ${section.title}`}><tbody>
        {section.facts.map(({ label, value }, index) => <tr key={index}><th scope="row">{label}</th><td>{value}</td></tr>)}
      </tbody></table></div>}
      {section.excerpt && <figure><figcaption>Saved source excerpt</figcaption><pre><code>{section.excerpt}</code></pre></figure>}
      {section.sourceWindow && <figure><figcaption>Frozen source near recorded line {section.sourceWindow.citedLine} · starts at line {section.sourceWindow.firstLine}</figcaption>
        <pre><code>{section.sourceWindow.text}</code></pre></figure>}
      {!!section.points?.length && <ul>{section.points.map((point, index) => <li key={index}><InlineText text={point} /></li>)}</ul>}
      {!!section.checks?.length && <>
        <div className="pc-table-scroll" tabIndex={0} role="region" aria-label={`Saved Browser assertions for ${section.title}`}>
          <table className="pc-assertion-table" aria-label={`Saved Browser assertions for ${section.title}`}>
          <thead><tr>{['Test', 'Assertion', 'Expected', 'Observed', 'Verdict'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{section.checks.map((check, index) => <tr key={index}><th scope="row">{check.test}</th><td>{check.check}</td>
            <td>{check.expected || 'Unavailable'}</td><td>{check.observed || 'Unavailable'}</td><td>{check.verdict}</td></tr>)}</tbody>
        </table></div>
        {[...new Map(section.checks.flatMap(check => check.runId ? [[check.runId, check.test]] : [])).entries()]
          .map(([runId, test]) => <RunTimeline key={runId} projectId={projectId} runId={runId} />)}
      </>}
      {!!section.limitations?.length && <ul>{section.limitations.map((limit, index) => <li key={index}>{limit}</li>)}</ul>}
    </section>)}
    {explanation.hasMore && <p>Select an individual attachment for more detail.</p>}
  </div>;
}
