import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApplicationRepositoryError, type CentinelApplicationRepository } from '../../src/applicationRepository.js';
import { importLocalRepositoryArtifacts, inspectLocalRepository } from '../../src/applicationApi.js';
import { assessProjectReadiness } from '../../src/readiness/engine.js';

const temporaryDirectories: string[] = [];
const temporaryPrefix = 'centinel-readiness-local-import-';

async function createLocalRepository(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), temporaryPrefix));
  temporaryDirectories.push(root);
  await fs.mkdir(path.join(root, 'src'));
  await fs.mkdir(path.join(root, 'config'));
  await fs.writeFile(path.join(root, 'src', 'auth.ts'), 'export const secretMarker = "source-body-must-not-be-audit-data";\n');
  await fs.writeFile(path.join(root, 'package.json'), '{"name":"readiness-fixture","private":true}\n');
  await fs.writeFile(path.join(root, 'config', 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n');
  await fs.writeFile(path.join(root, 'asset.bin'), Buffer.from([0, 255, 1, 254]));
  return root;
}

async function removeTemporaryDirectories() {
  const tempRoot = path.resolve(os.tmpdir());
  for (const directory of temporaryDirectories.splice(0)) {
    const target = path.resolve(directory);
    if (path.dirname(target) !== tempRoot || !path.basename(target).startsWith(temporaryPrefix)) {
      throw new Error(`Refusing to remove a non-fixture path: ${target}`);
    }
    await fs.rm(target, { recursive: true, force: true });
  }
}

afterEach(async () => {
  await removeTemporaryDirectories();
  vi.restoreAllMocks();
});

function fakeRepository(options: { coverageError?: unknown; coverageReject?: Error; uploadFailure?: boolean } = {}) {
  const artifacts: Record<string, any>[] = [];
  const versionsByArtifact = new Map<string, Record<string, any>[]>();
  const savedContents = new Map<string, Buffer>();
  const coverageRows: Record<string, any>[] = [];
  let coverageError: unknown = options.coverageError ?? null;
  let coverageReject = options.coverageReject;
  let artifactNumber = 0;
  let versionNumber = 0;

  const insert = vi.fn(async (payload: Record<string, any>) => {
    coverageRows.push(payload);
    if (coverageReject) throw coverageReject;
    return { data: null, error: coverageError };
  });
  const repository = {
    userId: 'member-1',
    client: { from: vi.fn((table: string) => {
      if (table !== 'audit_events') throw new Error(`Unexpected table: ${table}`);
      return { insert };
    }) },
    saveArtifact: vi.fn(async (input: Record<string, any>) => {
      const existing = artifacts.find(artifact => artifact.projectId === input.projectId && artifact.path === input.path);
      if (existing) {
        existing.metadata = input.metadata;
        return existing;
      }
      const artifact = {
        id: `artifact-${++artifactNumber}`, projectId: input.projectId, sourceId: input.sourceId,
        path: input.path, name: input.name, kind: input.kind, mimeType: input.mimeType, metadata: input.metadata,
        createdAt: '2026-10-19T00:00:00.000Z', updatedAt: '2026-10-19T00:00:00.000Z',
      };
      artifacts.push(artifact);
      return artifact;
    }),
    uploadArtifactVersion: vi.fn(async (input: { projectId: string; artifactId: string; content: Buffer }) => {
      if (options.uploadFailure) throw new Error('Local file could not be uploaded.');
      const previous = versionsByArtifact.get(input.artifactId) ?? [];
      const contentHash = crypto.createHash('sha256').update(input.content).digest('hex');
      const reused = previous.find(version => version.contentHash === contentHash);
      if (reused) return reused;
      const version = {
        id: `version-${++versionNumber}`, projectId: input.projectId, artifactId: input.artifactId,
        versionNumber: previous.length + 1, contentHash,
        byteSize: input.content.length, storagePath: `versions/${input.artifactId}`, sourceRevision: null,
        contentType: 'application/octet-stream', metadata: {}, createdAt: '2026-10-19T00:00:00.000Z',
      };
      versionsByArtifact.set(input.artifactId, [...previous, version]);
      savedContents.set(version.id, Buffer.from(input.content));
      return version;
    }),
    listArtifactVersions: vi.fn(async (_projectId: string, artifactId: string) => versionsByArtifact.get(artifactId) ?? []),
  };

  return {
    repository: repository as unknown as CentinelApplicationRepository,
    saveArtifact: repository.saveArtifact,
    uploadArtifactVersion: repository.uploadArtifactVersion,
    listArtifactVersions: repository.listArtifactVersions,
    artifacts,
    savedContents,
    coverageRows,
    insert,
    setCoverageError(value: unknown) { coverageError = value; },
    setCoverageReject(value: Error | undefined) { coverageReject = value; },
  };
}

describe('importLocalRepositoryArtifacts readiness coverage', () => {
  it('returns source-backed readiness gaps for the imported Sample Shop documents', async () => {
    const root = fileURLToPath(new URL('../../../examples/sample-shop/', import.meta.url));
    const test = fakeRepository();
    const projectId = 'sample-shop-governance-test';
    const imported = await importLocalRepositoryArtifacts(test.repository, projectId, root);
    expect(imported.complete).toBe(true);
    const artifacts = imported.imported.map(artifact => ({
      artifact,
      content: test.savedContents.get(artifact.versionId!)!.toString('utf8'),
    }));
    const reviewedSourceIds = artifacts.map(({ artifact }) => artifact.id);
    const reference = (filePath: string, excerpt: string) => {
      const entry = artifacts.find(({ artifact }) => artifact.filePath === filePath);
      expect(entry?.content).toContain(excerpt);
      return { sourceId: entry!.artifact.id, excerpt };
    };
    const retry = reference('docs/requirements.md', 'If checkout is interrupted, the shopper should be able to retry soon.');
    const confirmation = reference('docs/requirements.md', 'the shop must show the order number and the final amount charged');
    const checkoutDesign = reference('docs/design.md', "The server's order module calculates the final total and stores the order in memory.");
    const designedDisplay = reference('docs/design.md', 'the browser renders the returned order number and subtotal before any discount');
    const singleQuotes = reference('docs/coding-standards.md', 'JavaScript string literals must use single quotes.');
    const doubleQuotes = reference('docs/coding-standards.md', 'JavaScript string literals must use double quotes.');

    const assessment = (criterion: string, basis: string, evidence: ReturnType<typeof reference>[], status = 'gap') => ({
      criterion, status, basis, title: 'Check the documented decision', detail: basis,
      recommendation: 'Document one testable decision for this case.', evidence,
    });
    const category = (name: string, classification: ReturnType<typeof reference>, criteria: string[], checks: ReturnType<typeof assessment>[]) => ({
      category: name,
      presence: 'present',
      classificationBasis: 'The cited source contains explicit material for the category.',
      classificationEvidence: [classification],
      reviewedSourceIds,
      scopeCoverage: [],
      checks: criteria.map(criterion => checks.find(check => check.criterion === criterion)
        ?? assessment(criterion, 'This fixture supplies no verdict for this criterion.', [], 'unknown')),
    });
    const analyze = vi.fn(async () => ({ result: { categories: [
      category('requirements', confirmation, ['clarity', 'consistency', 'testability', 'business_decisions', 'boundaries', 'exceptions', 'scope'], [
        assessment('testability', 'The retry statement leaves the failure condition and time limit undefined.', [retry]),
      ]),
      category('design', checkoutDesign, ['responsibilities', 'interfaces', 'data', 'flows', 'failure_decisions', 'scope'], [
        assessment('responsibilities', 'The design assigns order storage and calculation to a server module.', [checkoutDesign], 'pass'),
        assessment('flows', 'The confirmation displays a pre-discount subtotal where the requirement specifies the amount charged.', [designedDisplay, confirmation]),
      ]),
      category('standards', singleQuotes, ['applicability', 'checkability', 'conflicts'], [
        assessment('conflicts', 'The same group of JavaScript literals is subject to incompatible quoting rules.', [singleQuotes, doubleQuotes]),
      ]),
    ] } }));

    const snapshot = await assessProjectReadiness({
      projectId, description: 'Sample Shop checkout', artifacts, sourceFingerprint: 'sample-shop-governance',
    }, { analyze });
    expect(analyze).toHaveBeenCalledTimes(1);
    for (const [name, criterion, citations] of [
      ['requirements', 'testability', [retry]],
      ['design', 'flows', [designedDisplay, confirmation]],
      ['standards', 'conflicts', [singleQuotes, doubleQuotes]],
    ] as const) {
      const result = snapshot.categories.find(category => category.id === name);
      expect(result?.state).toBe('incomplete');
      expect(result?.criteria).toContainEqual(expect.objectContaining({ id: criterion, status: 'gap' }));
      const references = citations.map(({ sourceId, excerpt }) => {
        const { artifact } = artifacts.find(({ artifact }) => artifact.id === sourceId)!;
        return expect.objectContaining({ artifactId: sourceId, path: artifact.filePath, excerpt, sourceVersion: artifact.versionId });
      });
      expect(snapshot.findings).toContainEqual(expect.objectContaining({
        category: name,
        references: expect.arrayContaining(references),
      }));
    }
    expect(snapshot.categories.find(category => category.id === 'design')?.criteria)
      .toContainEqual(expect.objectContaining({ id: 'responsibilities', status: 'pass' }));
  });

  it('persists supported files as versioned repository artifacts and stores only coverage metadata', async () => {
    const root = await createLocalRepository();
    const test = fakeRepository();

    const result = await importLocalRepositoryArtifacts(test.repository, 'project-1', root);

    expect(result.imported).toHaveLength(3);
    expect(result.skipped).toEqual(['asset.bin']);
    expect(result.complete).toBe(true);
    expect(result.failures).toEqual([]);
    expect(test.artifacts.map(artifact => artifact.path).sort()).toEqual([
      'config/tsconfig.json', 'package.json', 'src/auth.ts',
    ]);
    expect(test.artifacts.every(artifact => artifact.metadata.source === 'repository')).toBe(true);
    expect(result.imported.map(artifact => artifact.filePath).sort()).toEqual([
      'config/tsconfig.json', 'package.json', 'src/auth.ts',
    ]);
    expect(result.imported.every(artifact => artifact.versionId && artifact.contentHash)).toBe(true);

    const source = test.artifacts.find(artifact => artifact.path === 'src/auth.ts');
    const sourceResult = result.imported.find(artifact => artifact.filePath === 'src/auth.ts');
    expect(sourceResult?.originalPath).toBe(path.join(root, 'src', 'auth.ts'));
    expect(test.savedContents.get(sourceResult!.versionId!)).toEqual(
      Buffer.from('export const secretMarker = "source-body-must-not-be-audit-data";\n'),
    );
    expect(source?.metadata.originalPath).toBe(path.join(root, 'src', 'auth.ts'));
    expect(test.saveArtifact).toHaveBeenCalledTimes(3);
    expect(test.uploadArtifactVersion).toHaveBeenCalledTimes(3);
    expect(test.listArtifactVersions).toHaveBeenCalledTimes(3);

    expect(test.coverageRows).toHaveLength(1);
    expect(test.coverageRows[0]).toMatchObject({
      project_id: 'project-1', actor_id: 'member-1', event_type: 'local_import_coverage',
      entity_type: 'project', entity_id: 'project-1',
      payload: {
        rootHash: crypto.createHash('sha256').update(root.toLowerCase()).digest('hex'),
        imported: 3,
        skipped: 1,
      },
    });
    const auditPayload = JSON.stringify(test.coverageRows[0]);
    expect(auditPayload).not.toContain(root);
    expect(auditPayload).not.toContain('src/auth.ts');
    expect(auditPayload).not.toContain('asset.bin');
    expect(auditPayload).not.toContain('source-body-must-not-be-audit-data');
  });

  it('distinguishes a supported file that could not reach Storage from unsupported assets', async () => {
    const root = await createLocalRepository();
    const test = fakeRepository();
    test.uploadArtifactVersion.mockRejectedValueOnce(new ApplicationRepositoryError('Internal storage message', 'artifact_upload_failed', 502));

    const result = await importLocalRepositoryArtifacts(test.repository, 'project-1', root);

    expect(result.complete).toBe(false);
    expect(result.skipped).toContain('asset.bin');
    expect(result.failures).toEqual([{ filePath: 'package.json', reason: 'storage_upload_failed' }]);
    expect(JSON.stringify(result)).not.toContain('Internal storage message');
  });

  it('saves a changed file version and reuses the original copy when its bytes return', async () => {
    const root = await createLocalRepository();
    const test = fakeRepository();
    const file = path.join(root, 'src', 'auth.ts');
    const originalBytes = await fs.readFile(file);
    const source = async () => (await importLocalRepositoryArtifacts(test.repository, 'project-1', root))
      .imported.find(artifact => artifact.filePath === 'src/auth.ts')!;

    const original = await source();
    await fs.writeFile(file, 'export const signedIn = true;\n');
    const fixed = await source();
    expect(fixed.id).toBe(original.id);
    expect(fixed.versionId).not.toBe(original.versionId);
    expect(test.savedContents.get(original.versionId!)).toEqual(originalBytes);

    await fs.writeFile(file, originalBytes);
    const reverted = await source();
    expect(reverted.versionId).toBe(original.versionId);
    expect(test.savedContents.size).toBe(4);
  });

  it('throws a generic retryable error when the coverage event cannot be persisted', async () => {
    const root = await createLocalRepository();
    const test = fakeRepository({ coverageError: { message: 'Database response includes a private provider token.' } });

    let failure: unknown;
    try {
      await importLocalRepositoryArtifacts(test.repository, 'project-1', root);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('Local import coverage could not be recorded. Retry the import before assessing readiness.');
    expect((failure as Error).message).not.toContain('private provider token');
    expect(test.coverageRows).toHaveLength(1);
    const auditPayload = JSON.stringify(test.coverageRows[0]);
    expect(auditPayload).not.toContain(root);
    expect(auditPayload).not.toContain('src/auth.ts');
    expect(auditPayload).not.toContain('source-body-must-not-be-audit-data');
  });

  it('converts a rejected coverage insert into the same generic retryable error', async () => {
    const root = await createLocalRepository();
    const rejected = new Error('Transport failure with local root and provider secret.');
    const test = fakeRepository({ coverageReject: rejected });

    let failure: unknown;
    try {
      await importLocalRepositoryArtifacts(test.repository, 'project-1', root);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('Local import coverage could not be recorded. Retry the import before assessing readiness.');
    expect((failure as Error).message).not.toContain(rejected.message);

    expect(test.coverageRows).toHaveLength(1);
    const auditPayload = JSON.stringify(test.coverageRows[0]);
    expect(auditPayload).not.toContain(root);
    expect(auditPayload).not.toContain('src/auth.ts');
    expect(auditPayload).not.toContain('source-body-must-not-be-audit-data');
  });

  it('does not mark a partial source upload complete or save its new inventory fingerprint', async () => {
    const root = await createLocalRepository();
    const test = fakeRepository({ uploadFailure: true });
    const inventory = await inspectLocalRepository(root);
    const priorCoverage = { rootHash: inventory!.rootHash, imported: 3, skipped: 0, artifactIds: ['prior-artifact'],
      inventoryFingerprint: 'a'.repeat(64), contentFingerprint: 'b'.repeat(64) };
    const result = await importLocalRepositoryArtifacts(test.repository, 'project-1', root, { observedInventory: inventory!, priorCoverage });

    expect(result.complete).toBe(false);
    expect(result.imported).toHaveLength(0);
    expect(test.coverageRows[0]?.payload).toMatchObject({ inventoryFingerprint: priorCoverage.inventoryFingerprint,
      contentFingerprint: priorCoverage.contentFingerprint, artifactIds: ['prior-artifact'] });
    expect(test.coverageRows[0]?.payload.inventoryFingerprint).not.toBe(inventory!.inventoryFingerprint);
  });
});
