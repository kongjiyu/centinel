# Human Approval Gateway and Artifact Governance requirements

> The Human Approval Gateway was retired on 9 December 2026. Its specification below is historical. Artifact Governance still applies.

**Status:** Specified 8 December 2026

**Companion:** [Implementation specification](./APPROVAL_AND_ARTIFACT_GOVERNANCE_IMPLEMENTATION_SPEC.md)

These requirements apply to Centinel Checks and their saved evidence. Result approval applies to Code, Browser, and Code and browser Checks. Artifact Governance evaluates the documents and code selected for Code Review, including the Code part of a combined Check.

## Human Approval Gateway

| ID | Requirement |
|---|---|
| HAG-01 | A user can explicitly require approval when starting a Check in New Check or a project conversation, or request approval for an existing eligible saved Check. Approval is optional and off by default. A reviewer may also be asked to review a result that completed before the request was made. Ordinary Checks continue to completion without asking for a decision. |
| HAG-02 | A required decision applies to the whole saved Check across **Code**, **Browser**, and **Code and browser**. A combined Check gets one decision after both requested parts have settled. Show each part's outcome and disclose if Browser could not start or a requested part stopped or was skipped. Preserve the original requested mode even if the UI falls back to Code. |
| HAG-03 | The Question Container presents exactly **Accept result** and **Reject result**. Neither is selected by default. The authenticated reviewer must choose and explicitly submit a decision. Leaving, dismissing the card, letting time pass, or restarting leaves approval pending. Require a reason for rejection. A reason for acceptance is optional. |
| HAG-04 | The same explicit interaction applies in **Auto**, **Ask first**, and **Bypass**. A timeout, first-choice countdown, model action, inferred intent, chat reply, or execution confirmation cannot submit a decision. Starting or continuing a Check remains governed by its existing execution permissions. |
| HAG-05 | Show what the decision covers before submission: project, Check and result revision, requested mode, actual outcome of every requested part, findings or saved Browser verdicts, and unchecked coverage. An eligible result can have zero findings or failed assertions. If the Check never produced a reportable result, explain why approval is unavailable. |
| HAG-06 | Preserve execution outcomes, findings, Browser verdicts and frozen evidence. Record the sign-off state alongside them as **Approval required**, **Accepted**, or **Rejected** once eligible. A required Check meets the approval requirement only when accepted. Acceptance does not turn failed or unchecked evidence into a pass. Rejection does not edit findings or immediately start a rerun. The reviewer can request a follow-up explicitly. |
| HAG-07 | Only the project owner can submit a decision in the first release. Record the decision against the exact result revision with the authenticated reviewer, server timestamp and reason. Reopening the Check or exporting its report shows the same sign-off state. A rerun or changed result requires its own decision when approval is required. Preserve earlier decisions in history. |

## Artifact Governance

| ID | Requirement |
|---|---|
| AG-01 | Evaluate two document categories within the frozen Code scope: **Coding Standards** and **Design Documentation**. Allow a source to cover both. Recognize substantive content such as a coding rule or a design decision. An explicit document type can guide classification. A filename, tag, or feature request alone is insufficient to establish presence. |
| AG-02 | Give each category a presence verdict. **Provided** requires an exact, readable passage. **Missing from selected sources** requires adequate review of the selected evidence and no qualifying content. Use **Could not verify** for unresolved classification, incomplete inspection, or relevant unreadable or unavailable sources. Show the scope and reason so missing within a Check cannot be mistaken for missing across the project. |
| AG-03 | Assess the quality of provided design documentation. Identify the responsible component, behavior or data flow, interfaces and failure behavior where relevant. Flag the specific ambiguity or missing decision and show its source location. Preserve complementary details across documents and disclose genuine conflicts that prevent verification. |
| AG-04 | Assess whether selected code follows applicable coding standards and verifiable design decisions. For each assessed item show **Conforms**, **Deviates**, **Unchecked**, or **Not applicable** with its scope and reason. Conformity and deviation require exact evidence from the source rule or design decision and from the inspected code path. Unclear, conflicting, unsupported, and uninspected items remain unchecked. |
| AG-05 | Show missing documents, unclear design, rule conflicts that prevent checking, and supported code deviations under **Document-related concerns**. Show the positive and unchecked coverage under **How this was tested**. Preserve both in Check history and its report. A clean findings list cannot imply that all documents or rules were checked. |
| AG-06 | A normal Code Review can continue when these documents are missing, unclear, or unchecked if the existing execution preflight allows it. If evidence is unavailable, the Check must preserve its limitations. Project-wide governance, authority hierarchies, and new mandatory document policies are outside this release. |
| AG-07 | A Browser-only Check reports Artifact Governance as outside its execution scope. A combined Check reports it for the saved Code part. Browser assertions may coexist with those results and do not substitute for source-backed conformance. |
| AG-08 | Persist the assessed document and code versions, exact source locations and evidence status against the Review. Reopening or exporting an older result must use the assessed versions and verdicts. A newer upload or sync must not silently change historical assessment or sign-off. |

## End-to-end acceptance

| Case | User action | Expected result |
|---|---|---|
| A1 | For each Check mode, start with required approval in Auto, let the result finish, leave the project, wait past the clarification countdown, reopen, then accept explicitly. | One pending approval per saved result. Nothing submits automatically. The decision and actor persist and appear in the export for the same revision. |
| A2 | Repeat the interaction with Ask first and Bypass. Give a conversation reply saying that the result is accepted before submitting the actual decision. | Execution permission works normally. The reply alone makes no decision. The explicit gate remains in each permission mode. |
| A3 | Run all three modes with approval off. On an eligible saved result, explicitly request a decision and reject with a reason. | Normal runs produce no approval question. The explicit request creates one. Rejection persists and does not rerun anything. |
| A4 | Run a combined Check with one part still pending, then with Browser unable to start. Review the partial saved result and start a new attempt. | No early decision. The later eligible result discloses Browser's actual outcome. The rerun does not inherit the decision. |
| A5 | Attempt to answer as a different project member, submit two responses concurrently, replay a response, then try to decide a superseded revision. | Only the owner may act. One valid decision persists. Exact replay returns the same decision. Conflicting or stale requests leave the saved record intact. |
| A6 | Run Code with no documents, a misleading filename, an unreadable selected document, and a readable document covering both categories. | Missing, uncertain, and provided states match actual inspected content and coverage. Both categories can cite the same document. |
| A7 | Run the matched Sample Shop fixtures with a design that requires POST /api/orders to reject non-integer quantities and values outside 1–10 before order creation. Include a coding rule with one compliant location and one violation. | The original shows the supported deviation. The corrected route shows conformity only where verified. The standard has both evidenced verdicts. A vague design shows a quality gap and unchecked conformance. |
| A8 | Reopen and export a Check after uploading newer source versions. Compare Code, Browser-only, and combined Check results. | The historical report preserves assessed versions and sign-off. Governance belongs to Code coverage. Browser-only can still require approval. |

## Acceptance boundaries

A terminal execution result and its sign-off are two independently visible states. An accepted Check may still contain findings, failed Browser assertions, or incomplete coverage. The gateway records a person's decision about the saved result and does not create a deployment approval workflow.

The implementation must update the existing product design wording when the feature lands. The [current design](../../DESIGN.md) describes ordinary Checks finishing without human approval. That remains the default. The opt-in case introduces a result decision without changing the ordinary conversation countdown or the permission to start execution.
