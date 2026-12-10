import ts from 'typescript';
import type { EvidenceArtifact } from './evidenceSufficiency.js';
import type { StaticFindingInput } from './types.js';

export const PREFER_CONST_RULE = 'coding-standard-prefer-const';

// Recognize standalone, unqualified rules. Leave conditional, path-specific,
// or otherwise ambiguous prose to the document assessment.
const CONST_RULE = /^(?:(?:prefer|use) `?const`?(?: (?:over|instead of) `?let`?)? (?:for (?:bindings|variables|declarations|values) (?:that (?:are never reassigned|are not reassigned|aren't reassigned|do not change|never change)|without reassignment)|when (?:a |the )?(?:binding|variable|value) (?:is never reassigned|is not reassigned|does not change)|when possible)|(?:bindings|variables) that (?:are never reassigned|are not reassigned|do not change) must (?:use|be declared with) `?const`?)[.!]?$/i;
const LET_EXCEPTION = /(?:[.;] |, | and )use `?let`? only (?:when (?:reassignment|a reassignment) is (?:required|necessary)|for (?:bindings|variables) that (?:are reassigned|need to be reassigned))[.!]?$/i;
const CONFLICTING_CONST_RULE = /\b(?:prefer|use|require) `?let`? (?:over|instead of|rather than) `?const\b|\b(?:avoid|never use|do not use|don't use) `?const\b/i;

function constClause(entry: EvidenceArtifact) {
  if (entry.artifact.type !== 'coding_standard' || entry.state && entry.state !== 'available' || !entry.content) return;
  let fence: string | undefined;
  for (const [index, line] of entry.content.split(/\r?\n/).entries()) {
    const excerpt = line.trim();
    const marker = /^(?:`{3,}|~{3,})/.exec(excerpt)?.[0];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && excerpt === marker) fence = undefined;
      continue;
    }
    const rule = excerpt.replace(/^(?:[-*+] |\d+[.)] )/, '');
    const mainRule = rule.replace(LET_EXCEPTION, '');
    if (!fence && (CONST_RULE.test(mainRule) || mainRule !== rule && /^(?:prefer|use) `?const`? by default$/i.test(mainRule))) {
      return { filePath: entry.artifact.filePath, artifactId: entry.artifact.id, sourceVersion: entry.artifact.contentHash,
        lineNumber: index + 1, evidence: excerpt };
    }
  }
}

export function checkCodingStandards(artifacts: EvidenceArtifact[]): StaticFindingInput[] {
  if (artifacts.some(({ artifact, content }) => artifact.type === 'coding_standard' && content && CONFLICTING_CONST_RULE.test(content))) return [];
  const clause = artifacts.map(constClause).find(item => item !== undefined);
  if (!clause) return [];
  const findings: StaticFindingInput[] = [];
  let remainingCharacters = 256_000;
  let remainingFiles = 36;
  for (const { artifact, content, state } of artifacts) {
    if (remainingFiles === 0) break;
    if (artifact.type !== 'source_code' || !/\.[cm]?[jt]sx?$/i.test(artifact.filePath) || !content
      || state && state !== 'available' || content.length > Math.min(remainingCharacters, 64_000)
      || !/\blet\b/.test(content) || /\r(?!\n)|[\u2028\u2029]/.test(content)) continue;
    remainingCharacters -= content.length;
    remainingFiles--;
    const fileName = `source${artifact.filePath.slice(artifact.filePath.lastIndexOf('.')).toLowerCase()}`;
    // Resolve the frozen text in memory without discovering ambient @types.
    const service = ts.createLanguageService({
      getCompilationSettings: () => ({ allowJs: true, noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.Latest }),
      getScriptFileNames: () => [fileName],
      getScriptVersion: () => '1',
      getScriptSnapshot: path => path === fileName ? ts.ScriptSnapshot.fromString(content) : undefined,
      getCurrentDirectory: () => '',
      getDefaultLibFileName: () => '',
      fileExists: path => path === fileName,
      readFile: path => path === fileName ? content : undefined,
      directoryExists: () => false,
      getDirectories: () => [],
      readDirectory: () => [],
      realpath: path => path,
    });
    try {
      const source = service.getProgram()?.getSourceFile(fileName);
      if (!source || service.getSyntacticDiagnostics(fileName).length) continue;
      const moduleScoped = ts.isExternalModule(source) || /\.[cm][jt]s$/.test(fileName);
      const candidates: Array<{ list: ts.VariableDeclarationList; name: ts.Identifier }> = [];
      let dynamicScope = false;
      function visit(node: ts.Node) {
        // Direct eval and with can change bindings outside the reference map.
        if (ts.isWithStatement(node) || ts.isIdentifier(node) && node.text === 'eval') dynamicScope = true;
        if (ts.isVariableDeclarationList(node) && node.flags & ts.NodeFlags.Let && ts.isVariableStatement(node.parent)
          && node.declarations.length === 1 && candidates.length < 64) {
          const [declaration] = node.declarations;
          const container = node.parent.parent;
          if (declaration.initializer && ts.isIdentifier(declaration.name)
            && (!ts.isSourceFile(container) || moduleScoped)) {
            candidates.push({ list: node, name: declaration.name });
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
      if (dynamicScope) continue;
      for (const { list, name } of candidates) {
        const position = name.getStart(source);
        const references = service.getReferencesAtPosition(fileName, position);
        if (!references?.length || references.some(ref => ref.isWriteAccess && ref.textSpan.start !== position)) continue;
        const start = list.getStart(source);
        const lineNumber = source.getLineAndCharacterOfPosition(start).line + 1;
        const evidence = content.slice(start, Math.min(list.parent.end, start + 240)).trimEnd();
        findings.push({
          source: 'deterministic', ruleId: PREFER_CONST_RULE, issueType: 'coding_standard_prefer_const', domain: 'technical',
          title: 'Use `const` for an unreassigned binding', description: `The coding standard calls for \`const\` here. \`${name.text}\` is initialized with \`let\` and is never reassigned.`,
          severity: 'low', confidence: 'high', category: 'technical', filePath: artifact.filePath, lineNumber,
          artifactId: artifact.id, sourceIdentity: artifact.originalPath ?? artifact.filePath, sourceVersion: artifact.contentHash,
          evidence, recommendation: `Declare \`${name.text}\` with \`const\`.`, relatedLocations: [clause],
        });
      }
    } finally {
      service.dispose();
    }
  }
  return findings;
}
