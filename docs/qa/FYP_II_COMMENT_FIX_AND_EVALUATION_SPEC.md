# FYP II comment resolution, regression checks, and questionnaire evaluation

## 1. Resolve Chapter 5 and 6 comments

Terra 6.1 High inventories open threads in the FYP II Google Docs tab and records the anchor, request, edit, and verification for each thread. Apply the requested changes to the report, check the resulting wording, figures, captions, sources, and cross-references, then resolve the corresponding thread. Exclude User Acceptance Testing and its comments. Keep any unresolved thread open if the evidence required to address it is unavailable. Record historical test failures with their observed build or date.

## 2. Fix and verify affected behavior

Sol 6.2 Medium compares archived failure evidence with the current working tree, identifies which problems still reproduce, and makes scoped fixes while preserving existing edits. The initial candidates are ST-03, ST-05, TC-16, TC-04, TC-06, and TC-12. Investigate source-version and counterevidence handling for Static Review findings, retention of supported findings on cancellation, report parity for attachment-specific coverage warnings, and saved Check explanations when evidence is unavailable. Confirm whether the checkpoint in TC-12 is a separate defect or a missing test prerequisite.

Luna 6 Max reruns the six named cases and selects linked cases from the final diff. Include traceability and historical evidence for Review changes, Check integration for cancellation and saved-state changes, and relevant export and conversation cases. Start with targeted regressions, then run frontend and sidecar suites and the frontend build. Run desktop cases on the updated build when the saved fixtures and configured services permit it. Record the build, expected and actual outcome, and evidence for every rerun. A blocked desktop test remains blocked even if its corresponding automated check passes.

| Historical failures | Adjacent cases to evaluate for rerun |
| --- | --- |
| ST-03, corrected-source false positive | ST-01 requirement traceability, ST-02 frozen historical evidence, TC-14 focused Review |
| ST-05 and TC-16, missing findings after Stop | IT-01 Review-to-Check data flow, IT-02 project isolation, TC-13 completed zero-finding state |
| TC-04 and TC-06, report coverage warning omitted | TC-05 export eligibility without a reportable Review, IT-02 selected project identity |
| TC-12, incomplete unavailable-evidence explanation | TC-10 saved Check details, TC-11 saved problem evidence, TC-15 unavailable source |

## 3. Run 15 AI evaluator sessions

Terra 6.1 Medium agents use the original questionnaire and the same core Centinel tasks with Sample Shop. Give each agent a distinct role, industry, experience level, and firm size. Use waves within the agent concurrency limit and separate session records. Each agent captures direct observations from the app, answers the questionnaire independently, and marks questions that require a workflow it could not observe. Use synthetic Sample Shop data across all domains.

The archived Appendix D questionnaire is preserved in `evidence/chapter-5/build_fyp_focused.py`. It asks about independent attachment (Q1), pre-submit scope (Q2), time to usable result (Q3), relevance (Q4), file and line (Q5), impact (Q6), requirement link (Q7), unchecked coverage (Q8), follow-up (Q9), and report export (Q10). Use the original 1–5 agreement scale and allow N/A. Record completion, assistance, elapsed time, and whether the file, line, and impact were identified within 120 seconds. Start each session from the same fixture. Use separate UI sessions where supported and serialize shared-window interaction to avoid crossing inputs or counting another agent's actions.

| ID | Domain | Role | Experience | Firm |
| --- | --- | --- | --- | --- |
| E01 | Medical software | Developer | 1 year | Small |
| E02 | Medical software | Software engineer | 7 years | Large |
| E03 | Medical software | Reviewer | 15 years | Large |
| E04 | Medical software | Tester | 4 years | Small |
| E05 | Insurance | Developer | 3 years | Small |
| E06 | Insurance | Software engineer | 10 years | Large |
| E07 | Insurance | Reviewer | 18 years | Small |
| E08 | Insurance | Tester | 6 years | Large |
| E09 | Factory production | Developer | 2 years | Large |
| E10 | Factory production | Software engineer | 12 years | Small |
| E11 | Factory production | Reviewer | 20 years | Large |
| E12 | Factory production | Tester | 5 years | Small |
| E13 | Software house | Developer | 1 year | Large |
| E14 | Software house | Software engineer | 8 years | Small |
| E15 | Software house | Reviewer and tester | 14 years | Large |

Collect the 15 response records, summarize question-level distributions and recurring observations in chat, and give denominators for incomplete answers. Keep AI evaluator feedback outside the report’s human User Acceptance Testing section and its response totals.

## Execution record

Stage 1 resolved 21 threads across Chapters 5 and 6. The changes cover the Chapter 5 CI results and Chapter 6 figure explanations, separately captioned evidence, numbered and indented objectives, the quality matrix, future-work verification, and the Chapter 6 summary. One deleted-anchor thread asks for a final update and remains open pending rerun results. Three UAT-related threads remain open by request.

Stage 2 initial checks passed 882 frontend tests across 121 files and 250 targeted sidecar tests across six files. The frontend production build and sidecar TypeScript check passed. The frontend full run used two workers to avoid timeouts observed in an interrupted unrestricted baseline. Desktop workflow verdicts depend on the updated-runtime rerun.

The full sidecar rerun passed 1,914 tests across 186 files with 12 skipped tests and no failures. The two-worker rerun followed an unrestricted run that had timeouts and found one stale capitalization assertion in adjacent feature-path tests. The assertion now verifies the diagnostic phrase independent of capitalization.

The 6 December Sample Shop HTTP replay verified all ten expected responses across the two archived fixture hashes. The corrected source accepted quantities 1 and 10 and rejected 0, 11, and 1.5. The original accepted all five. The native rerun of TC-04 and TC-06 exported the selected saved Review and verified both the High quantity finding at `server.js:65` and the `report.pdf` coverage warning in report `16886e3d-430d-4c3d-a283-b78080c6a137`.

TC-12 passed from a saved problem in the native app. The reply disclosed the missing original source excerpt and used the saved requirement and finding details. The first corrected-source ST-03 rerun still reported the helper for missing duplicate validation even though its only known caller checked quantities first. The associated Review journal classified that finding as helper-local support. A follow-up change requires requirement claims to establish the relevant entry path or show a contract for the helper itself. The new regressions passed 189 tests. The updated desktop verdict requires another corrected-source run.

The final source passed the full sidecar suite with 1,915 passed, 12 skipped and zero failed. The run used two workers and finite 30-second Vitest test and hook limits after Windows process and PDF timeouts in earlier attempts. Two Dynamic workspace tests received a longer test-only fixture startup allowance. The app execution limits and timeout assertions were preserved. The native Stop run reached four of six parts without a supported finding before the allotted 35 minutes elapsed. Ordinary Stop produced a stopped zero-finding result. The finding-retention acceptance criteria in ST-05 and TC-16 still require a run that shows a supported finding before Stop.

The final ST-03 Check `d4924be4-1b28-4eec-8eca-a3116fd5766d` finished without repeating the quantity finding. It explicitly reported incomplete coverage, so the corrected-source system case is inconclusive. The historical failed result remains valid for its original build.

The live FYP II tab now records the desktop retest outcomes in the failure analysis and the Chapter 5 and 6 summaries. The final summary thread was resolved after the live document was read back. Only the three User Acceptance Testing threads remain open.

Stage 3 uses the authenticated desktop and the same saved Sample Shop Check for all evaluators. Agents interact one at a time because there is one shared native window. Questions about time to a fresh result, independent attachment, follow-up or export receive N/A when the evaluator does not attempt the corresponding task. Agents record observations separately after releasing the window. No responses are submitted to the human survey.

All 15 Terra 6.1 Medium evaluator records were collected. The aggregate and individual ratings are in `evidence/chapter-5/FYP-II-AI-questionnaire-results-2026-12-06.md`. The strongest scores were saved-finding relevance and file and line visibility. Three evaluators rated pre-submit scope and two rated follow-up, with none scoring those items 4 or 5. Fresh result timing was unmeasured.
