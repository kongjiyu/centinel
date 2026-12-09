# Human Approval Gateway and Artifact Governance implementation

> The Human Approval Gateway was retired on 9 December 2026. Its specification and original run evidence below are historical. The current local end-to-end script verifies Artifact Governance and the absence of result confirmation on New Check, Project, and saved checks.

**Status:** Specified 8 December 2026

**Requirements:** [Human Approval Gateway and Artifact Governance requirements](./APPROVAL_AND_ARTIFACT_GOVERNANCE_REQUIREMENTS.md)

## Verification after retirement

On 9 December 2026, the local end-to-end run verified that New Check, Project, and saved Code, Browser, and combined results display no result confirmation. The renderer re-opened saved checks with the legacy opt-in flag and made no approval requests. The retired endpoint returned HTTP 404 on GET and POST. Project displayed coding-standard conformance and a design deviation backed by the selected source, and the exported report included Document-related concerns. The run used a local model fixture and the real sidecar, Supabase, and Browser smoke check.

## 1. Human Approval Gateway

### Lifecycle and persistence

| Step | Implementation | Requirements |
|---|---|---|
| Request | Add a typed approval option to New Check and the project conversation entry point. Persist it server-side when creating a Check that requires approval. An authorized, explicit action on an eligible saved Check can create the same request. Default to off for older records. A request tied to a multi-part Check is incomplete until the required child identities and preparation outcome are known. | HAG-01, HAG-02 |
| Freeze target | Resolve the project and child IDs from authorized server records. Persist the requested mode, Review ID if present, Browser Auto test and saved result identities if present, outcome of each requested part, and a server-owned immutable result revision. Bind the reviewable evidence and venue to that revision. A device-local Check ID may be a display reference. It cannot establish ownership or evidence identity. | HAG-02, HAG-05, HAG-07 |
| Activate | Materialize approval once, on saved result finalization or reconciliation for eligible existing results. Wait for each requested part to settle, including explicit startup failure, cancellation or skip. Require at least one reportable result. A saved, completed result with zero findings qualifies. Record why a combined Check has reduced coverage. Approval is unavailable if no requested part produced a reportable result. | HAG-02, HAG-05 |
| Decide | Use a dedicated result-approval command scoped to project, approval ID and result revision. Derive the reviewer from bearer authentication and authorize the owner server-side at submission. Require an explicit decision from the dedicated UI action and validate reject reason. In one transaction, verify the result and pending revision, record the decision and audit provenance, and advance the sign-off state. | HAG-03, HAG-04, HAG-06, HAG-07 |
| Reopen or rerun | Read the durable sign-off state from the authorized endpoint on Check, conversation and report readback. Preserve earlier records. A material change to saved evidence, including a Browser retry that changes evidence, creates a new result revision. An older decision remains attached to its original revision. | HAG-06, HAG-07 |

Use an additive Supabase approval record supporting all modes. Design it as a project-owned record with a unique approval per result revision and an optional append-only decision/audit row written in the same transaction. Bind the Check's result revision to verified child identity and evidence revisions; if a Browser session is mutable, snapshot the saved execution IDs and immutable verdict/evidence references at approval activation. Do not include timestamps or UI display preferences in the result identity unless they are part of the signed evidence. Store requested mode, actual part outcomes, policy setting, creator, reviewer, state, reason, revision and server times. Project members may read according to existing result access; only the owner may decide in the first release. Authorization at submission uses current membership and role, not the role at request creation.

The sidecar owns reconciliation, target verification, and writes. Add project-scoped create/read/decide contracts using the repository's authenticated routes. Treat duplicate creation as a readback of the existing approval. An exact decision replay returns the persisted response, while stale revisions and conflicting choices return a conflict and the UI refreshes. A disconnected client or failed write keeps the decision pending. Tests must verify that a member of another project cannot appoint a target or read a receipt, and a project viewer cannot decide.

Reuse the visual components of the Question Container and its reopen/recovery conventions. Use a typed approval card with the saved result link and two neutral choices. Require an explicit selection followed by submit. Do not put approval cards into the ordinary first-choice countdown queue. The conversational planner and ordinary question-answer endpoint have no authority to make or infer a sign-off. Reject automatic answer submissions server-side and keep the dedicated decision operation out of model tools and Auto or Bypass workflows. Treat this as authenticated explicit UI intent, not biometric proof of a person's identity.

The legacy Static Review decision service is a reference for transactions and feedback. Its existing command changes Review lifecycle state and can prepare a child Review. This feature needs a Check-wide record that preserves the Code and Browser execution states. On rejection, preserve evidence and offer a separately initiated follow-up using existing retry or conversation entry points. Attach the previous decision and relevant scope when the user starts that follow-up. Keep historical exports immutable. An export generated after a decision includes that decision for the referenced result revision.

**Entry points:** [Check startup](../../centinel/src/check/runner.ts), [device-local Check history](../../centinel/src/check/store.ts), [Check result](../../centinel/src/screens/check/CheckScreen.tsx), [conversation question queue](../../centinel/src/check/conversationQuestionQueue.ts), [conversation service](../../sidecar/src/conversation/service.ts), [legacy decision transaction](../../supabase/migrations/202609220002_phase3_decisions.sql), [Browser and Check summary export](../../centinel/src/check/exportCheckSummary.ts), and [Static report projection](../../sidecar/src/report/supabaseSnapshot.ts).

## 2. Artifact Governance

| Stage | Implementation | Requirements |
|---|---|---|
| Identify scope | Run under the Code orchestrator on the frozen artifact inventory and exact selected versions, including attachments admitted into that Check. Reuse existing source-read, PDF, readiness and evidence-sufficiency helpers where their contracts fit. Include mixed-purpose documents and document excerpts in repositories. Correct the routing of obvious design names such as design-spec.md and support an explicit classification override. Use content evidence for presence regardless of upload labels. | AG-01, AG-02, AG-07, AG-08 |
| Classify and assess quality | Build category evidence from exact passages and track input coverage, missing inputs and reasons. Reuse Readiness criteria for coding rule applicability/checkability and design responsibilities, interfaces, data, flows and failure decisions. Run against the Review's frozen scope. Reuse a prior category assessment only if scope, artifact versions, readability and policy match exactly. Require enough evidence to support category-level claims. | AG-01, AG-02, AG-03 |
| Compare against code | Evaluate registered standards and cited rules or design clauses attributable to selected documents. Use stable per-version item IDs and preserve source ranges, applicability and checked code scope. Prefer an existing deterministic rule when it actually implements the supplied rule. For semantic comparisons, use the existing bounded Review pipeline. Validate the exact rule or clause reference and exact code evidence before assigning Conforms or Deviates. | AG-04 |
| Persist and present | Add a versioned governance section to existing Review evidence persistence and the authenticated result/report projection. Store compact findings for supported gaps and deviations. Preserve per-item conformance and unchecked coverage in the saved governance section. Project through the same Check and export rendering paths for Code and combined results. Old saved Reviews without the section render governance as not assessed. | AG-05, AG-06, AG-07, AG-08 |

Each persisted category includes its presence verdict, classification evidence, scope and coverage limits. Design quality results identify the criterion, verdict and evidence explaining the gap or supporting the conclusion. A comparison row includes category, stable item ID, frozen document identity and hash, exact section or line range and excerpt, applicable scope, frozen code locations, result, and reason. Unknown comparisons can reference inspected evidence when available. They must not produce verified findings. Existing persisted risk and finding statuses remain authoritative.

Reuse current plan and evidence bounds. Classify an explicitly identified document as provided only with supporting content. Additional unreadable inputs do not erase that established presence, but they can limit coverage. Declare a document missing only when the evidence inspection is complete for the stated scope. Otherwise return Could not verify, even if execution succeeds. Missing documents produce a concern scoped to the selected inventory. They do not create a code-deviation finding. Conflicting rules or vague clauses can produce a document-quality concern and keep the corresponding code comparison unchecked.

Track unresolved and omitted work across batches. Merge matching versioned items deterministically. Conflicting validated results for an item remain unchecked until explicit comparison resolves them. Persist progress through the existing Review checkpoints or finalization path where appropriate. Keep content within the same source and model budget, disclose any omissions, and retain existing provider pause and cancellation semantics. Validate source citations before projecting them or saving them as governed findings. Do not use latest project documents to repair historical citations.

**Entry points:** [document type detection](../../centinel/src/check/runner.ts), [Readiness engine](../../sidecar/src/readiness/engine.ts), [evidence sufficiency](../../sidecar/src/review/evidenceSufficiency.ts), [standard rule ingestion](../../sidecar/src/review/grounding.ts), [Review orchestration](../../sidecar/src/review/orchestrator.ts), [assessment validation](../../sidecar/src/review/assessmentValidation.ts), and [Static report projection](../../sidecar/src/report/supabaseSnapshot.ts).

## 3. Delivery and verification

1. **Result approval foundation.** Implement server-owned result identity and guarded persistence. Verify the API contracts with project access, stale target, concurrent choice, replay, no-result, and combined partial-result cases.
2. **Result approval UI and export.** Connect the user opt-in and dedicated question, then verify reload, inactivity past the ordinary countdown, and report readback. Cover Code, Browser and combined Checks with Auto, Ask first and Bypass. Verify no question when approval is disabled.
3. **Artifact Governance.** Add frozen classification and clause/rule comparison to Code Review, then project the persisted result into the Check and report. Cover missing, vague, conflicting, misleading filename, unreadable, unavailable, unsupported and stale sources, plus scoped conformity and deviation. Include at least one mixed-purpose document and one no-findings result.
4. **Acceptance.** Execute A1–A8 from the requirements with authenticated local persistence, real Browser assertions, and a controlled static fixture. Use deterministic model-response fixtures for regression and an approved provider run for semantic acceptance. Verify exports for all report paths affected by the change. For UI changes, verify 1440×900, 1200×900 and a narrow viewport, build the frontend and run the relevant frontend and sidecar suites. Record the build, source revisions, Check IDs and actual outcomes.

Update the affected sections and decision log in [DESIGN.md](../../DESIGN.md) when implementing the user-facing behavior. This specification only describes proposed behavior. It does not require enabling approval for existing projects, applying a migration before approval is shipped, or changing external deployment or release gates.

### Specification mock test

Run the [standalone mock test](./approval-and-artifact-governance.mock.test.mjs) from the repository root:

    node --test docs/project/approval-and-artifact-governance.mock.test.mjs

Windows result on 8 December 2026: **8 passed, 0 failed**.

| Feature | Passed cases | What was exercised |
|---|---:|---|
| Human Approval Gateway | 5 | Code, Browser and Both in Auto stayed pending after countdown and conversation inputs. Explicit owner choice worked. Both waited for the requested parts to settle and retained Browser startup failure after rejection. Stale revisions and viewers were refused. Opt-out produced no question. |
| Artifact Governance | 3 | Misleading filenames did not provide evidence. Unreadable documents stayed uncertain. A mixed source supplied both categories, and vague design, fabricated excerpts and stale code versions could not yield verified conformance. |

The approval store is in memory and the governance verdicts are supplied by a mock assessor. These tests exercise decision and evidence handling. Native UI, live authorization, durable storage, model assessment, and report readback remain covered by the planned acceptance cases A1–A8.

## Centinel application verification — 8 December 2026

Run `node scripts/approval-governance-e2e.cjs` from the repository root with this worktree's Centinel development renderer, sidecar, and **local** Supabase running. The script creates a disposable test account and project in the local stack and configures a loopback model fixture for that account. It does not use a hosted provider. The Code Review and Browser smoke test run through their real sidecar routes. The script seeds device-local Check links to the actual saved child records so the renderer can open the exact results.

| Application scenario | Outcome |
|---|---|
| Project Page and frozen document evidence | Passed. Code Review saved a standards conformity and design deviation with exact document and code excerpts. The Project Page opened the supporting evidence. |
| Explicit Code decision in Auto | Passed. No radio was preselected. Rejection required a reason. The rejection persisted in Supabase and reappeared after reloading the Project Page. |
| Browser and combined approval in Auto | Passed. A Browser Check without approval did not show a pending decision until requested. Browser and combined results required a choice and retained the acceptance after reload. |
| Export | Passed. The real report response included the governance section and the saved rejection and reason. |
| Layout | Passed overflow and approval readback checks at 1440×900, 1200×900, and 390×844. |

Run identifiers: project `d56c61e5-3897-4797-92e7-1dbf740ef2c7`, Review `1e03147a-18ad-4d78-92c7-58c14b3f07c5`, Browser session `0491a83a-5b4c-4bfc-b2f4-5369246a2303`. Screen captures and the video are in the ignored `evidence/approval-governance-e2e/` directory. Browser smoke passed, while explorer and usability were blocked and unit execution was not tested. The renderer was driven in Chromium on Windows. The native Tauri window launched separately. Live-provider judgment and physical native-window interaction remain unverified.

Implementation scope: `New Check` keeps the pre-run approval choice in its existing device-local Check index. The backend creates the durable pending request when an eligible opted-in result is opened. For a conversational Check, use the explicit request from the saved result. Cross-device discovery of a pre-run pending intent and automatic follow-up planning are not part of the verified path.

## Review workers and document findings — 9 December 2026

With `CENTINEL_CODE_REVIEW_WORKERS=3`, each available worker takes the next queued batch as its previous batch settles. The same pool runs standards/design governance alongside code work and assigns independent conflict checks after the main batches finish. The Review records worker activity from real batch start and finish events.

Review the Sample Shop in Code-only mode with its coding standards and design spec selected. Watch for a worker to take a second batch while other workers still have active rows. The conflicting JavaScript quote rules in the local Sample Shop standards are a manual test case. A verified defect appears in **Document Issues** during Live and in the saved result. A clean or still-unchecked document adds no row. Saved governance evidence remains available in exports.

For a controlled check, run `pnpm --filter @centinel/sidecar test staticReviewOrchestrator assessmentBatches codeReviewRequirementDetection batchCache` and `pnpm --filter centinel test CheckScreen check/live`. The local browser script above also checks that a conflicting design rule appears in **Document Issues** and that exports retain governance evidence.
