# Centinel desktop retest plan for Luna 6 Max

Run the six cases below in the Centinel Windows desktop app. Record a verdict and evidence for every required checkpoint. All desktop retests start **Not run**. Automated checks reported previously and the [earlier manual observations](FYP_STAGE_2_MANUAL_REVIEW_PROTOCOL_2026-12-07.md) are baseline evidence.

## 1. Prepare the session

1. Record the checkout commit and whether it has local changes, the desktop build under test, and the configured model provider and model. Verify that the desktop and sidecar under test include the current fixes. If starting from the Centinel checkout, follow `AGENTS.md` for the local Supabase stack and `pnpm dev`, and verify auth health and the native window. Record any provider hold, startup failure, or quota interruption as a blocker for affected checkpoints and continue independent cases.
2. Use a signed-in test account. Locate the saved **Checkout Requirements Compliance** Check and its **Order Lookup Ignores Owner Ownership** finding. Record its Check ID and one distinguishing fact from the saved finding. For QC-04, identify the latest saved Check in its project and record one distinguishing scope detail. Use a separate project conversation for each QC case where available, or refresh and confirm no pending card remains before starting the next case.
3. For document cases, create fresh disposable projects. Copy only [checkout.js](../../examples/artifact-governance/checkout.js) into each test repository. Copy [requirements.md](../../examples/artifact-governance/clean/requirements.md), [design.md](../../examples/artifact-governance/clean/design.md), and [coding-standards.md](../../examples/artifact-governance/clean/coding-standards.md) outside it and attach exactly the documents listed for each run. Exclude the release notes. Save the selected filenames and versions or hashes. Use Code-only Checks.
4. After each document Check, verify the saved frozen scope before scoring findings. Capture assessed clauses and comparison evidence from the saved coverage or governance export where available. If Centinel dropped a supplied document, record an intake failure and mark the dependent semantic check **Not evaluable**. If the scope is correct but coverage is interrupted or unchecked, mark that checkpoint **Inconclusive** and name the evidence gap.

## 2. Project conversation

### QC-04 — Send while a question is open

1. In the prepared project, send `Could you inspect how ordering checkout works?` Leave its scope question unanswered. Capture the open card. If no scope card appears, record the observed behavior and mark the send-while-open checkpoint **Inconclusive**.
2. In the **main composer**, send `Explain what the last saved check covered.` once. Capture the immediate state and the reply.
3. Refresh by reloading or reopening the project conversation. Capture the stored turn and question state.

**Pass** when the original card closes immediately on send, the accepted draft clears, and exactly one new user turn appears. No draft warning or Check picker appears. The reply explains the expected latest saved Check using its actual scope. After refresh, the turn appears once and the original card stays closed. Verify that the explanation launched no new Check.

### QC-LOOP — Resolve a saved Check clarification

1. In the project with **Checkout Requirements Compliance**, send `In the saved Checkout Requirements Compliance check, what does “Order Lookup Ignores Owner Ownership” mean?` without attaching the Check. Capture the question asking which saved Check you mean.
2. Select **Other option** in that question card, paste the actual Check ID recorded during setup, and click the **question card’s Send** once. Capture the answer, reply and pending card state. Compare the reply with the saved finding.
3. Refresh the conversation. Confirm the answer and reply persist on the original exchange and the selection question stays closed.

**Pass** when one card submission resolves the original question, the reply explains the named finding using evidence from the selected Check, and no new Check or repeated selection question appears. If the reply only acknowledges the Check, record that the loop resolved and the finding explanation failed. If Centinel answers directly with the correct evidence before asking a question, record that outcome and mark the card path **Inconclusive**. Missing saved Check or finding evidence blocks this case.

**Conflict resolved** — QC-04 sends a separate turn in the main composer. QC-LOOP answers the existing question through its card. TC-03 starts a separate Code Check and has its own verdict.

## 3. Code Check and Readiness

### TC-03 — Stopped Review evidence

1. Start a Code Check on a disposable fixture with a known source finding and enough remaining work to stop while active. Use a larger known fixture if the small checkout fixture finishes too quickly. Record the Check ID before stopping.
2. While the Check is active, expand a source-backed finding. Capture its title, file, line and visible excerpt together with the running state. Click **Stop** and wait for the cancelled state.
3. Reopen that exact Check from History. Capture the cancelled state and incomplete coverage, then expand the same finding and compare its title, file, line and excerpt with the live capture.

**Pass** when the Check reopens as cancelled with incomplete coverage and all four finding fields match. A missing or changed saved field after a verified live capture fails the comparison. If the Check finishes before Stop or the live excerpt was unavailable, mark the comparison **Inconclusive**. Earlier evidence showed six retained findings with the live excerpt comparison unverified.

### TC-05 — Documentation completeness for a conforming project

1. In `tc05-conforming`, attach all three clean documents. Run a fresh Code Check on unmodified `checkout.js`. Verify the frozen scope includes all four inputs.
2. Record the exact assessment evidence for each category. Requirements cover integer quantities 1–10 and 500 cents per unit. Design covers the quantity guard and error return. Standards cover single-quoted JavaScript strings.

**Pass** when every category has a saved evidence-backed assessment and the supplied clauses produce no missing-category or false-deviation result. A finding count alone is insufficient. The earlier run showed “No requirements in this check” and never established document assessment.

### TC-06 — Missing requirements, design or coding standards

**Omission matrix**

1. Run a fresh Code Check in each required project with the same checkout source and the same versions of the supplied documents as TC-05.

   | Project | Attach | Expected omitted category |
   | --- | --- | --- |
   | `tc06-no-requirements` | Design and standards | Requirements |
   | `tc06-no-design` | Requirements and standards | Design |
   | `tc06-no-standards` | Requirements and design | Coding standards |
   | `tc06-source-only` (optional control) | No documents | All three |

2. Verify each frozen inventory and record the saved Document Issues, Code coverage gaps, and governance evidence where available. For each single omission, verify the relevant missing-category signal and confirm the supplied categories are assessed and never labeled missing. For the optional control, expect all three missing-category signals. Generic Code findings do not establish a category signal.

**Readiness and saved Check for missing standards**

1. In each omission project, start a new Check from the conversation. Under **Working for**, capture **Checking project sources for requirements, design, and coding standards** before **Started the Code Review** or **Started the Browser Check**. There is no separate assessment action to click.
2. In the saved activity and reopened result, verify one coverage gap for the omitted category. For `tc06-no-standards`, expect **Coding standards are missing from the reviewed sources**. Repeat with all three kinds of source present and confirm the activity shows that sources were checked, with no standalone readiness verdict and no missing-source gap.
3. In a separate disposable project, repeat the standards omission with a document Centinel records as unreadable or unavailable during assessment. Confirm it remains in the assessed inventory with that status. Verify that no confirmed missing-standards gap appears. The saved assessment must retain **Incomplete** for standards. A file rejected before assessment does not exercise this control.

**Pass** when all three required omissions are identified without false missing-category signals for supplied documents, and the Readiness, History, and unreadable-input checkpoints pass. Report each outcome independently. Earlier missing-requirements and missing-design runs were flagged, while the missing-standards run did not establish the gap.

### TC-08 — Coding-standard and design deviations

1. Make two disposable copies of the TC-05 inputs. Add this standalone line to both copies of `coding-standards.md`, outside any code block: “JavaScript local variables that are never reassigned must be declared with const.” Keep the original single-quote rule. This is the acceptance wording for the primary run. If a separate wording diagnostic is needed, test “Use `const` for variables that are never reassigned” as a separate run and label it as such; do not substitute it for the primary rule.
2. In the defect copy, remove `|| quantity > 10` from the guard. Replace the success return with `let totalCents = quantity * 500;` and `return { quantity, totalCents };`. Verify that quantity 11 reaches the success return and that `totalCents` has no reassignment. In the corrected copy, restore the upper bound and declare `const totalCents = quantity * 500;`. Verify that 11 returns the quantity error. Keep the documents identical between the two Checks.
3. Run fresh Code Checks on both copies. In the defect run, capture the guard finding with its exact design statement and Code path and line. Capture the separate `let` finding with the declaration and the exact standards rule, including both paths and lines. In the corrected run, confirm coverage of both clauses and that neither deviation appears. A quantity finding linked only to the requirement does not establish design evidence.

**Pass** when both deviations have the required evidence in the defect run and neither appears in the assessed control. Mark **Partial fail** if both rules were assessed but only one required deviation was reported, and identify which. If a relevant clause was unchecked, mark that checkpoint **Inconclusive**. The nested-function reassignment is a reported automated regression control and is outside this desktop pair.

## 4. Return the execution record

Start with the table. Create individual rows for TC-06’s three omissions, Readiness, History, and unreadable control. Include the optional source-only control if run. Record the defect and corrected TC-08 runs separately.

| Feature | Acceptance criteria | Status | Risk flags |
| --- | --- | --- | --- |
| Case ID and run | Expected UI behavior or evidence | Pass / Fail / Partial fail / Blocked / Inconclusive / Not evaluable / Not run | Actual observation, evidence links and any remaining gap |

For each run, include project and Check or conversation request IDs where available, fixture versions, screenshots or saved evidence, and the first step that diverged from the plan. Include before-and-after captures for the refresh and History cases. Keep credentials out of the record. Leave original fixtures and saved test records intact.

## Execution record — 9 December 2026

Desktop run attempted in the signed-in Centinel 0.4.0 window. The visible Model Provider settings showed Codex selected with **GPT-6.1 Terra**. The local build was not matched to a source commit during this run. Execution used the currently open projects and saved Checks, and did not create replacement projects or fixture copies.

| Feature | Acceptance criteria | Status | Risk flags |
| --- | --- | --- | --- |
| QC-04 — Send while a question is open | Card closes when a separate main-composer turn is accepted. Exactly one turn and a saved Check explanation persist after refresh. | **Pass** | In `tc05-conforming`, sent the requested checkout-inspection prompt and received the open repository-scope question card. Sent “Explain what the last saved check covered.” from the main composer. The card closed, the accepted message appeared once, and no Check picker or warning appeared. Reply identified the attached `tc05-conforming` Check as completed with gaps, six findings, an 11-file full-review source list, and unchecked coverage. F5 returned to Project Overview. Reopening the conversation showed the turn and reply once and the question remained closed. Request ID was not exposed in the UI. |
| QC-LOOP — Resolve a saved Check clarification | Answer the saved Check question with the real Check ID and receive a grounded explanation that persists. | **Fail** | Retried the exact question in `tc05-conforming` for Check **9f36607c-5201-4eea-9421-546bb489ec94**. The configured model returned “The answer was missing a source citation” rather than asking which Check or explaining the finding. The expected clarification card did not appear, so the ID-answer loop and refresh persistence could not be exercised. The Check visibly contains “Order Lookup Ignores Owner Ownership” at `server.js:76`. |
| TC-06 — Missing standards: existing project observation | Confirm missing-standards issue in Readiness and saved Check coverage, and preserve Incomplete for unreadable input. | **Inconclusive** | Existing `tc06-no-standards` showed a completed **Coding Standard Evidence** Check dated 9 Dec, 10 source files, and eight findings. Its visible project overview showed two requirements and six possibly-undocumented items. It did not show a missing-standards issue or standards coverage assessment. The project summary also showed **0/0 requirements documents yet**, which indicates the project’s requirement registry is not the same evidence as the supplied selected documents. Readiness and saved governance detail were not verified. No unreadable-input control was run. Eight ordinary findings do not satisfy this case. |
| TC-03 — Stopped Review evidence | Capture a live excerpt, stop the Review, and compare it with History. | **Not run** | No Check was stopped during this execution. |
| TC-05 — Documentation completeness | Assess all three clean documents and the checkout source with evidence. | **Not run** | `tc05-conforming` has a completed saved Check, but this execution did not create a fresh run from the prescribed four inputs. The newly generated QC-04 reply exposed that its attached saved Check has no requirements in its result and unchecked coverage. |
| TC-06 — Missing requirements omission | Flag only missing requirements and assess supplied categories. | **Not run** | No fresh omission Check was run. |
| TC-06 — Missing design omission | Flag only missing design and assess supplied categories. | **Not run** | No fresh omission Check was run. |
| TC-06 — Missing standards omission | Flag only missing standards and assess supplied categories. | **Not run** | No fresh omission Check was run. The existing project observation above is retained as context, not a fresh retest. |
| TC-06 — Readiness and unreadable-input controls | Report confirmed missing standards, then Incomplete for an unreadable selected input. | **Not run** | No Readiness run or unreadable-input fixture was executed. |
| TC-08 — Defect and corrected control | Evidence both deviations in the defect run and neither in the corrected control. | **Blocked** | `tc08-deviating` already had an older saved Review, but it was not a fresh defect/control pair. Attempting **Run a full check** at 22:31 created a **Code and Browser Quality** Check in **Code and browser** mode, which does not match the plan's Code-only scope. It stopped itself after 37 seconds with **Model Provider unavailable; deterministic results retained**. The partial Check had three Code findings, zero Browser-proven findings, and “No requirements in this check.” No expected TC-08 rule comparisons were established. The corrected control was not run. |

The initial desktop access issue was recoverable after reconnecting to the current Centinel window and using fresh screenshot geometry. QC-LOOP failed on model output. A later full-check attempt exposed a provider-availability blocker and the project's button selected Code and Browser mode, so TC-08 remains blocked pending a Code-only setup and working provider. Other cases remain pending fresh setup and execution. The combined run was allowed to stop itself. Its saved partial record was not deleted.

## Execution record — fresh desktop retest addendum — 9 December 2026

This addendum records the fresh runs conducted after the execution record above. It does not replace or rewrite that earlier record. The Centinel desktop displayed Codex with GPT-6.1 Terra selected. No provider/model setting was changed. No screenshots were saved as files; UI observations below were transcribed from the live and saved views. The TC-08 primary run used the exact acceptance sentence now retained in the plan.

| Feature | Acceptance criteria | Status | Risk flags |
| --- | --- | --- | --- |
| QC-04 — Send while a question is open | Main-composer message closes the question and persists once after refresh. | **Pass (carried forward)** | Prior desktop retest passed; not repeated in this addendum. See the 9 December execution record above. |
| QC-LOOP — Resolve a saved Check clarification | Card submission resolves the question with a grounded finding explanation that persists. | **Fail (carried forward)** | Prior retest returned “The answer was missing a source citation”; the expected clarification card did not appear. Not repeated in this addendum. |
| TC-03 — Stopped Review evidence | Stop while active, then compare the live finding excerpt with the same finding reopened from History. | **Inconclusive** | On `tc08-defect-standalone`, Check `be7612d3-60e8-46a6-8b49-5446da738d2a` completed in about 49 seconds before Stop; a finding appeared around 41 seconds, but the live excerpt was not captured. A larger Sample Shop Code Quality run, Check `a07aa367-0964-4b3b-840f-59ac507a1622`, was stopped after 3 min 20 sec and saved as stopped with three code findings plus “The code review was stopped.” The exact live excerpt was not captured, so the History comparison cannot pass. |
| TC-05 — Documentation completeness | Saved coverage assesses requirements, design, standards and source against the specified clauses. | **Inconclusive** | Project `tc05-conforming-standalone` (`473acb90-4fc1-4587-9d9d-b21a2b755440`), Check `f7dde59e-0dc4-4a8c-8375-8f5af02e4071`. One source and all three documents were attached. The result had zero findings and “No requirements in this check”; evidence-backed category coverage was not shown. |
| TC-06 — Missing requirements | Identify missing requirements and assess supplied design/standards. | **Fail** | Fresh project `tc06-no-requirements-standalone`, Check `a154bc57-25ff-4095-a645-6ff8938c93e0`. One source plus `design.md` and `coding-standards.md`; no requirements document. Result: zero problems and “Requirements not met: No requirements in this check”; no missing-requirements issue was surfaced. |
| TC-06 — Missing design | Identify missing design and assess supplied requirements/standards. | **Fail** | Project `tc06-no-design-standalone` (`a3c56fae-2ea3-4ac0-9f09-b5351967aad6`), Check `c5698b1e-356c-49da-9e2d-fb8e63d3e1ce`. The source, requirements and standards were present; the saved result had zero problems and “No requirements in this check,” with no missing-design issue. |
| TC-06 — Missing standards in Code Check | Saved Check reports the standards gap and preserves it after refresh/reopen. | **Partial pass** | Project `tc06-no-standards-standalone` (`f0db439c-8d08-41a9-8385-8d2753cf807c`), Check `010cbd4c-f6dd-4ed1-baaa-866b87adbbe0`. With source, requirements and design but no standards, the saved result showed “Coding standards are missing from the reviewed sources…” and the gap remained visible after refresh. The project overview called the review Completed while the Check detail also showed “Check incomplete”; a dedicated History reopen was not captured. |
| TC-06 — Readiness missing-standards assessment | Readiness confirms missing standards while assessing the supplied requirements/design. | **Blocked** | The current project UI exposed no Readiness action/card, so no Readiness assessment or saved Readiness snapshot could be run from the desktop workflow. The Code Check result above does not substitute for this checkpoint. |
| TC-06 — Unreadable-source control | Selected unreadable source keeps standards coverage Incomplete without a confirmed missing-standards issue. | **Blocked** | No Readiness run or selected unreadable-input result was available to inspect; this control was not exercised. |
| TC-06 — Optional source-only control | Source-only project identifies all three missing categories. | **Not run** | Optional control was omitted. |
| TC-08 — Defect run: quantity/design deviation and `let` rule | Report both deviations with the design statement, source location, declaration and governing standards evidence. | **Partial fail** | Project `tc08-defect-standalone` (`326dce79-bde3-4028-b60d-a8c70d72688f`), Check `5f43b757-e8a2-4798-bca2-6e6fd438210b`. All three documents were attached and the standards file contained the exact acceptance sentence. The result reported `Quantity Limit Not Enforced` at `checkout.js:2` and a `Missing Upper Quantity Limit` Document Issue. It did not report the unreassigned `let totalCents` violation. The saved result did not show the exact design statement or a paired declaration/rule citation, so full evidence acceptance was not met. |
| TC-08 — Corrected control | Both clauses are assessed and neither deviation is reported. | **Inconclusive** | Project `tc08-corrected-standalone`, Check `3e1bd0dd-6216-43f9-a203-6c306c14a7fa`. Result: “No problems found.” The live run showed separate code and standards/design workers, but the saved view did not expose clause-level coverage for both rules; therefore absence of findings alone does not satisfy the control. |

### Retest conclusion

The fresh retest confirms the saved Code Check can surface and retain the missing-coding-standards gap. It does not confirm the separate Readiness behavior, unreadable-source handling, missing-requirements/design signals, or the `let`-versus-`const` evidence behavior. TC-06 overall is **Partial fail** because two omission checks failed, Readiness controls are blocked, and the missing-standards finding persisted with a History/lifecycle caveat. TC-08 is **Partial fail**: the quantity issue appeared, but the required `let` finding and paired rule evidence did not. TC-03 and TC-05 remain **Inconclusive** for the evidence gaps described above.

### TC-06 automatic Readiness retest on 10 December 2026

Both fixtures used the signed-in Windows desktop and a fresh Code Check. Only the omitted document differed from the intended source inventory for each scenario. Readiness finished before Code Review started in both cases.

| Scenario | Native Check | Outcome |
| --- | --- | --- |
| Missing requirements | `5677fbf2-fec9-471d-83e3-fcbc9ca17b72` | **Fail.** Readiness finished at 00:24:18 WITA. The requirements category was Incomplete. Its requirements findings cited the supplied design document, and the saved Check showed “No problems found” without a missing-requirements gap. |
| Missing design | `b10cf556-e8ff-474f-b50a-516156c68322` | **Fail.** Readiness finished at 00:18:58 WITA. The model classified design as present, its evidence did not corroborate that classification, and the effective category was Incomplete. The saved Check showed “No problems found” without a missing-design gap. |
