# How AI agents read PDFs

Product documentation checked 9 December 2026. The same tool can combine text extraction, visual inspection, and retrieval depending on the question.

| Approach | What the agent or model receives | Documented example |
| --- | --- | --- |
| Text extraction | Machine-readable text, useful for search and exact quotations. Layout, arrows, and scanned words may require additional processing. | Gemini exposes extracted text as a separate page layer. [Gemini document understanding](https://aistudio.google.com/docs/document-processing#customize-document-processing) |
| Direct PDF input | The provider prepares extracted text and page images for a vision model. This supports questions about tables, diagrams, and layout, with added input cost for images. | OpenAI Responses includes both channels and offers image detail controls. Claude Messages similarly supplies per-page text and images. [OpenAI file inputs](https://developers.openai.com/api/docs/guides/file-inputs) [Claude PDF support](https://platform.claude.com/docs/en/build-with-claude/pdf-support) |
| Selective page inspection | The agent requests a page or range and can make another tool call as its question becomes more specific. | Claude Code reads short PDFs whole and uses local Poppler rendering for page ranges on longer PDFs. Gemini supports explicit page ranges, text and image layer selection, and image resolution. [Claude Code Read](https://code.claude.com/docs/en/tools-reference#read-tool-behavior) [Gemini document understanding](https://aistudio.google.com/docs/document-processing#customize-document-processing) |
| Search across uploaded files | The tool retrieves relevant passages when the model requests a search. Useful for repeated queries across a document collection. | OpenAI File Search runs keyword and semantic retrieval over files in a hosted vector store. Its documented file citation identifies the source file. [OpenAI File Search](https://developers.openai.com/api/docs/guides/tools-file-search) |

For example, a question about which approval branch a large process diagram leads to can start by searching the text for the named step, then render the matching page at higher detail to follow the arrow. Quote support and visual support are different forms of evidence. Claude's PDF citation schema includes cited text and a page range. [Gemini page processing](https://aistudio.google.com/docs/document-processing#customize-document-processing) [Claude citations](https://platform.claude.com/docs/en/build-with-claude/citations)

## Centinel before targeted page reading

| Workflow | What reaches the model | What the user can verify |
| --- | --- | --- |
| Project Conversation attachment | Centinel downloads the authorized artifact version, verifies its original bytes, and extracts page-labelled embedded text with PDF.js. It passes up to the first 12,000 characters, with a smaller allowance when JSON escaping expands the excerpt. The prompt includes a limitation when the excerpt is truncated. | The answer can cite the artifact. The attachment path supplies no page images, OCR, or question-driven page selection. An image-only scan has no usable excerpt. |
| Static Review text | PDF.js extracts page-labelled text from the exact frozen version. The extraction worker walks every page within its limits. Extracted text can be staged in the Review’s repository index. | Exact text evidence is tied to the frozen source. Flattened PDF text may lose table structure or reading order. |
| Static Review visual coverage | A separate pass renders pages from the start of each selected PDF and sends them to the configured model in groups of up to four, with a shared allowance of 64 pages per Review. | Short model observations are saved by page and source hash. The visual warning clears only when all pages for that frozen version have readable observations. The visual prompt asks for observations and excludes findings or transcription. |

See [Conversation attachment resolution](../../sidecar/src/conversation/evidence.ts#L424), [source text verification](../../sidecar/src/review/sourceText.ts#L48), [PDF text extraction](../../sidecar/src/review/pdfTextWorker.mjs#L9), [PDF index staging](../../sidecar/src/review/localRepositoryIndex.ts#L40), [visual assessment](../../sidecar/src/review/orchestrator.ts#L2559), [visual batching](../../sidecar/src/review/pdfVisual.ts#L8), and the [coverage warning](../../sidecar/src/review/evidenceSufficiency.ts#L143).

For a question about a diagram on page 83, an agent with a range-read tool can request page 83 and inspect its image. The Project Conversation attachment provides only its opening text excerpt. Static Review’s current visual pass starts on page 1 and cannot reach page 83 under its shared page allowance. The functional difference is on-demand access to the relevant page, plus the evidence that the workflow saves.

## Implemented in Centinel

Project Conversation gives the planner physical page counts and up to eight keyword-matched page numbers. For a PDF question, the first read sends up to four selected page images to the selected Model Provider. The planner and visual read receive no extracted PDF text. If the visual read cannot answer, the same provider receives the selected pages' embedded text if available. The existing provider hold and capacity-stop rules still apply. Image-only PDFs can use the visual path and have no embedded text fallback. Centinel checks the frozen version and hash again before rendering.

Static Review sends page images to its selected multimodal Model Provider. There is no separate PDF vision setting. When images are unsupported or unreadable, embedded text remains usable for the text-only analysis. Exact citations, requirement detection, and indexing still use locally verified extracted text as source evidence. The 64-page Review allowance and the exact-version visual coverage requirement still apply. Project Conversation page reads cannot count toward full Review coverage or approved requirement text.

Offline tests use an 83-page PDF and an image-only PDF, real page rendering, and simulated provider replies. They check late-page selection, scoped citations, image cleanup, and rejection of invalid ranges, changed bytes, and provider capacity errors. The queued Review test checks that the vision provider receives the images and that partial coverage retains the warning. Live provider accuracy and an installed desktop run remain unverified.

