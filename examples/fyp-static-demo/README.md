# Centinel Static presentation projects

Import the two folders as separate **local repository** projects. Each includes the same original Sample Shop source and three Markdown documents. Keep this rehearsal guide outside both import folders.

| Project name | Local folder | What to demonstrate |
| --- | --- | --- |
| Sample Shop - Complete Docs | [sample-shop-complete-docs](sample-shop-complete-docs) | Requirements, design and coding standards are present. Follow REQ-3 through the code to a real implementation discrepancy, then show the saved severity, coverage and export. |
| Sample Shop - Defective Docs | [sample-shop-defective-docs](sample-shop-defective-docs) | All three documents are present. Show why conflicting, vague and missing statements can leave parts of the review unresolved. |

## 1. Set up both projects

1. In Centinel, choose **Add project → Local → Choose folders** and select only the folder for that project. Repeat for the second project.
2. Check that **Sources** lists `server.js`, `src/orders.js` and the three files in `docs/`. Use the project's **Requirements** section to verify that the saved rule used by the Check is the whole-number range 1–10. If it appears only as a candidate, review and confirm that rule before a run that depends on a formal requirement link.
3. Start a **New Check** in **Code** mode for each project. Use the same Model Provider and checkout prompt. Save both results before the presentation.

> Review REQ-3 for POST /api/orders. Trace how the server handles item quantity before order persistence. Cite the exact requirement and source lines. Identify conflicting or missing document evidence and any code coverage you could not verify.

## 2. Show the expected evidence

| Project | Evidence to compare with the saved result |
| --- | --- |
| Complete Docs | `docs/requirements.md:19` and `docs/design.md` agree on a whole-number quantity of 1–10. `server.js:65` converts the quantity and appends it without the required guard. Line 67 calls `createOrder`, and `src/orders.js:37` stores the order. Open the finding and its reviewed source, then export the saved Check. |
| Defective Docs | REQ-3 says 1–10 while the design says 1–12. The standards require both single and double quotes. REQ-6 says “retry soon” without a timing threshold. The requirement for order confirmation and clearing the cart is omitted from the requirements document even though the design still describes it. |

Show the actual coverage and findings from each run. For a conflict, look for citations to both clauses. For the omitted confirmation requirement, show the design evidence and disclose the missing requirement link. Use the existing original Sample Shop export as a fallback for the checkout finding if the new model-backed result is incomplete.

## 3. Show Browser testing in the same projects

1. In **Complete Docs**, use the combined Code and Browser Check. The Browser focus adds Ceramic Mug once and expects the visible cart line to show a quantity of one. Open the Browser test and show the assertion result and its timeline.
2. In **Defective Docs**, use the Browser Check with no shopper signed in. It adds Ceramic Mug and clicks Checkout. The expected message is “Sign in to place an order.” This establishes the visible checkout precondition. The server-side quantity rule is demonstrated with the separate Code Check.
3. On the Browser Result, show the tests Centinel saved. Point out which tests were planned from the project and which are fixed checks, such as Smoke, Exploratory and Usability. If the Unit tests section reports no suite, describe that fixture limitation. Use a saved timeline or screenshot before claiming that a test, retry or individual step ran.
