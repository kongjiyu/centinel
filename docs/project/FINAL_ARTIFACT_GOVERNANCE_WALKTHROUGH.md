# Final Artifact Governance in Centinel

Start with a **Code** or **Code and browser** Check that includes application code and the standards or design documents you want checked. Artifact Governance runs automatically inside its Code Review. It records which types of documents it found and where the selected code conforms to or deviates from specific written rules. The results belong to the source versions frozen for that Review. [Check startup](../../centinel/src/check/runner.ts) · [Artifact Governance requirements](./APPROVAL_AND_ARTIFACT_GOVERNANCE_REQUIREMENTS.md#artifact-governance)

## 1. When it runs

| Situation | What happens |
| --- | --- |
| **Code** | The Review saves an initial governance assessment during source freezing. If the Review reaches model analysis and meets the admission checks below, Centinel queues a batch called **Standards and design**. |
| **Code and browser** | The Code portion follows the same Review path. Governance can finish while Browser tests are still running. |
| **Browser only** | The Check has no Code Review to produce governance evidence. The Check Markdown summary labels Code review as outside the Check and omits the governance section. |
| **Open or export a saved result** | Centinel reads the stored assessment by Review ID. A later upload or sync affects the scope of future Reviews. |

Starting the Code Review triggers the work. The optional **Accept result** or **Reject result** decision applies to the saved Check and has its own lifecycle. [Check startup](../../centinel/src/check/runner.ts) · [Review orchestration](../../sidecar/src/review/orchestrator.ts#L1018) · [Check export](../../centinel/src/check/exportCheckSummary.ts#L111) · [Approval lifecycle](./APPROVAL_AND_ARTIFACT_GOVERNANCE_IMPLEMENTATION_SPEC.md#1-human-approval-gateway)

The semantic batch requires an evidence assessment and at least one nonblank document inside the bounded input. Document eligibility comes from the requirement, design or coding-standard type, or from a supported document extension on a non-code artifact. The serialized input, instructions and schema must fit the Review’s context limit. A model hold, a prior recorded attempt for the same Review and stage, failed Review preflight or failed provider resolution can prevent the request. Successful eligibility puts the batch in the same queue as the other Code analysis. [Document eligibility](../../sidecar/src/review/assessmentBatches.ts#L177) · [Batch admission and preflight](../../sidecar/src/review/orchestrator.ts#L1092)

## 2. How the evidence flows

```mermaid
flowchart TD
    A["Start a Check with Code"] --> B["Freeze selected artifact versions and verify source reads"]
    B --> C["Save initial governance assessment"]
    C --> D{"Eligible for model analysis?"}
    D -->|Yes| E["Run Standards and design in the Code Review worker queue"]
    E --> F["Validate document and code excerpts"]
    F --> G["Save validated governance on the running Review"]
    D -->|No| H["Read initial assessment if available"]
    G --> I["Evidence API and report exports"]
    H --> I
    B --> J["Run ordinary Code Review evidence checks"]
    J --> K["Show validated document findings in Document Issues"]
```

1. **Freeze and verify.** The Review resolves the selected artifact versions and relies on its shared source reader, which verifies the expected source content and extracts supported document text. The governance input puts documents before source code and uses up to 36 sources, 8,000 characters per source and 24,000 characters total. Omitted, unavailable or truncated sources set `scopeComplete` to false. That flag describes input completeness within the bounds. [Frozen source reads](../../sidecar/src/review/orchestrator.ts#L802) · [Governance input](../../sidecar/src/review/artifactGovernance.ts#L29)
2. **Ask the configured provider.** The job asks for two categories, **Coding Standards** and **Design Documentation**. One document can supply both. A standard needs a substantive rule, and design needs an implementation decision such as a responsibility, interface, data flow or failure behavior. An artifact type or filename helps route the input. Presence requires a supporting passage. The job uses the primary provider and at most one recorded attempt per Review. With `CENTINEL_CODE_REVIEW_WORKERS=3`, the shared pool can run it alongside other Code Review batches. [Prompt and schema](../../sidecar/src/review/artifactGovernance.ts#L13) · [Worker job](../../sidecar/src/review/orchestrator.ts#L1320) · [Worker configuration](./APPROVAL_AND_ARTIFACT_GOVERNANCE_IMPLEMENTATION_SPEC.md#review-workers-and-document-findings--9-december-2026)
3. **Validate the citations.** Centinel accepts up to 16 candidate items per category. It looks up each artifact ID in the supplied snapshot, checks the role of each artifact, verifies a nonblank excerpt of at most 400 characters at the cited one-based line and attaches the saved path and version identity. An invalid document citation drops the item. A valid document citation with no valid code citation, or with category quality other than `clear`, yields `unchecked`. The model proposes the semantic verdict, and the validator checks the references against the frozen evidence. [Citation and verdict validation](../../sidecar/src/review/artifactGovernance.ts#L49)
4. **Save the result.** The sidecar first writes `assessment.governance` on the existing Supabase `review_evidence_assessments` row. Once the worker results settle, it merges a validated response into that row while the Review is running, provided cancellation has not signaled. A regular provider error leaves the governance job unverified, while capacity and cancellation use the Review’s existing stop path. A recorded attempt prevents the same Review from rescheduling this stage on recovery, so an interruption before the merge can leave the initial assessment in place. [Initial save](../../sidecar/src/review/orchestrator.ts#L1018) · [Worker outcomes](../../sidecar/src/review/orchestrator.ts#L1320) · [Assessment merge](../../sidecar/src/review/orchestrator.ts#L2109) · [Supabase persistence](../../sidecar/src/review/supabaseRepository.ts#L990)

## 3. How to read a result

| Level | Saved states | How to interpret them |
| --- | --- | --- |
| Category presence | `provided`, `missing`, `unknown` | **Provided** requires a valid cited item. **Missing from selected sources** requires complete input and either an absence verdict or an all-source-code input. **Could not verify** covers cases such as incomplete input or an unclassified document. |
| Category quality | `clear`, `unclear`, `unchecked` | This describes the category’s supplied evidence. The model can mark design unclear when relevant responsibilities, interfaces, flows or failure behavior are ambiguous. |
| Individual comparison | `conforms`, `deviates`, `unchecked` | A positive or negative verdict ties one cited document passage to cited code within the frozen scope. Read it at the cited location. The current schema uses these three states. |

The initial assessment uses the same validator without a model reply. This can save `missing` for a complete source-code-only packet, or `unknown` when the supplied documents have yet to be classified. If the Review preflight reaches the initial save and later blocks model analysis, that record can still be available. A complete packet or a clean findings list gives no guarantee that every documented rule was assessed. [Governance state validation](../../sidecar/src/review/artifactGovernance.ts#L49) · [Preflight and initial save](../../sidecar/src/review/orchestrator.ts#L1018)

The implementation specification describes stable item IDs, per-item applicability and reason, and deterministic rule comparison where available. The current governance job uses the model and stores document and code references with one verdict per item. An uncertain or inapplicable comparison can be left unchecked or omitted by the model. Registered standards and deterministic rule hits can also inform the ordinary Code Review pipeline. [Implementation specification](./APPROVAL_AND_ARTIFACT_GOVERNANCE_IMPLEMENTATION_SPEC.md#2-artifact-governance) · [Saved governance type](../../sidecar/src/review/artifactGovernance.ts#L3) · [Code Review prompt](../../sidecar/src/review/orchestrator.ts#L2779)

## 4. Where to see the results

| Surface | What it shows |
| --- | --- |
| **Live**, **Result** and **Project Overview** | **Document Issues** appears when there are validated document-category findings, such as conflicting written rules. These findings come through the ordinary Code Review document sweeps and their evidence checks. Governance rows remain saved coverage. [Design rules](../../DESIGN.md#L109) · [Document sweep](../../sidecar/src/review/orchestrator.ts#L1406) · [Check result](../../centinel/src/screens/check/CheckScreen.tsx#L518) · [Project Overview](../../centinel/src/screens/project/ProjectOverview.tsx#L122) |
| **Check Markdown export** | **Document-related concerns** lists category presence, comparison verdicts and document and code path and line references when available. [Check Markdown](../../centinel/src/check/exportCheckSummary.ts#L138) |
| **Static Markdown and PDF reports** | **Document-related concerns** includes the incomplete-input note when applicable, category presence, design quality when provided and saved comparison excerpts with credential redaction. [Report projection](../../sidecar/src/report/snapshot.ts#L336) · [Markdown renderer](../../sidecar/src/report/markdown.ts#L308) · [PDF renderer](../../sidecar/src/report/pdf.ts#L654) |
| **Authenticated evidence API** | `GET /projects/:projectId/static-sessions/:reviewId/evidence-sufficiency` serves the Review’s evidence assessment, including the structured `governance` object when saved. It checks project membership and that the Review belongs to the project. Historical Reviews with no saved governance object omit these export sections. [Evidence route](../../sidecar/src/review/phase2Routes.ts#L89) · [Evidence response](../../sidecar/src/review/phase2Routes.ts#L173) |

## 5. Walk through the recorded order-quantity example

The controlled end-to-end fixture selected a coding standard, a design spec and `orders.ts`. Follow the same function through the saved results. [Fixture and assertions](../../scripts/approval-governance-e2e.cjs) · [Recorded application verification](./APPROVAL_AND_ARTIFACT_GOVERNANCE_IMPLEMENTATION_SPEC.md#centinel-application-verification--8-december-2026)

1. **Conforms** in governance evidence. The standard requires exported TypeScript functions to declare a return type. `orderQuantity` declares `number`.
2. **Deviates** in governance evidence. One design clause requires rejecting quantities outside 1–10. `orderQuantity` returns the input directly. The saved comparison refers to that specific clause and code location.
3. **Document Issues** in Project Overview. A second design clause requires accepting every positive quantity. The ordinary document sweep records the conflict for quantities above 10 and cites both clauses.

## 6. Verification

| Check run for this walkthrough | Result |
| --- | --- |
| `pnpm --filter @centinel/sidecar test staticReviewOrchestrator` | 59 passed, including shared worker scheduling and controlled governance fixtures. |
| `pnpm --filter centinel test CheckScreen check/live` | 25 passed, including document-issue rendering and live event projection. |
| `node --test docs/project/approval-and-artifact-governance.mock.test.mjs` | 8 passed, including three governance specification cases. |

The recorded 9 December merge verification exercised the real Review, local Supabase persistence and export paths using controlled model responses. That end-to-end run was prior evidence for this walkthrough. Live-provider governance judgment remains unverified for this fixture. [Merge verification](./CODE_REVIEW_REQUIREMENT_DETECTION_LIVE_2026-12-09.md#merge-verification-9-december-2026)
