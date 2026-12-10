# FYP demonstration execution · 10 December 2026

The signed-in workspace was reset with Centinel's owner-checked project deletion API. The readback found 14 projects removed, zero old projects remaining, 50 previous device-local Check entries cleared and zero pending project-storage cleanup jobs. Original source folders and exported files were kept.

Both project imports listed 11 artifacts, including requirements, design and coding standards. The eight non-document files in each fixture matched the original Sample Shop byte for byte before import. The [rehearsal guide](../../examples/fyp-static-demo/README.md) records the designed contrast and presentation steps.

## Browser evidence

| Project and Check | Saved outcome | Demonstration evidence |
| --- | --- | --- |
| Complete Docs, `ef95c456-1e6c-491c-af55-923f33d22744` | Browser session completed. 9 passed, 1 failed, 1 not tested. | **Add Ceramic Mug to cart** passed the exact cart-line expectation `Ceramic Mug × 1`. The saved run has two steps with screenshots and a final screenshot. |
| Defective Docs, `9fa45e43-436e-4fd2-b68f-785193836c06` | Browser session completed. 6 passed, 1 failed, 1 not tested. | **Signed-out checkout requires sign-in** passed the exact message expectation “Sign in to place an order.” The saved run has three steps with screenshots and a final screenshot. |

Smoke, exploratory and usability tests ran in both projects. The fixture has no project unit suite. These Browser journeys use visible controls and do not establish the server's out-of-range quantity behavior.

## Readiness evidence

| Project | Saved assessment |
| --- | --- |
| Complete Docs | Repository, requirements, design and coding standards were marked **Completed**. The assessment reported no Readiness findings. |
| Defective Docs | Repository was **Completed**. Requirements, design and coding standards were **Incomplete**. “Resolve quantity limit” cited both `docs/requirements.md` and `docs/design.md`. “Resolve quote-style conflict” cited both rules in `docs/coding-standards.md`. The assessment also asked for clarification of checkout retry. |

## Static evidence and export

| Project and Check | Saved outcome |
| --- | --- |
| Complete Docs combined Check, `ef95c456-1e6c-491c-af55-923f33d22744` | The Static Review completed with three findings. “Missing Quantity Validation” and “Missing Server-Side Quantity Validation” both cited versioned evidence at `server.js:62` and were rated High severity, Medium priority. This first run preceded confirmation of the extracted REQ-3 candidate. |
| Defective Docs Code Check, `8c3f5595-f0a9-4e94-b03e-1e6fed11ed33` | The Static Review completed with ten findings. The server-side quantity finding cited `server.js:65` and was rated High. Other results included conflicting quantity limits and conflicting string quote rules, with saved excerpts. |

The private report service generated PDF exports for both completed Static Reviews. Both downloads returned a PDF signature and a nonempty body. Visual layout was not inspected.
