import type { Evidence } from './service.js';
import type { VerifiedSourceText } from '../review/sourceText.js';

type PdfAttachment = {
  artifactId: string;
  versionId: string;
  contentHash: string;
  pageCount: number;
  matchingPages: number[];
  textForPages(pages: number[]): Array<{ page: number; text: string }>;
};

const attachments = new WeakMap<Evidence, PdfAttachment>();
// The read receipt is scoped to this in-memory model result. It is never accepted from model JSON.
const visualReads = new WeakMap<object, string>();

export function recordPdfAttachment(evidence: Evidence, identity: Pick<PdfAttachment, 'artifactId' | 'versionId' | 'contentHash'>,
  extracted: VerifiedSourceText, requestText: string) {
  if (!extracted.pageCount) return;
  const common = new Set(['about', 'could', 'document', 'does', 'explain', 'from', 'have', 'page', 'pages', 'please', 'show', 'that', 'this', 'what', 'when', 'where', 'which', 'with', 'would']);
  const terms = [...new Set(requestText.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])].filter(term => !common.has(term)).slice(0, 24);
  const offsets = extracted.pageOffsets ?? [];
  const matches = terms.length ? offsets.map((start, index) => {
    const page = extracted.text.slice(start, offsets[index + 1]).toLowerCase();
    return { page: index + 1, score: terms.filter(term => page.includes(term)).length };
  }) : [];
  const matchingPages = matches.filter(match => match.score > 0).sort((a, b) => b.score - a.score || a.page - b.page)
    .slice(0, 8).map(match => match.page);
  const textForPages = (pages: number[]) => pages.flatMap(page => {
    const start = offsets[page - 1];
    if (start === undefined) return [];
    const text = extracted.text.slice(start, offsets[page]).replace(/^\[Page \d+\]\n/, '').trim().slice(0, 1800);
    return text ? [{ page, text }] : [];
  });
  attachments.set(evidence, { ...identity, pageCount: extracted.pageCount, matchingPages, textForPages });
}

export const pdfAttachmentFor = (evidence: Evidence) => attachments.get(evidence);
export const recordVisualRead = (result: object, evidenceId: string) => visualReads.set(result, evidenceId);
export const visualReadFor = (result: unknown) => result && typeof result === 'object' ? visualReads.get(result) : undefined;
