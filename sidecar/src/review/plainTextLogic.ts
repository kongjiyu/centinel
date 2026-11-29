/** Plain-text review units retain original lines and exact offsets in frozen text. */
import { detectArtifactType, type Artifact } from '../artifacts.js';

export const PLAIN_TEXT_LOGIC_SEGMENT_CHARACTERS = 24_000;
export const REVIEW_SOURCE_BATCH_CHARACTERS = 64_000;
export const hasOversizedReviewLine = (source: string) => source.split('\n').some(line => line.length > REVIEW_SOURCE_BATCH_CHARACTERS);

export type AssessmentSourceLineWindow = {
  startOffset: number;
  endOffsetExclusive: number;
  originalLineLength: number;
  offsetUnit: 'utf16_code_units';
  partialLine: true;
};

export function splitReviewLine(line: string): AssessmentSourceLineWindow[] {
  const windows: AssessmentSourceLineWindow[] = [];
  for (let startOffset = 0; startOffset < line.length;) {
    let endOffsetExclusive = Math.min(line.length, startOffset + PLAIN_TEXT_LOGIC_SEGMENT_CHARACTERS);
    const previousUnit = line.charCodeAt(endOffsetExclusive - 1);
    const nextUnit = line.charCodeAt(endOffsetExclusive);
    if (previousUnit >= 0xd800 && previousUnit <= 0xdbff && nextUnit >= 0xdc00 && nextUnit <= 0xdfff) endOffsetExclusive--;
    windows.push({ startOffset, endOffsetExclusive, originalLineLength: line.length, offsetUnit: 'utf16_code_units', partialLine: true });
    startOffset = endOffsetExclusive;
  }
  return windows;
}

/** Unknown repository text retains source intent without changing document kinds. */
export function hasPlainTextSourceIntent(artifact: Artifact): boolean {
  return artifact.type === 'source_code' || artifact.type === 'other'
    && ['repository', 'directory'].includes(artifact.source)
    && detectArtifactType(artifact.fileName) === 'other'
    && !/\.(?:json|yaml|yml|html|css)$/i.test(artifact.fileName);
}

export type PlainTextLogicSourceRange = {
  lineStart: number;
  lineEnd: number;
  lineWindow?: AssessmentSourceLineWindow;
};

export type PlainTextLogicSegment = {
  sourceRange: PlainTextLogicSourceRange;
  characterCount: number;
};

/** UTF-8 validity alone also admits binary data made of control characters. */
export function isReadablePlainText(source: string): boolean {
  return !/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/u.test(source);
}

/** Split textual source into adjacent ranges without dropping data. */
export function segmentPlainTextLogic(source: string): PlainTextLogicSegment[] {
  if (!source.length) return [];

  const lines = source.split('\n');
  const segments: PlainTextLogicSegment[] = [];
  let start = 0;
  let size = 0;

  const flush = (endExclusive: number) => {
    if (endExclusive <= start) return;
    segments.push({
      sourceRange: { lineStart: start + 1, lineEnd: endExclusive },
      characterCount: lines.slice(start, endExclusive).join('\n').length,
    });
    start = endExclusive;
    size = 0;
  };

  for (let index = 0; index < lines.length; index++) {
    const lineLength = lines[index]!.length;
    if (lineLength > PLAIN_TEXT_LOGIC_SEGMENT_CHARACTERS) {
      flush(index);
      if (lineLength > REVIEW_SOURCE_BATCH_CHARACTERS) {
        for (const lineWindow of splitReviewLine(lines[index]!)) segments.push({
          sourceRange: { lineStart: index + 1, lineEnd: index + 1, lineWindow },
          characterCount: lineWindow.endOffsetExclusive - lineWindow.startOffset,
        });
      } else segments.push({ sourceRange: { lineStart: index + 1, lineEnd: index + 1 }, characterCount: lineLength });
      start = index + 1;
      continue;
    }

    const addition = lineLength + (index > start ? 1 : 0);
    if (size > 0 && size + addition > PLAIN_TEXT_LOGIC_SEGMENT_CHARACTERS) flush(index);
    size += lineLength + (index > start ? 1 : 0);
  }

  flush(lines.length);
  return segments;
}
