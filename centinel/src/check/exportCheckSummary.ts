import { approvalTarget, type CheckResultApproval } from './resultApproval';
import { save } from '@tauri-apps/api/dialog';
import { writeTextFile } from '@tauri-apps/api/fs';
import { api } from '../api/client';
import type { AutoTestEntry, RunTimeline } from '../autotest/types';
import { stepSentence } from '../screens/check/RunTimeline';
import { checkName } from './checkName';
import { plainReason } from './plainReason';
import { setupSuggestions } from './setupSuggestions';
import type { CheckProblem } from './result';
import type { CheckRecord } from './types';
import type { CheckData } from './useCheckData';

/**
 * The exported check report (6 Dec 2026, user request: "so that it really lists the problems").
 * Written for the developer of the tested app: every problem with where it is, what was expected,
 * what happened and the saved steps to reproduce it, then what needs a look, what was not checked
 * and what passed. Built only from saved records; nothing is inferred.
 */

/** One line of prose: whitespace collapsed, only the characters Markdown would misread escaped. */
function text(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replace(/[\\`*[\]<>|]/g, '\\$&');
}

function code(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  const fence = '`'.repeat(Math.max(1, ...(flat.match(/`+/g) ?? []).map(run => run.length + 1)));
  return fence.length > 1 ? `${fence} ${flat} ${fence}` : `\`${flat}\``;
}

function block(value: string): string[] {
  const fence = '`'.repeat(Math.max(3, ...(value.match(/`+/g) ?? []).map(run => run.length + 1)));
  return [fence, value.replace(/\s+$/, ''), fence];
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

const STATE_LABEL: Record<string, string> = {
  passed: 'Passed', failed: 'Failed', uncertain: 'Unclear', blocked: 'Could not run',
  not_tested: 'Not run', cancelled: 'Stopped', queued: 'Waiting', running: 'Running',
};

function stepLine(step: RunTimeline['steps'][number], number: number): string {
  const failed = step.result !== 'success';
  const page = step.page ? ` on ${code(step.page)}` : '';
  const error = step.error ? `: ${text(plainReason(step.error) ?? step.error)}` : '';
  return `${number}. ${text(stepSentence(step, failed))}${page}${failed ? ` — ${step.result === 'blocked' ? 'not done' : 'failed'}${error}` : ''}`;
}

function stepsSection(test: AutoTestEntry | undefined, timeline: RunTimeline | undefined): string[] {
  const lines: string[] = [];
  if (timeline?.steps.length) {
    lines.push('', '**Steps Centinel took** (from the saved run):', '');
    const opened = test?.startPath ? [`1. Opened ${code(test.startPath)}`] : [];
    const shown = timeline.steps.filter(step => step.action !== 'finish_success');
    lines.push(...opened, ...shown.map((step, index) => stepLine(step, index + 1 + opened.length)));
    if (timeline.truncated) lines.push('', '_Later steps are not shown._');
  } else if (test && !test.kind) {
    lines.push('', `**How to reproduce:** open ${code(test.startPath)} and ${text(test.goal.replace(/^./, c => c.toLowerCase()))}`);
  }
  return lines;
}

function problemSection(problem: CheckProblem, index: number, data: CheckData, timelines: Map<string, RunTimeline>): string[] {
  const test = problem.testId ? data.autoTest?.tests.find(entry => entry.id === problem.testId) : undefined;
  const where = problem.kind === 'browser'
    ? [test?.startPath && !test.kind ? `page ${code(test.startPath)}` : null, problem.location ? `code ${code(problem.location)}` : null].filter(Boolean).join(', ')
    : problem.location ? code(problem.location) : null;
  const lines = [
    '', `### ${index}. ${text(problem.title)}`, '',
    `- **Found by:** ${problem.kind === 'browser' ? 'a browser test that ran on the app' : 'the code review'}`,
    ...(problem.risk ? [`- **Risk:** ${problem.risk[0].toUpperCase()}${problem.risk.slice(1)}`] : []),
    ...(where ? [`- **Where:** ${where}`] : []),
    ...(problem.requirementRef ? [`- **Requirement:** ${text(problem.requirementRef)}`] : []),
    ...(test?.firstAttempt?.state === 'failed' ? ['- **Confirmed:** it failed on two separate fresh copies of the app.'] : []),
    ...(problem.needsCitationCheck ? ['- **Note:** the cited source lines still need checking by a person.'] : []),
  ];
  if (problem.browserChecks?.length) {
    lines.push('', '| Expected | What happened |', '| --- | --- |',
      ...problem.browserChecks.map(check => `| ${text(check.expected)} | ${text(check.observed)} |`));
  }
  if (problem.codeSummary) lines.push('', `**What the code review saw:** ${text(problem.codeSummary)}`);
  if (problem.codeEvidence) lines.push('', '**Evidence:**', '', ...block(problem.codeEvidence));
  if (problem.recommendation) lines.push('', `**Suggested fix:** ${text(problem.recommendation)}`);
  if (problem.kind === 'browser') lines.push(...stepsSection(test, problem.runId ? timelines.get(problem.runId) : undefined));
  if (problem.aiExplanation) lines.push('', `**AI explanation** (written by AI, may be wrong): ${text(problem.aiExplanation)}`);
  return lines;
}

function testChecks(test: AutoTestEntry): string {
  if (test.kind === 'smoke' && test.smoke) return `opened ${test.smoke.pages.map(page => code(page.path)).join(', ')} and looked for server and script errors`;
  if (test.kind === 'access' && test.access) return `opened ${test.access.pages.map(page => code(page.path)).join(', ')} without signing in and looked for a sign-in page, a sign-in message or a form`;
  if (test.kind === 'exploratory' && test.exploration) return `pressed ${plural(test.exploration.actions, 'safe control')} across ${plural(test.exploration.screens, 'screen')}`;
  if (test.kind === 'usability' && test.usability) return `checked labels, keyboard reach and focus on ${plural(test.usability.sampled, 'control')}`;
  if (test.kind === 'unit') return test.unit?.reason ? text(test.unit.reason) : 'ran the project’s unit tests';
  const checks = test.checks.map(check => text(check.description)).filter(Boolean);
  return `from ${code(test.startPath)}: ${checks.length ? checks.join('; ') : text(test.goal)}`;
}

export function checkSummaryMarkdown(check: CheckRecord, data: CheckData, timelines = new Map<string, RunTimeline>(), approval?: CheckResultApproval): string {
  const { result, autoTest } = data;
  const problems = [...result.proven, ...result.foundInCode];
  const tests = autoTest?.tests ?? [];
  const browserTests = tests.filter(test => test.kind !== 'unit');
  const finished = check.finishedAt ?? check.updatedAt;
  const requirements = data.requirementsState === 'unavailable' ? 'Unavailable' : result.requirements
    ? `${result.requirements.notMet} of ${result.requirements.total} not met, ${result.requirements.notChecked} not checked`
    : 'No requirements provided';
  const codeLine = result.codeState === 'done' ? `${plural(result.foundInCode.length, 'problem')} found`
    : result.codeState === 'not_requested' ? 'Not part of this check' : 'Did not finish (see Not checked)';
  const browserLine = result.browserState === 'done' || browserTests.length
    ? `${result.passedBrowserTests} of ${plural(result.browserTestCount, 'test')} passed, ${result.proven.length} failed${result.browserTestCount - result.passedBrowserTests - result.proven.length > 0 ? `, ${result.browserTestCount - result.passedBrowserTests - result.proven.length} unclear or could not run` : ''}`
    : result.browserState === 'not_requested' ? 'Not part of this check' : 'Did not run (see Not checked)';

  const lines = [
    `# Test report: ${text(check.projectName)}`, '',
    `- **Check:** ${text(checkName(check))}`,
    `- **Date:** ${finished.slice(0, 10)}`,
    ...(check.focus.trim() ? [`- **Focus:** ${text(check.focus)}`] : []),
    `- **Made with:** Centinel`,
    '', '## Summary', '', `**${text(result.verdict)}**${result.verdictDetail ? ` ${text(result.verdictDetail)}` : ''}`, '',
    `- **Problems:** ${problems.length}${problems.length ? ` (${result.proven.length} proven in the browser, ${result.foundInCode.length} found in code)` : ''}`,
    `- **Browser tests:** ${browserLine}`,
    `- **Code review:** ${codeLine}`,
    ...(result.unitTests ? [`- **Unit tests:** ${text(result.unitTests.line)}`] : []),
    `- **Requirements:** ${requirements}`,
  ];

  if (approval?.approval) {
    lines.push('', '## Check result approval', '',
      '- **Decision:** ' + (approval.approval.decision ?? 'Approval required'),
      '- **Result revision:** ' + code(approval.revision ?? ''),
      ...(approval.approval.actor ? ['- **Reviewer ID:** ' + code(approval.approval.actor)] : []),
      ...(approval.approval.at ? ['- **Decided at:** ' + text(approval.approval.at)] : []),
      ...(approval.approval.reason ? ['- **Reason:** ' + text(approval.approval.reason)] : []));
  }
  if (data.evidenceAssessment?.governance) {
    lines.push('', '## Document-related concerns', '',
      ...data.evidenceAssessment.governance.categories.flatMap(category => [
        '- **' + (category.kind === 'design' ? 'Design documentation' : 'Coding standards') + ':** ' + category.presence,
        ...category.items.map(item => '  - ' + item.verdict + ' · ' + code(item.document.path + ':' + item.document.line) +
          (item.code ? ' · ' + code(item.code.path + ':' + item.code.line) : '')),
      ]));
  }
  lines.push('', '## Problems');
  if (problems.length) problems.forEach((problem, index) => lines.push(...problemSection(problem, index + 1, data, timelines)));
  else lines.push('', result.finished && !result.notChecked.length && !result.stuckTests.length
    ? 'No problem was found in what was tested.'
    : 'No confirmed problem. Parts of the app were not checked or gave no clear result; they are listed below.');

  if (result.unitTests?.failures.length) {
    lines.push('', '## Unit test failures', '', ...result.unitTests.failures.map(failure =>
      `- ${code(failure.file)} — ${text(failure.name)}: ${text(failure.message)}`));
    if (result.unitTests.failureTotal > result.unitTests.failures.length) lines.push(`- ${result.unitTests.failureTotal - result.unitTests.failures.length} more not shown.`);
  }

  if (result.stuckTests.length) {
    lines.push('', '## Needs a look', '', 'These browser tests gave no clear result. They are not counted as problems, but are worth trying by hand.');
    for (const stuck of result.stuckTests) {
      const test = tests.find(entry => `test:${entry.id}` === stuck.key);
      lines.push('', `### ${text(stuck.name)}`, '', `- **Result:** ${text(stuck.why)}`,
        ...(stuck.reason ? [`- **Why:** ${text(stuck.reason)}`] : []),
        ...(test && !test.kind ? [`- **What it checked:** ${testChecks(test)}`] : []),
        ...stepsSection(test, timelines.get(stuck.runId)));
    }
  }

  if (result.notChecked.length) lines.push('', '## Not checked', '', ...result.notChecked.map(item => `- ${text(item)}`));

  const suggestions = setupSuggestions(autoTest);
  if (suggestions.length) {
    lines.push('', '## How to let more of the app be tested', '',
      'Some parts could not be tested on a local copy of the app. These changes to the project would let them be tested. Each one comes from something Centinel found in the repository or during the check.');
    suggestions.forEach((suggestion, index) => lines.push('', `${index + 1}. ${suggestion.found}`,
      `   - **Fix:** ${suggestion.fix}`, `   - **So that:** ${suggestion.gain}.`));
  }

  if (tests.length) {
    lines.push('', '## What was tested', '', '| Test | Result | What it did |', '| --- | --- | --- |',
      ...tests.map(test => `| ${text(test.name)} | ${STATE_LABEL[test.state] ?? test.state} | ${testChecks(test)} |`));
  }

  if (data.evidenceAssessment?.pdfVisualCoverage?.length) {
    lines.push('', '## PDF visual review');
    for (const file of data.evidenceAssessment.pdfVisualCoverage) {
      lines.push('', `### ${text(file.fileName)} · ${file.pages.length} of ${file.totalPages} pages reviewed`, '',
        ...file.pages.map(page => `- Page ${page.page} · ${text(page.summary)}`));
    }
  }
  if (result.notes.length) lines.push('', '## How this was tested', '', ...result.notes.map(note => `- ${text(note)}`));
  return lines.join('\n') + '\n';
}

/** Saved step timelines for the browser runs the report lists; a timeline that cannot be read is left out. */
async function readTimelines(check: CheckRecord, data: CheckData): Promise<Map<string, RunTimeline>> {
  const timelines = new Map<string, RunTimeline>();
  if (!check.projectId || typeof api.dynamicRunSteps !== 'function') return timelines;
  const runIds = [...new Set([...data.result.proven.map(problem => problem.runId), ...data.result.stuckTests.map(test => test.runId)]
    .filter((id): id is string => !!id))].slice(0, 25);
  await Promise.all(runIds.map(async runId => {
    try { timelines.set(runId, await api.dynamicRunSteps(check.projectId!, runId)); } catch { /* left out */ }
  }));
  return timelines;
}

export async function exportCheckSummary(check: CheckRecord, data: CheckData): Promise<boolean> {
  const approval = check.projectId && (check.reviewId || check.autoTestId) && typeof api.checkResultApproval === 'function'
    ? await api.checkResultApproval(check.projectId, check.id, approvalTarget(check)) : undefined;
  const report = checkSummaryMarkdown(check, data, await readTimelines(check, data), approval);
  const filename = `centinel-check-${check.id.replace(/[^a-z0-9-]/gi, '').slice(0, 80) || 'result'}.md`;
  if (typeof window.__TAURI_IPC__ === 'function') {
    const destination = await save({ title: 'Save check report', defaultPath: filename, filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (!destination) return false;
    await writeTextFile(destination, report);
  } else {
    const url = URL.createObjectURL(new Blob([report], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return true;
}
