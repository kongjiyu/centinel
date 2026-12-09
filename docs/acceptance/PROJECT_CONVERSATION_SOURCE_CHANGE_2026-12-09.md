# Project conversation source-change acceptance

Implemented and verified offline. The same project conversation offers **Run another check** after verified saved files differ from the last successful Code Check. A follow-up captures the current versions in a fresh manifest while the earlier Check remains readable.

## Before and after fixture

The [orchestrator regression](../../sidecar/__tests__/unit/staticReviewOrchestrator.test.ts#L1268) uses one project, one code artifact, and the same requirement throughout. The requirement accepts only whole quantities from 1 through 10. The first source converts and returns any quantity. The second adds the bounds and integer checks. Each Review has its own request identity.

The first Review saved one implementation-gap finding against the original frozen source. The fixed Review received the corrected source, completed with full model coverage, and saved zero findings. The original finding remained in the original Review. A separate after-fix response repeats the claim with only the requirement as evidence. It saved zero findings with partial coverage, which leaves resolution unproven.

## Acceptance results

| Feature | Acceptance criterion | Status | Risk flags |
| --- | --- | --- | --- |
| GitHub revision | Owner Code Checks check the tracked ref, wait for the sync run and use current file versions. An unchanged head skips tree and blob requests and index notification. | Passed with scripted GitHub HTTP, route tests and runner tests. | A shared project's non-owner uses the saved source inventory. Commit changes with identical imported bytes reuse the existing snapshots. |
| Local source | Timestamp or other metadata changes trigger background comparison. Explicit Checks verify file bytes. Changed files receive saved versions, and a timestamp-only touch skips copying and indexing. | Passed with temporary folders and simulated Storage. | A tracked removal is omitted from current scope while old versions remain stored. |
| Conversation recommendation | Show the change and recommend another Check. Keep the reminder through partial coverage and clear it after a successful Check of current source. | Passed component tests and an isolated browser run of the active project route. | The comparison uses saved Code Check manifests and the source inventory available after sync. |
| Fresh result and history | Flag the original issue, read the corrected frozen version, omit the fixed problem and retain the old result. | Passed the same-project scripted fixture and finding reconciliation tests. | Live model detection remains unverified. |
| Unchanged checks | Skip source copy and native index work for a verified warm identity. | Passed local and GitHub gates and warm-index tests. | A missing or incompatible index still needs preparation when Code uses it. Browser-only uses the live folder and computes a planning digest without the static import or index pipeline. |

## Live acceptance sequence

1. Use an isolated source project with the cart-quantity fixture and attach the requirement. Run Code from its conversation and save the finding ID, commit or local fingerprint, and frozen source version. For Browser acceptance, save a check that asserts an out-of-range quantity is rejected.
2. Apply only the integer and range validation fix. For GitHub, publish the fix to the tracked ref and wait for sync. For a local source, change the tracked file and let the app reconcile it. Verify the conversation recommends another Check and the original version can still be opened.
3. Run the same scope and saved Browser assertion where applicable. Verify the new frozen source, the absence of the original issue from the new result with adequate coverage, and the preserved earlier finding. Run again with identical source and a verified warm index. Confirm zero new source-version writes, native index builds and document embedding requests. An explicit Code Check can still use its model and query retrieval.

The final targeted runs passed 291 sidecar tests and 138 frontend tests. The frontend production build, sidecar TypeScript check and Git whitespace check passed. The isolated browser fixture exercised 1440×900, 1200×900 and 390×844 with keyboard activation, no horizontal overflow and no page errors. Live GitHub, hosted Storage writes, live provider verdicts and the signed-in native conversation were outside the executed tests.
