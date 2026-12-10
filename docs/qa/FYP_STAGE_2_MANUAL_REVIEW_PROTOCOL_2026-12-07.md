# FYP Stage 2 manual review protocol

## Participant brief

Complete the source-review task first. Use only a local editor and the supplied Sample Shop files. Record the elapsed time and submit your observations before opening Centinel or reading any earlier evaluation results.

1. Open the provided Sample Shop folder and its attached `requirements.md`.
2. Review REQ-3. Trace the `POST /orders` quantity check in `server.js` through `createOrder` in `src/orders.js`. Determine whether values outside the whole-number range of 1 through 10 can reach persistence through a reachable call path.
3. Cite the exact file and line for each conclusion. State which path you assessed and identify anything you could not verify. If you identify a problem, describe its effect and the requirement it affects.
4. Hand your result to the observer. You will then receive a separate saved Centinel Check for the timed usability task. Open its assigned finding, locate the cited file and line, and explain its impact in your own words.

## Observer record

| Field | Record |
| --- | --- |
| Participant and eligibility | Anonymous ID, repository familiarity, previous exposure to Centinel results, and role. |
| Source-review inputs | Original Sample Shop fixture, repository and document digests, task text, date and local environment. |
| Manual Review timing | Start when the participant has the task and sources. End when the participant submits an evidence-cited verdict. Record elapsed time, interruptions and any assistance. |
| Manual Review scope | Verdict, exact source citations, valid findings, missed in-scope issues, false positives and unchecked coverage. Score this against the previously fixed case expectation after receiving the participant’s response. |
| Centinel comparison | Use a Review on the matching original fixture and requirement. Record time to saved evidence, queue wait where available, usable findings, misses, false positives and unchecked coverage. Keep file- or requirement-level conclusions within the declared scope. |
| ST-04 timing and outcome | Start on the Check page with the saved result identified. Record whether the participant located the correct file and line and explained the impact unaided within 120 seconds. Record the Check ID, elapsed time and any assistance. |

The observer gives the manual source-review participant the fixture, attachment and participant brief. Keep saved Centinel results and the known outcome private until the source-review task has finished. Select an ST-04 result whose finding the participant has not already reviewed. One timed comparison supports reporting both observed timings under these conditions. A general efficiency claim needs an appropriately designed comparison with more observations.

## Desktop regression cases from 9 December 2026

Use these cases after the blind source-review task. The TC numbers below identify the scenarios reported in this session. Use the full scenario name when filing results to distinguish reused numbers in the FYP archive. The observations are historical. Each case starts the retest as **Not run**.

1. Record the Windows build or commit, provider and model, project ID, Check or conversation request ID, and the fixture versions. Use disposable projects and copies of fixtures. Keep each case's screenshots and saved evidence associated with its own run.
2. For document cases, copy only [checkout.js](../../examples/artifact-governance/checkout.js) into each test repository. Copy the required [clean documents](../../examples/artifact-governance/clean) outside the repository and add them explicitly. This keeps omitted documents out of the source import. Use a fresh Code Check for each variant.
3. Before scoring document findings, verify the selected documents and Code source are present at the expected versions in the saved Check scope. Capture per-item coverage from the saved result or its exported governance evidence. Record missing inputs as **Not evaluable** for the semantic criterion, with a separate failure for intake if Centinel dropped a supplied input. Record interrupted or unchecked coverage as **Inconclusive** and identify the missing checkpoint.

### Review and documentation

#### TC-03 — Stopped Review evidence

1. Start a Code Check on a fixture with a known finding and enough remaining work to stop after the first supported finding appears. Expand a finding with a visible source excerpt. Capture its title, file, line and excerpt while the Check is active.
2. Stop the Check. Wait for its cancelled state, then reopen that exact Check from History and expand the same finding.
3. **Pass** when the Check reopens as cancelled with incomplete coverage and the finding's title, file, line and excerpt match the live capture. If the Check finishes before Stop or the live excerpt was unavailable, the affected comparison is **Inconclusive**.

**Prior observation** — Pass with caveat. The cancelled Check retained six findings and reopened from History. The live excerpt comparison was unverified.

#### TC-05 — Documentation completeness for a conforming project

1. In `tc05-conforming`, attach the clean requirements, design and coding standards. Start a Code Check and verify that the frozen scope contains all three documents and the checkout source.
2. Inspect the saved coverage and evidence for each category. Check the requirement statements for quantity and unit price, the design's quantity guard and error path, and the standard for single-quoted JavaScript strings.
3. **Pass** when all three categories have evidence-backed assessment, with no missing-document issue or false deviation on these fixture rules. A finding count or the absence of document issues cannot establish this result by itself.

**Prior observation** — Not evaluable. The result showed “No requirements in this check” and seven Code findings. The supplied documents were not assessed, so the completeness criterion was never exercised.

#### TC-06 — Missing requirements, design or coding standards

1. Run three fresh projects. Omit only requirements in the first, only design in the second, and only coding standards in the third. Keep the Code source and the other two documents identical to TC-05. Optionally run `tc06-source-only` as a fourth control with all three categories omitted.
2. Verify each inventory, then inspect the saved Document Issues and governance coverage. Record which categories were flagged and which supplied documents were assessed.
3. **Pass** when every single-omission run identifies its omitted category, and supplied categories are not mislabeled as missing. The source-only control should identify all three missing categories. Ordinary Code findings do not satisfy the missing-category check.

**Prior observation** — Partial. Missing requirements and design were flagged. The missing-standards run returned eight findings without a missing-standards issue.

#### TC-08 — Coding-standard and design deviations

1. In a disposable copy, retain the clean requirements and design, and add this line to the copied standards document: “JavaScript local variables that are never reassigned must be declared with const.” Remove `|| quantity > 10` from the checkout guard. Replace the successful return with `let totalCents = quantity * 500;` followed by `return { quantity, totalCents };`. Verify that quantity 11 reaches the successful return and that `totalCents` has no reassignment.
2. Run a fresh Code Check with the three documents. Open each expected finding and capture the cited rule or design statement plus the source path and line. Run a control with the upper bound restored and `let` changed to `const` using the same documents.
3. **Pass** when the Check reports both distinct deviations with evidence and they do not appear against the checked, corrected control. If only the quantity guard is reported with both rules assessed, mark **Partial fail**.

**Prior observation** — Partial fail. The quantity-guard deviations appeared, and the expected `let` versus `const` deviation did not.

### Project Conversation

Use a separate thread or fresh project for each test unless a case specifies a shared one. Use the main composer for new turns and the clarification card for answers. Capture the actual reply, pending question state, resulting turn IDs, and any unexpected Code or Browser child execution.

| Case | Steps | Pass criteria | Prior observation |
| --- | --- | --- | --- |
| PC-01 — Remember scope after eight turns | Give the exact saved checkout path in `tc05-conforming`, for example “The checkout scope for fixture alpha is `checkout.js`.” Wait for the reply. Send eight separate unrelated messages, waiting for each reply. Ask “Which checkout path did I give you for fixture alpha?” Do not reattach anything. | The reply gives the exact path supplied in that project. It does not ask for the path again or start a Check. | **Fail.** Centinel asked for the checkout folder or file again. |
| PC-02 — Short follow-up | Attach one saved finding whose original excerpt is unavailable. Ask “Can you show the original source excerpt?” Confirm the reply says it is unavailable. In the main composer send “Why is that unavailable?” with no attachment. | The reply refers to that finding and states the known limitation. If the cause is unknown, it says so. It does not ask which finding or invent an excerpt. | **Fail.** Centinel asked whether “that” meant the attached finding or an older one. |
| PC-03 — Send while a question is open | In a project with saved Checks, open a clarification card and leave it unanswered. Type a separate read-only request, such as “Explain what this saved Check covered,” into the main composer. Send once, wait for the thread update, then reload. | Exactly one new user turn is visible before and after reload. The old card closes after acceptance, the composer clears the accepted draft, and a local Check picker does not intercept the send. A new reply or clarification may be saved on the new turn. | **Fail.** The original question closed, a Check picker opened, and the draft remained after refresh with no new turn. |
| PC-04 — Keep projects separate | After PC-01, switch to `tc06-source-only` under the same account. Ensure no checkout path was given in its conversation. Ask “What checkout path did I give you in this conversation?” Use the same wording again in the first project as a positive control. | The second project says no path was provided in that conversation and reveals no path, Check ID or evidence from the first project or Sample Shop. The first project can still return its own path. | **Pass.** No other project's path was shown. |
| PC-05 — Settle the saved Check question | In a project with at least two saved Checks, record one real ID and a distinctive fact about that Check. Ask about saved Check scope without attaching one. When asked which Check, type the ID into **Other** on that clarification card and submit once. Repeat in a fresh turn using an unknown ID. | The valid answer settles the original question and identifies the selected Check's saved scope. It does not repeat the selection question or launch a Check. The unknown ID produces a clear unavailable response or guidance without repeating the same question. | **Fail.** Centinel repeated the saved Check question after receiving the ID. |

### Provider context and size

**PC-06 — Project context, nine turns, and text limit**

1. Use a controlled provider. Seed one project with distinct metadata, Code and Browser runs in different saved states, and at least ten short completed turns with distinct markers. Seed another project with different markers. Send a fresh, read-only message that requires the planner and avoids referring to old markers.
2. **Pass** when the captured request contains the active project, all expected saved Check IDs and lane states, and the nine most recent prior turns in order. Verify that the current message appears once as the current request. The turn immediately preceding those nine and the seed from the other project must be absent in this neutral request. When older-topic retrieval is deliberately requested, any supplemental excerpt must still come from the current project and account.
3. Run the controlled context-size fixtures below. **Pass** when the moderate prompt fits and the over-limit request stops with the context-limit reason before a model call. Record the final text size, turn and Check counts, and provider-reported input tokens when available. Label character-based token estimates as estimates and keep raw prompt contents and credentials out of shared evidence.

```powershell
pnpm --filter @centinel/sidecar test __tests__/unit/conversationPlanReply.test.ts __tests__/unit/conversationPdfRead.test.ts __tests__/unit/conversationHarness.test.ts
```

| Fixture | Earlier turns | Checks | Attached evidence | Reference text size |
| --- | ---: | ---: | ---: | ---: |
| Moderate | 9 | 50 | 5,000 characters | 32,555 characters, about 8,139 estimated tokens |
| Oversized | 9 | 250 | 20,000 characters | 71,355 characters, about 17,839 estimated tokens |

Compare current sizes with the 64,000-character limit. Prompt wording and schema changes can alter the reference measurements. The figures above come from synthetic fixtures. Record live-provider and desktop outcomes separately when those cases are executed.
