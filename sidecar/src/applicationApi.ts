import { boundedSourceRead } from './review/abort.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApplicationRepositoryError, CentinelApplicationRepository } from './applicationRepository.js';
import { detectArtifactType, type Artifact, type ArtifactSource, type ArtifactType, type SourceCurrency } from './artifacts.js';
import type { StoreArtifact, StoreArtifactVersion } from './store/types.js';
import { SupabaseConnectedSourceRepository } from './integrations/supabaseRepository.js';

/** Files the operating system writes into folders (Finder, Explorer); never part of a project. */
export function isOsMetadataFile(name: string): boolean {
  return name === '.DS_Store' || name === 'Thumbs.db' || name === 'desktop.ini' || name.startsWith('._');
}

export const SKIP_DIRS: ReadonlySet<string> = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', '__pycache__', '.next', '.nuxt', 'vendor', 'target', 'bin', 'obj', '.idea', '.vscode']);
const MAX_IMPORT_FILES = 2_000;
const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_LOCAL_INVENTORY_ENTRIES = 20_000;
const MAX_LOCAL_INVENTORY_SOURCE_BYTES = 128 * 1024 * 1024;
const runGit = promisify(execFile);

async function readLocalGitSnapshot(root: string) {
  const git = async (...args: string[]) => (await runGit('git', ['-C', root, ...args], {
    timeout: 3000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, encoding: 'utf8',
  })).stdout;
  try {
    const top = (await git('rev-parse', '--show-toplevel')).trim();
    if (path.relative(root, top)) return null;
    const [commit, subject] = (await git('show', '-s', '--format=%H%n%s', 'HEAD')).trim().split(/\r?\n/);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit)) return null;
    const ref = (await git('symbolic-ref', '--quiet', 'HEAD').catch(() => '')).trim();
    const branch = ref.startsWith('refs/heads/') && (await git('rev-parse', '--verify', ref).catch(() => '')).trim() === commit
      ? ref.slice('refs/heads/'.length) : '';
    const tree = await git('ls-tree', '-rz', commit);
    const blobs = new Map<string, string>();
    for (const entry of tree.split('\0')) {
      const match = /^(?:100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
      if (match) blobs.set(match[2], match[1]);
    }
    return { commit, subject, branch, blobs };
  } catch {
    return null;
  }
}

export type LocalRepositoryInventory = {
  root: string;
  rootHash: string;
  inventoryFingerprint?: string;
  contentFingerprint?: string;
  sourceFiles?: Array<{ filePath: string; contentHash: string }>;
  complete: boolean;
};

export type LocalImportCoverage = {
  rootHash: string;
  imported: number;
  skipped: number;
  artifactIds: string[];
  inventoryFingerprint?: string;
  contentFingerprint?: string;
};

export type LocalRepositoryFile = { path: string; fullPath: string; size: number; mtimeMs: number; ctimeMs: number; symlink: boolean };
type LocalImportFailure = { filePath: string; reason: 'file_limit' | 'file_too_large' | 'file_unreadable' | 'storage_upload_failed' | 'version_commit_failed' | 'artifact_save_failed' };

const sha256 = (value: string | Buffer) => crypto.createHash('sha256').update(value).digest('hex');
const LOCAL_OTHER_EXTENSIONS = new Set(['.json', '.jsonc', '.yaml', '.yml', '.xml', '.toml', '.ini', '.mod', '.csproj', '.gradle', '.kts', '.swift', '.kt', '.scala', '.dart', '.vue', '.svelte', '.sql', '.sh', '.bash', '.lua']);
const LOCAL_OTHER_NAMES = new Set(['.editorconfig', 'Gemfile', 'Dockerfile', 'Makefile']);

function isImportableLocalFile(fileName: string): boolean {
  return detectArtifactType(fileName) !== 'other' || LOCAL_OTHER_EXTENSIONS.has(path.extname(fileName).toLowerCase())
    || LOCAL_OTHER_NAMES.has(fileName);
}

export function localRootHash(root: string): string {
  return sha256(root.toLowerCase());
}

export function localRepositoryContentFingerprint(sources: Array<{ filePath: string; contentHash: string }>): string {
  const normalized = sources.map(source => ({ path: source.filePath.replaceAll('\\', '/'),
    contentHash: source.contentHash.replace(/^sha256:/i, '').toLowerCase() })).sort((left, right) => left.path.localeCompare(right.path));
  return sha256(JSON.stringify(normalized));
}

/** Bounded walk shared by local-repository polling and the autonomous Dynamic
 * repository digest. Skips `SKIP_DIRS`, never descends into directory
 * symlinks and reports file symlinks so callers can apply containment. */
export async function walkLocalRepository(root: string, maxEntries = MAX_LOCAL_INVENTORY_ENTRIES)
  : Promise<{ files: LocalRepositoryFile[]; complete: boolean }> {
  const files: LocalRepositoryFile[] = [];
  const directories = [root];
  let visited = 0;
  try {
    while (directories.length) {
      const current = directories.pop()!;
      for (const entry of await fs.readdir(current, { withFileTypes: true })) {
        if (++visited > maxEntries) return { files, complete: false };
        const fullPath = path.join(current, entry.name);
        const relativePath = path.relative(root, fullPath).replaceAll('\\', '/');
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          if (!SKIP_DIRS.has(entry.name)) directories.push(fullPath);
          continue;
        }
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        const stat = await fs.lstat(fullPath);
        files.push({ path: relativePath, fullPath, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
          symlink: entry.isSymbolicLink() });
      }
    }
  } catch { return { files, complete: false }; }
  return { files, complete: true };
}

/** A bounded metadata-first inventory for local-repository polling. Content
 * hashes are read only after metadata changes or when establishing a legacy
 * baseline; sources too large to scan safely leave the inventory incomplete. */
export async function inspectLocalRepository(repoPath: string, includeContent = false): Promise<LocalRepositoryInventory | null> {
  if (typeof repoPath !== 'string' || !repoPath.trim()) return null;
  const root = path.resolve(repoPath);
  const rootStat = await fs.stat(root).catch(() => null);
  if (!rootStat?.isDirectory()) return null;
  const walked = await walkLocalRepository(root);
  if (!walked.complete) return { root, rootHash: localRootHash(root), complete: false };
  const files = walked.files;
  files.sort((left, right) => left.path.localeCompare(right.path));
  const inventoryFingerprint = sha256(JSON.stringify(files.map(file => [file.path, file.symlink ? 'symlink' : 'file', file.size, file.mtimeMs, file.ctimeMs])));
  if (!includeContent) return { root, rootHash: localRootHash(root), inventoryFingerprint, complete: true };

  const sources: Array<{ filePath: string; contentHash: string }> = [];
  let sourceBytes = 0;
  for (const file of files) {
    if (file.symlink || !isImportableLocalFile(path.basename(file.path))) continue;
    if (sources.length >= MAX_IMPORT_FILES || file.size > MAX_IMPORT_FILE_BYTES
      || (sourceBytes += file.size) > MAX_LOCAL_INVENTORY_SOURCE_BYTES) {
      return { root, rootHash: localRootHash(root), inventoryFingerprint, complete: false };
    }
    try {
      const content = await fs.readFile(file.fullPath);
      const after = await fs.lstat(file.fullPath);
      if (after.isSymbolicLink() || after.size !== file.size || after.mtimeMs !== file.mtimeMs || after.ctimeMs !== file.ctimeMs) {
        return { root, rootHash: localRootHash(root), inventoryFingerprint, complete: false };
      }
      sources.push({ filePath: file.path, contentHash: sha256(content) });
    } catch { return { root, rootHash: localRootHash(root), inventoryFingerprint, complete: false }; }
  }
  return { root, rootHash: localRootHash(root), inventoryFingerprint,
    contentFingerprint: localRepositoryContentFingerprint(sources), sourceFiles: sources, complete: true };
}

export async function getLatestLocalImportCoverage(repository: CentinelApplicationRepository, projectId: string, rootHash: string): Promise<LocalImportCoverage | null> {
  const result = await repository.client.from('audit_events').select('payload').eq('project_id', projectId)
    .eq('entity_type', 'project').eq('entity_id', projectId).eq('event_type', 'local_import_coverage')
    .eq('payload->>rootHash', rootHash).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (result.error) throw new Error('Local repository import history is unavailable.');
  const payload = result.data?.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const value = payload as Partial<LocalImportCoverage>;
  if (value.rootHash !== rootHash || !Number.isSafeInteger(value.imported) || !Number.isSafeInteger(value.skipped)
    || !Array.isArray(value.artifactIds) || value.artifactIds.some(id => typeof id !== 'string')) throw new Error('Local repository import history is invalid.');
  return { rootHash, imported: value.imported!, skipped: value.skipped!, artifactIds: value.artifactIds as string[],
    ...(typeof value.inventoryFingerprint === 'string' && /^[a-f\d]{64}$/i.test(value.inventoryFingerprint) ? { inventoryFingerprint: value.inventoryFingerprint } : {}),
    ...(typeof value.contentFingerprint === 'string' && /^[a-f\d]{64}$/i.test(value.contentFingerprint) ? { contentFingerprint: value.contentFingerprint } : {}) };
}

export async function recordLocalImportCoverageBaseline(repository: CentinelApplicationRepository, projectId: string,
  coverage: LocalImportCoverage, inventory: LocalRepositoryInventory): Promise<void> {
  if (!inventory.complete || !inventory.inventoryFingerprint || !inventory.contentFingerprint || inventory.rootHash !== coverage.rootHash) {
    throw new Error('Local repository inventory is incomplete.');
  }
  const result = await repository.client.from('audit_events').insert({ id: crypto.randomUUID(), project_id: projectId,
    actor_id: repository.userId, event_type: 'local_import_coverage', entity_type: 'project', entity_id: projectId,
    payload: { ...coverage, inventoryFingerprint: inventory.inventoryFingerprint, contentFingerprint: inventory.contentFingerprint } });
  if (result.error) throw new Error('Local import coverage could not be recorded. Retry the import before assessing readiness.');
}

function validArtifactType(value: unknown): value is ArtifactType {
  return value === 'requirement' || value === 'design' || value === 'source_code' || value === 'coding_standard' || value === 'other';
}

function displaySource(artifact: StoreArtifact): ArtifactSource {
  if (artifact.metadata.provider === 'github') return 'repository';
  if (artifact.metadata.provider === 'google_drive') return 'drive';
  const value = artifact.metadata.source;
  return value === 'repository' || value === 'directory' || value === 'drive' ? value : 'documents';
}

export async function toClientArtifact(repository: CentinelApplicationRepository, artifact: StoreArtifact, signal?: AbortSignal): Promise<Artifact> {
  const versions = await repository.listArtifactVersions(artifact.projectId, artifact.id, signal);
  const selected = artifact.metadata.localRepositoryVersionId;
  const latest = typeof selected === 'string' ? versions.find(version => version.id === selected) : versions.at(-1);
  return clientArtifact(artifact, latest);
}

function clientArtifact(artifact: StoreArtifact, latest?: StoreArtifactVersion): Artifact {
  const type = validArtifactType(artifact.kind)
    ? artifact.kind
    : validArtifactType(artifact.metadata.type) ? artifact.metadata.type : detectArtifactType(artifact.name);
  const metadata = latest?.metadata;
  const commit = metadata?.commitSha;
  const repository = metadata?.repository;
  const git = (metadata?.provider === 'github' || metadata?.provider === 'local-git') && typeof repository === 'string' && typeof commit === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit)
    ? {
      repository, commit,
      ...(typeof metadata.branch === 'string' && metadata.branch ? { branch: metadata.branch } : {}),
      ...(typeof metadata.commitSubject === 'string' && metadata.commitSubject ? { subject: metadata.commitSubject } : {}),
    } : undefined;
  return {
    id: artifact.id,
    projectId: artifact.projectId,
    sourceId: artifact.sourceId,
    versionId: latest?.id,
    ...(git ? { git } : {}),
    ...(typeof artifact.metadata.localRepositoryName === 'string' ? { localRepositoryName: artifact.metadata.localRepositoryName } : {}),
    type,
    source: displaySource(artifact),
    fileName: artifact.name,
    filePath: artifact.path,
    originalPath: typeof artifact.metadata.originalPath === 'string' ? artifact.metadata.originalPath
      : artifact.sourceId && typeof artifact.metadata.sourcePath === 'string' ? artifact.metadata.sourcePath : null,
    contentHash: latest?.contentHash ?? '',
    createdAt: artifact.createdAt,
    ...(artifact.updatedAt ? { updatedAt: latest?.createdAt && latest.createdAt > artifact.updatedAt ? latest.createdAt : artifact.updatedAt } : {}),
    currency: sourceCurrency(artifact.metadata.currency),
  };
}

/** Read stored currency governance; absent or malformed values mean never confirmed and active. */
export function sourceCurrency(value: unknown): SourceCurrency {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const time = (key: string) => typeof record[key] === 'string' && Number.isFinite(Date.parse(record[key] as string)) ? record[key] as string : null;
  const actor = (key: string) => typeof record[key] === 'string' && record[key] ? record[key] as string : null;
  return { confirmedAt: time('confirmedAt'), confirmedBy: actor('confirmedBy'), deprecated: record.deprecated === true,
    deprecatedAt: time('deprecatedAt'), deprecatedBy: actor('deprecatedBy') };
}

export async function listClientArtifacts(repository: CentinelApplicationRepository, projectId: string, signal?: AbortSignal): Promise<Artifact[]> {
  const [artifacts, versions] = await Promise.all([
    repository.listArtifacts(projectId, signal), repository.listProjectArtifactVersions(projectId, signal),
  ]);
  const latestVersions = new Map<string, StoreArtifactVersion>();
  for (const version of versions) {
    const previous = latestVersions.get(version.artifactId);
    if (!previous || version.versionNumber > previous.versionNumber
      || version.versionNumber === previous.versionNumber && version.id.localeCompare(previous.id) > 0) {
      latestVersions.set(version.artifactId, version);
    }
  }
  const byVersion = new Map(versions.map(version => [version.id, version]));
  const githubSourceIds = [...new Set(artifacts.flatMap(artifact => artifact.metadata.provider === 'github' && artifact.sourceId ? [artifact.sourceId] : []))];
  const connected = new SupabaseConnectedSourceRepository(repository.client);
  const githubItems = (await Promise.all(githubSourceIds.map(sourceId => connected.listSourceItems(sourceId, signal)))).flat();
  const githubByPath = new Map(githubItems.filter(item => item.projectId === projectId).map(item => [JSON.stringify([item.sourceId, item.path]), item]));
  return artifacts.flatMap(artifact => {
    if (artifact.metadata.localRepositoryRemoved === true) return [];
    const item = artifact.metadata.provider === 'github'
      ? githubByPath.get(JSON.stringify([artifact.sourceId, artifact.metadata.sourcePath])) : undefined;
    if (item && item.status !== 'available') return [];
    const selected = item?.artifactVersionId ?? artifact.metadata.localRepositoryVersionId;
    const version = typeof selected === 'string' ? byVersion.get(selected) : latestVersions.get(artifact.id);
    return [clientArtifact(artifact, version?.artifactId === artifact.id ? version : undefined)];
  });
}

export async function getClientArtifact(client: SupabaseClient, userId: string, artifactId: string, signal?: AbortSignal): Promise<Artifact | null> {
  let query = client.from('artifacts').select('*').eq('id', artifactId);
  if (signal) query = query.abortSignal(signal);
  const result = await query.maybeSingle();
  if (result.error) throw new Error(`Artifact lookup failed: ${result.error.message}`);
  if (!result.data) return null;
  const row = result.data as Record<string, unknown>;
  const artifact: StoreArtifact = {
    id: String(row.id), projectId: String(row.project_id), sourceId: row.source_id ? String(row.source_id) : null,
    path: String(row.path ?? ''), name: String(row.name ?? ''), kind: String(row.kind ?? 'file'),
    mimeType: row.mime_type ? String(row.mime_type) : null,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata as Record<string, unknown> : {},
    createdAt: String(row.created_at ?? ''), updatedAt: String(row.updated_at ?? ''),
  };
  return toClientArtifact(new CentinelApplicationRepository(client, userId), artifact, signal);
}

export async function readClientArtifactContent(client: SupabaseClient, userId: string, artifactId: string, frozenVersionId?: string, signal?: AbortSignal, frozenProjectId?: string, frozenContentHash?: string): Promise<string> {
  if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
  const repository = new CentinelApplicationRepository(client, userId);
  if (frozenVersionId && frozenProjectId) {
    // Review execution already selected the immutable version. Membership and
    // artifact ownership are checked against that version, even if today's
    // artifact row has been removed. Never select a replacement current version.
    return (await repository.downloadFrozenArtifactVersion({ projectId: frozenProjectId, versionId: frozenVersionId,
      artifactId, expectedContentHash: frozenContentHash }, signal)).toString('utf8');
  }
  const artifact = await getClientArtifact(client, userId, artifactId, signal);
  if (!artifact) throw new Error('Artifact not found.');
  const versionId = frozenVersionId ?? artifact.versionId;
  if (!versionId) throw new Error('Artifact has no durable version.');
  const version = await repository.getArtifactVersion(artifact.projectId, versionId, signal);
  if (!version || version.artifactId !== artifactId) throw new Error('Frozen artifact version is unavailable.');
  return (await repository.downloadArtifactVersion(artifact.projectId, version.id, signal)).toString('utf8');
}

export async function uploadClientArtifact(
  repository: CentinelApplicationRepository,
  input: { projectId: string; fileName: string; content: Buffer; type?: ArtifactType; path?: string; source?: ArtifactSource; sourceId?: string; originalPath?: string | null; git?: Artifact['git']; localRepositoryName?: string },
): Promise<Artifact> {
  const type = input.type ?? detectArtifactType(input.fileName);
  const artifactInput = {
    projectId: input.projectId,
    sourceId: input.sourceId ?? null,
    path: input.path ?? `uploads/${crypto.randomUUID()}-${input.fileName}`,
    name: input.fileName,
    kind: type,
    mimeType: 'application/octet-stream',
    metadata: { source: input.source ?? 'documents', originalPath: input.originalPath ?? null, type,
      ...(input.localRepositoryName ? { localRepositoryName: input.localRepositoryName } : {}) },
  };
  const artifact = await repository.saveArtifact(artifactInput);
  const version = await repository.uploadArtifactVersion({ projectId: input.projectId, artifactId: artifact.id, content: input.content,
    ...(input.git ? { sourceRevision: input.git.commit, metadata: {
      provider: 'local-git', repository: input.git.repository, commitSha: input.git.commit, branch: input.git.branch, commitSubject: input.git.subject,
    } } : {}),
  });
  const latest = await toClientArtifact(repository, artifact);
  if (input.source === 'repository' && input.originalPath && latest.versionId !== version.id) {
    // A file can return to previously saved bytes. Reuse that immutable version
    // while making it the current one, without uploading that file again.
    const updated = await repository.saveArtifact({ ...artifactInput,
      metadata: { ...artifactInput.metadata, localRepositoryVersionId: version.id } });
    return clientArtifact(updated, version);
  }
  return latest;
}

/** Local files are a source of bytes only; every imported version is persisted
 * in private Supabase Storage before it can enter a Review. */
export async function importLocalRepositoryArtifacts(
  repository: CentinelApplicationRepository,
  projectId: string,
  repoPath: string,
  options: { observedInventory?: LocalRepositoryInventory; priorCoverage?: LocalImportCoverage; pruneArtifactIds?: string[]; sourceId?: string } = {},
): Promise<{ imported: Artifact[]; skipped: string[]; complete: boolean; failures: LocalImportFailure[] }> {
  if (typeof repoPath !== 'string' || !repoPath.trim()) throw new Error('Path is not a valid directory');
  const root = path.resolve(repoPath);
  const stat = await fs.stat(root).catch(() => null);
  if (!stat?.isDirectory()) throw new Error('Path is not a valid directory');
  const observedInventory = options.observedInventory ?? await inspectLocalRepository(root);
  const gitSnapshot = await readLocalGitSnapshot(root);
  if (observedInventory && (observedInventory.root !== root || observedInventory.rootHash !== localRootHash(root))) {
    throw new Error('Local repository inventory does not match the selected root.');
  }
  const imported: Artifact[] = [];
  const skipped: string[] = [];
  const failures: LocalImportFailure[] = [];
  const recordFailure = (filePath: string, reason: LocalImportFailure['reason']) => {
    skipped.push(filePath);
    failures.push({ filePath, reason });
  };
  let eligibleCount = 0;
  const observedFiles = observedInventory?.sourceFiles && new Map(observedInventory.sourceFiles.map(file => [file.filePath, file.contentHash]));
  const directories = [root];
  while (directories.length > 0) {
    const current = directories.pop()!;
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      const relativePath = path.relative(root, fullPath).replaceAll('\\', '/');
      if (entry.isSymbolicLink()) { skipped.push(relativePath); continue; }
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) directories.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      // Operating-system metadata is not project content: ignore it instead of reporting it as skipped.
      if (isOsMetadataFile(entry.name)) continue;
      if (!isImportableLocalFile(entry.name)) { skipped.push(relativePath); continue; }
      if (++eligibleCount > MAX_IMPORT_FILES) { recordFailure(relativePath, 'file_limit'); continue; }
      let content: Buffer;
      try {
        const fileStat = await fs.lstat(fullPath);
        if (!fileStat.isFile()) { recordFailure(relativePath, 'file_unreadable'); continue; }
        if (fileStat.size > MAX_IMPORT_FILE_BYTES) { recordFailure(relativePath, 'file_too_large'); continue; }
        content = await fs.readFile(fullPath);
      } catch {
        recordFailure(relativePath, 'file_unreadable');
        continue;
      }
      if (observedFiles) {
        const expectedHash = observedFiles.get(relativePath);
        observedFiles.delete(relativePath);
        if (expectedHash !== sha256(content)) { recordFailure(relativePath, 'file_unreadable'); continue; }
      }
      try {
        const blob = gitSnapshot?.blobs.get(relativePath);
        const git = gitSnapshot && blob && crypto.createHash(gitSnapshot.commit.length === 64 ? 'sha256' : 'sha1')
          .update(`blob ${content.length}\0`).update(content).digest('hex') === blob
          ? { repository: path.basename(root), commit: gitSnapshot.commit, branch: gitSnapshot.branch, subject: gitSnapshot.subject } : undefined;
        imported.push(await uploadClientArtifact(repository, {
          projectId, fileName: entry.name, content, path: options.sourceId ? `local-repositories/${options.sourceId}/${relativePath}` : relativePath,
          source: 'repository', sourceId: options.sourceId, originalPath: fullPath, git,
          ...(options.sourceId ? { localRepositoryName: path.basename(root) } : {}),
        }));
      } catch (cause) {
        const code = cause instanceof ApplicationRepositoryError ? cause.code : undefined;
        const reason = code === 'artifact_upload_failed' ? 'storage_upload_failed'
          : code === 'artifact_version_commit_failed' ? 'version_commit_failed' : 'artifact_save_failed';
        recordFailure(relativePath, reason);
      }
    }
  }
  for (const missingPath of observedFiles?.keys() ?? []) {
    if (!failures.some(failure => failure.filePath === missingPath)) recordFailure(missingPath, 'file_unreadable');
  }
  const importedIds = new Set(imported.map(artifact => artifact.id));
  if (observedInventory?.complete && !failures.length) {
    for (const artifactId of new Set(options.pruneArtifactIds ?? [])) {
      if (!importedIds.has(artifactId)) await repository.markLocalRepositoryArtifactRemoved(projectId, artifactId);
    }
  }
  const complete = Boolean(observedInventory?.complete && observedInventory.inventoryFingerprint && !failures.length);
  const contentFingerprint = complete
    ? localRepositoryContentFingerprint(imported.map(artifact => ({ filePath: artifact.filePath, contentHash: artifact.contentHash }))) : undefined;
  const coverageArtifactIds = complete ? imported.map(artifact => artifact.id)
    : [...new Set([...(options.priorCoverage?.artifactIds ?? []), ...imported.map(artifact => artifact.id)])];
  // Record only coverage metadata, never paths or source bodies. A bounded or
  // partial local import must not silently become a complete readiness result.
  try {
    const coverage = await repository.client.from('audit_events').insert({ id: crypto.randomUUID(), project_id: projectId,
      actor_id: repository.userId, event_type: 'local_import_coverage', entity_type: 'project', entity_id: projectId,
      payload: { rootHash: localRootHash(root), imported: imported.length,
        skipped: skipped.length, artifactIds: coverageArtifactIds,
        ...(complete && observedInventory?.inventoryFingerprint ? { inventoryFingerprint: observedInventory.inventoryFingerprint } : {}),
        ...(complete && contentFingerprint ? { contentFingerprint } : {}),
        ...(!complete && options.priorCoverage?.inventoryFingerprint ? { inventoryFingerprint: options.priorCoverage.inventoryFingerprint } : {}),
        ...(!complete && options.priorCoverage?.contentFingerprint ? { contentFingerprint: options.priorCoverage.contentFingerprint } : {}) } });
    if (coverage.error) throw new Error('Coverage write failed');
  } catch {
    throw new Error('Local import coverage could not be recorded. Retry the import before assessing readiness.');
  }
  return { imported, skipped, complete, failures };
}

/** Authenticated exact-version byte reader for binary-safe Review ingestion. */
export async function readClientArtifactBytes(client: SupabaseClient, userId: string, artifact: Artifact, signal?: AbortSignal): Promise<Buffer> {
  if (!artifact.versionId || !artifact.contentHash) throw new Error('An exact frozen source version is required.');
  // Original attachments can be up to 100 MiB. Bound the complete download,
  // allowing more time than the small connected-source metadata queries.
  return boundedSourceRead(readSignal => new CentinelApplicationRepository(client, userId).downloadFrozenArtifactVersion({ projectId: artifact.projectId, artifactId: artifact.id, versionId: artifact.versionId!, expectedContentHash: artifact.contentHash }, readSignal), signal, 120_000);
}
