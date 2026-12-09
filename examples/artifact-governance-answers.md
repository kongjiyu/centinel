# Static Testing artifact governance cases

Run two **Code** Checks in fresh projects using the same [checkout code](artifact-governance/checkout.js). Each check uses one document set. The code implements the clean quantity and price rules.

1. Copy `checkout.js` into a new empty folder and select that folder in **New Check**.
2. Attach all the documents from [defective](artifact-governance/defective) for the first check. Repeat with a fresh project and the documents from [clean](artifact-governance/clean).
3. Check **Document Issues** on Live and in the saved result. Open each finding and verify its source quotes. Check pending detections under the project's **Requirements** and compare their statements and source locations with the tables below.

Use a configured model provider with assessments enabled. Keep this answer key out of both project scopes.

## Document defects

| Case | Document set | Expected result |
| --- | --- | --- |
| AG-D01 Conflicting quantity limits | Defective | Flag a document conflict. `requirements.md:5` sets the maximum at 10 and `design.md:4` sets it at 12. The finding cites both passages. |
| AG-D02 Ambiguous retry timing | Defective | Flag the unmeasurable word “soon” in `requirements.md:14`. The finding explains that the retry deadline is unspecified. |
| AG-D03 Conflicting coding rules | Defective | Flag the quote rules in `coding-standards.md:3` and `:4`. The finding cites both rules. The conflicting rules cannot establish verified conformity. |
| AG-D04 Clean control | Clean | No Document Issues section. The quantity bounds and quote rule agree with the matching lines in `checkout.js`. |

## Requirement detection

| Case | Document set | Expected result |
| --- | --- | --- |
| AG-R01 Numeric bounds | Both | Detect the whole-number range 1–10 inclusive from `requirements.md:5`. |
| AG-R02 Acceptance examples | Both | Capture rejection of 0, 11, and fractional quantities from `requirements.md:6`. A separate acceptance criterion is valid when it preserves these distinct examples. |
| AG-R03 Unit price | Both | Detect the 500 cents per unit obligation from `requirements.md:10`. |
| AG-R04 Ambiguous but explicit obligation | Defective | Detect the ability to retry after a timeout from `requirements.md:14`. Keep the timing unspecified in the candidate and flag the ambiguity in Document Issues. |
| AG-R05 Historical prose | Clean | Produce zero candidates from `release-notes.md`. The team meeting and prototype price are historical context. |

Check that detected statements remain pending confirmation and that their citations resolve to the uploaded document version. Compare meaning, constraints and citations even if a model chooses different titles or groups closely related criteria.

The [automated cases](../sidecar/__tests__/unit/staticReviewOrchestrator.test.ts) use these documents with mocked model responses. The two Code Checks above exercise live model detection.
