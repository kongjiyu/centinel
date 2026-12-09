import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Code, FileText, Folder, GitBranch, LoaderCircle, Minus, Pencil, RefreshCw, ScanSearch, Trash2, X } from 'lucide-react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { SourceIndexStatus } from '../../components/SourceIndexStatus';
import { folderName } from '../../check/runner';
import { groupProjectRequirements, isRequirementsDocument, linkRequirementTests, type RequirementGroup } from '../../check/requirementGroups';
import { browserProblem, type CheckProblem } from '../../check/result';
import type { AutoTestEntry } from '../../autotest/types';
import { featureDisplayName } from '../../reviewFeatures';
import type { ReviewAnalysisMap } from '../../reviewHarness';
import type { Artifact, ConnectedSource, Finding, Project, Requirement, RequirementCandidate, SourceLocator } from '../../types';
import { userFacingError } from '../../utils/userFacingError';
import { compactRequirementPath, RequirementSourceLink } from './RequirementSourceLink';

/**
 * Managing a project from the expanded side panel (user decision, 16 Nov 2026),
 * in place of the older project and requirements pages: sources can be synced
 * and removed, and requirements come only from the project's documents.
 */

/** Reads project documents into requirement candidates. */
async function findRequirements(projectId: string, documents: Artifact[]): Promise<number> {
  let failed = 0;
  for (const document of [...documents].sort((a, b) => Number(isRequirementsDocument(b)) - Number(isRequirementsDocument(a)))) {
    try { await api.extractRequirementCandidates(projectId, document.id); } catch { failed += 1; }
  }
  return failed;
}

export function SourcesSection({ project, artifacts, onChanged }: { project: Project; artifacts: Artifact[]; onChanged(): void }) {
  const [connected, setConnected] = useState<ConnectedSource[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const documents = artifacts.filter(artifact => artifact.source === 'documents');
  const codeFiles = artifacts.filter(artifact => artifact.source === 'repository').length;
  const versionKey = artifacts.map(artifact => artifact.contentHash).sort().join(',');

  const loadConnected = useCallback(() => {
    if (typeof api.listConnectedSources !== 'function') return;
    api.listConnectedSources(project.id).then(setConnected).catch(() => undefined);
  }, [project.id]);
  useEffect(() => { loadConnected(); }, [loadConnected]);

  const run = async (key: string, work: () => Promise<string | null>, fallback: string) => {
    setBusy(key);
    setMessage(null);
    try { setMessage(await work()); onChanged(); }
    catch (cause) { setMessage(userFacingError(cause, fallback)); }
    finally { setBusy(null); }
  };

  const refreshFolder = () => run('folder', async () => {
    const result = await api.importRepoArtifacts(project.id, project.workspacePath!);
    return result.imported.length ? `${result.imported.length} file${result.imported.length === 1 ? '' : 's'} updated from the folder.` : 'The folder has no changes.';
  }, 'The folder could not be read. Check that it still exists.');

  const syncSource = (source: ConnectedSource) => run(`sync:${source.id}`, async () => {
    await api.syncConnectedSource(project.id, source.id, {});
    loadConnected();
    return `${source.name} is up to date.`;
  }, `${source.name} could not be synced. Try again.`);

  const remove = (document: Artifact) => run(`remove:${document.id}`, async () => {
    await api.deleteArtifact(project.id, document.id);
    setConfirming(null);
    return `${document.fileName} was removed.`;
  }, `${document.fileName} could not be removed. Try again.`);

  return (
    <section aria-label="Sources" className="pc-manage">
      <h3>Sources</h3>
      <ul>
        {project.workspacePath
          ? <li><Icon icon={Folder} /><span title={project.workspacePath}>{folderName(project.workspacePath)}{codeFiles ? ` · ${codeFiles} files` : ''}</span>
              <button type="button" className="pc-unpin" disabled={!!busy} onClick={() => void refreshFolder()} aria-label="Look for changes in the folder" title="Look for changes in the folder"><Icon icon={busy === 'folder' ? LoaderCircle : RefreshCw} className={busy === 'folder' ? 'ci-spin' : undefined} /></button></li>
          : !connected.length && <li><Icon icon={Code} /><span>{codeFiles} code files</span></li>}
        {connected.map(source => (
          <li key={source.id}><Icon icon={GitBranch} /><span title={source.lastError ?? source.name}>{source.name}{source.syncStatus === 'error' ? ' · could not sync' : ''}</span>
            <button type="button" className="pc-unpin" disabled={!!busy} onClick={() => void syncSource(source)} aria-label={`Sync ${source.name}`} title={`Sync ${source.name}`}><Icon icon={busy === `sync:${source.id}` ? LoaderCircle : RefreshCw} className={busy === `sync:${source.id}` ? 'ci-spin' : undefined} /></button></li>
        ))}
        {documents.map(document => (
          <li key={document.id}>
            <Icon icon={FileText} /><span title={document.fileName}>{document.fileName}</span>
            {confirming === document.id ? (
              <span className="pc-confirm">
                <button type="button" className="ck-link is-danger" disabled={!!busy} onClick={() => void remove(document)}>Remove</button>
                <button type="button" className="ck-link" onClick={() => setConfirming(null)}>Keep</button>
              </span>
            ) : (
              <button type="button" className="pc-unpin" disabled={!!busy} onClick={() => setConfirming(document.id)} aria-label={`Remove ${document.fileName}`} title={`Remove ${document.fileName}`}><Icon icon={Trash2} /></button>
            )}
          </li>
        ))}
      </ul>
      {confirming && <p className="pc-empty pc-manage-note">Removing a document deletes it from this project. Earlier reviews keep what they recorded.</p>}
      <SourceIndexStatus projectId={project.id} sourceVersionKey={versionKey} />
      {message && <p className="pc-empty pc-manage-note" role="status">{message}</p>}
    </section>
  );
}

type Draft = { id: string; title: string; description: string };

function requirementState(tests: AutoTestEntry[], problems: CheckProblem[] = []) {
  if (problems.length || tests.some(test => test.state === 'failed')) return 'Not met';
  if (tests.length && tests.every(test => test.state === 'passed')) return 'Met';
  return 'Not checked';
}

function RequirementStatus({ tests = [], problems = [] }: { tests?: AutoTestEntry[]; problems?: CheckProblem[] }) {
  const id = useId();
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const state = requirementState(tests, problems);
  if (state !== 'Not met') return <span className="pc-req-status"><Icon icon={state === 'Met' ? Check : Minus} />{state}</span>;
  return <span className="pc-req-status-wrap" data-pinned={pinned} data-dismissed={dismissed}
    onPointerLeave={() => setDismissed(false)} onBlur={() => { setPinned(false); setDismissed(false); }}>
    <button type="button" className="pc-req-status pc-req-status-trigger" aria-describedby={id}
      onClick={() => { setPinned(!pinned); setDismissed(pinned); }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || dismissed) return;
        event.stopPropagation();
        setPinned(false);
        setDismissed(true);
      }}>
      <Icon icon={X} className="pc-bad" />Not met
    </button>
    <span id={id} className="pc-req-detail" role="tooltip">
      {tests.filter(test => test.state === 'failed').map(test => <span key={test.id}>
        <strong>{test.name}</strong>
        {browserProblem(test).browserChecks?.map(({ expected, observed }, index) => <span key={index}>Expected {expected} Observed {observed}</span>)}
      </span>)}
      {problems.map(problem => <span key={problem.key}><strong>{problem.title}</strong><span>{problem.codeSummary}</span></span>)}
    </span>
  </span>;
}

const VISIBLE_REQUIREMENT_GROUPS = 5;

function RequirementCard({ title, source, status, children }: { title: string; source?: ReactNode; status?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className="pc-requirement-card">
    <div className="pc-requirement-card-heading">
      <button type="button" className="pc-requirement-disclosure" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon icon={ChevronRight} /><span>{title}</span>
      </button>
      {source}
    </div>
    <div id={id} className="pc-requirement-group-body" hidden={!open}>{status}{children}</div>
  </div>;
}

export function RequirementsSection({ projectId, requirements, documents, analysisMap, findings, reviewStatusKey, tests = [], problems = [], onChanged }: {
  projectId: string; requirements: Requirement[]; documents: Artifact[];
  analysisMap?: ReviewAnalysisMap | null; findings?: Finding[]; reviewStatusKey?: string;
  /** The latest full check's browser tests, to say which ones checked a requirement. */
  tests?: AutoTestEntry[]; problems?: CheckProblem[]; onChanged(): void;
}) {
  const [candidates, setCandidates] = useState<RequirementCandidate[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [candidateRevision, refreshCandidates] = useState(0);
  const sourceKey = documents.map(document => `${document.id}:${document.contentHash}`).sort().join(',');

  useEffect(() => {
    if (typeof api.listRequirementCandidates !== 'function') return;
    let active = true;
    api.listRequirementCandidates(projectId).then(rows => { if (active) setCandidates(rows); }).catch(() => undefined);
    return () => { active = false; };
  }, [projectId, sourceKey, candidateRevision, reviewStatusKey]);

  const { groups, unmatched, hasBasis, hasPrimary, sourceByRequirementId } = useMemo(
    () => groupProjectRequirements(documents, candidates, requirements, analysisMap, findings),
    [documents, candidates, requirements, analysisMap, findings],
  );

  const run = async (key: string, work: () => Promise<string | null>, fallback: string) => {
    setBusy(key);
    setMessage(null);
    try { setMessage(await work()); onChanged(); refreshCandidates(revision => revision + 1); }
    catch (cause) { setMessage(userFacingError(cause, fallback)); }
    finally { setBusy(null); }
  };

  const find = () => run('find', async () => {
    const failed = await findRequirements(projectId, documents);
    return failed ? `Requirements could not be read from ${failed} of ${documents.length} documents.` : null;
  }, 'Requirements could not be read from the documents. Try again.');
  const save = (value: Draft) => run(`save:${value.id}`, async () => {
    await api.updateRequirement(projectId, value.id, { title: value.title.trim(), description: value.description.trim() });
    setDraft(null);
    return null;
  }, 'The requirement could not be saved. Try again.');
  const remove = (requirement: Requirement) => run(`remove:${requirement.id}`, async () => {
    await api.deleteRequirement(projectId, requirement.id);
    setConfirming(null);
    return `${requirement.title} was removed.`;
  }, 'The requirement could not be removed. Try again.');

  const linked = linkRequirementTests(groups, sourceByRequirementId, tests);
  const problemsByRequirement = new Map<string, CheckProblem[]>();
  for (const problem of problems) {
    if (!problem.requirementRef || problem.citationWarning) continue;
    const siblings = problemsByRequirement.get(problem.requirementRef) ?? [];
    siblings.push(problem);
    problemsByRequirement.set(problem.requirementRef, siblings);
  }
  const failedItems = new Set([...linked.byItem].filter(([, rows]) => requirementState(rows) === 'Not met').map(([key]) => key));
  for (const requirement of requirements) if (problemsByRequirement.has(requirement.id)) failedItems.add(requirement.id);
  const failed = failedItems.size + [...linked.unmatched.values()].filter(rows => requirementState(rows) === 'Not met').length;
  const heading = failed ? `Requirements · ${failed} not met` : 'Requirements';
  const renderSource = (source: SourceLocator, header = false) => <RequirementSourceLink source={source} header={header}
    artifact={documents.find(document => document.id === source.artifactId)} onError={setMessage} />;

  const renderRequirement = (requirement: Requirement) => {
    if (draft?.id === requirement.id) {
      return (
        <li key={requirement.id} className="pc-manage-edit">
          <form onSubmit={event => { event.preventDefault(); if (draft.title.trim()) void save(draft); }}>
            <label className="ck-visually-hidden" htmlFor={`req-title-${requirement.id}`}>Requirement</label>
            <input id={`req-title-${requirement.id}`} value={draft.title} maxLength={240} autoFocus onChange={event => setDraft({ ...draft, title: event.target.value })} />
            <label className="ck-visually-hidden" htmlFor={`req-text-${requirement.id}`}>Details</label>
            <textarea id={`req-text-${requirement.id}`} rows={3} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} />
            <span className="pc-confirm">
              <button type="submit" className="ck-button is-small is-primary" disabled={!draft.title.trim() || !!busy}>Save</button>
              <button type="button" className="ck-button is-small" onClick={() => setDraft(null)}>Cancel</button>
            </span>
          </form>
        </li>
      );
    }
    const source = sourceByRequirementId.get(requirement.id);
    return (
      <li key={requirement.id} className="pc-requirement-subitem">
        <div className="pc-requirement-entry">
          <strong>{requirement.title}</strong>
          <RequirementStatus tests={linked.byItem.get(requirement.id)} problems={problemsByRequirement.get(requirement.id)} />
          {requirement.description && <p>{requirement.description}</p>}
          {source && renderSource(source)}
        </div>
        {confirming === requirement.id ? (
          <span className="pc-confirm">
            <button type="button" className="ck-link is-danger" disabled={!!busy} onClick={() => void remove(requirement)}>Remove</button>
            <button type="button" className="ck-link" onClick={() => setConfirming(null)}>Keep</button>
          </span>
        ) : <>
          <button type="button" className="pc-unpin" onClick={() => { setConfirming(null); setDraft({ id: requirement.id, title: requirement.title, description: requirement.description }); }} aria-label={`Edit ${requirement.title}`} title="Edit"><Icon icon={Pencil} /></button>
          <button type="button" className="pc-unpin" onClick={() => { setDraft(null); setConfirming(requirement.id); }} aria-label={`Remove ${requirement.title}`} title="Remove"><Icon icon={Trash2} /></button>
        </>}
      </li>
    );
  };

  const renderGroup = (group: RequirementGroup, fromCode = false) => (
    <RequirementCard key={group.key} title={group.title} source={group.source && renderSource(group.source, true)}
      status={linked.byItem.has(`group:${group.key}`) ? <RequirementStatus tests={linked.byItem.get(`group:${group.key}`)} /> : undefined}>
        {(group.requirements.length > 0 || group.candidates.length > 0) && <ul>
          {group.requirements.map(renderRequirement)}
          {group.candidates.map(candidate => (
            <li key={candidate.id} className="pc-requirement-subitem">
              <div className="pc-requirement-entry">
                <strong>{candidate.title}</strong>
                <RequirementStatus tests={linked.byItem.get(candidate.id)} />
                {candidate.statement !== candidate.title && <p>{candidate.statement}</p>}
                {renderSource(candidate.sourceLocator)}
              </div>
            </li>
          ))}
        </ul>}
        {[
          { label: fromCode ? 'Detected in the saved code review' : 'Linked implementation', operations: group.implementation },
          { label: 'Possible implementation · name match', operations: group.possibleImplementation ?? [] },
        ].map(({ label, operations }) => operations.length > 0 && <div className="pc-requirement-groups" key={label}>
          <p className="pc-requirement-code-label">{label}</p>
          <ul>{operations.map(operation => <li key={operation.id} className="pc-requirement-subitem">
            <div className="pc-requirement-entry">
              <span>{featureDisplayName(operation.label)}</span>
              {operation.entryPoints.map(point => <p key={`${point.artifactId}:${point.lineNumber}`} className="pc-req-source" title={point.filePath}>{compactRequirementPath(point.filePath)}:{point.lineNumber}</p>)}
            </div>
          </li>)}</ul>
        </div>)}
    </RequirementCard>
  );

  return (
    <section aria-label="Requirements" className="pc-manage">
      <div className="pc-requirements-heading">
        <h3>{heading}</h3>
        {documents.length > 0 && <button type="button" className="ck-link pc-detect-requirements" disabled={!!busy} onClick={() => void find()}>
          {busy === 'find' ? 'Detecting…' : 'Detect Requirements'}<Icon icon={busy === 'find' ? LoaderCircle : ScanSearch} className={busy === 'find' ? 'ci-spin' : undefined} />
        </button>}
      </div>
      {message && <p className="pc-empty pc-manage-note" role="status">{message}</p>}
      {groups.length > 0 && <div className="pc-requirement-groups">
        {groups.slice(0, VISIBLE_REQUIREMENT_GROUPS).map(group => renderGroup(group))}
        {groups.length > VISIBLE_REQUIREMENT_GROUPS && <details className="pc-requirement-group pc-requirement-more">
          <summary><Icon icon={ChevronRight} /><span>More requirement groups · {groups.length - VISIBLE_REQUIREMENT_GROUPS}</span></summary>
          <div className="pc-requirement-groups">{groups.slice(VISIBLE_REQUIREMENT_GROUPS).map(group => renderGroup(group))}</div>
        </details>}
      </div>}
      {linked.unmatched.size > 0 && <>
        <p className="pc-empty pc-manage-note">Browser results without a matching requirement</p>
        <ul>
          {[...linked.unmatched].map(([ref, rows]) => (
            <li key={ref} className="pc-requirement-subitem"><div className="pc-requirement-entry">
              <strong>{/^req-\d+$/.test(ref) ? ref.toUpperCase() : rows[0].requirementRef}</strong>
              <RequirementStatus tests={rows} />
            </div></li>
          ))}
        </ul>
      </>}
      {unmatched.length > 0 && <details className="pc-requirement-group pc-requirement-more">
        <summary><Icon icon={ChevronRight} /><span>{hasBasis ? 'Possibly undocumented' : 'Code features awaiting comparison'} · {unmatched.length}</span></summary>
        <div className="pc-requirement-groups">
          {hasBasis && <p className="pc-req-source">No match was found among the requirements read from {hasPrimary ? 'the requirements files' : 'the project documents'}.</p>}
          {unmatched.map(group => renderGroup(group, true))}
        </div>
      </details>}
      {!groups.length && !linked.unmatched.size && (
        <p className="pc-empty">{documents.length ? 'No requirements detected in your documents.' : 'No requirements documents yet. Add a document from the message box.'}</p>
      )}
    </section>
  );
}
