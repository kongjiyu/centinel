import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { CheckRecord } from '../../check/types';
import type { CheckResultApproval } from '../../check/resultApproval';

export function ResultApproval({ check, updatedAt }: { check: CheckRecord; updatedAt?: string }) {
  if (typeof api.checkResultApproval !== 'function' || !check.projectId || check.phase !== 'done' || (!check.reviewId && !check.autoTestId)) return null;
  return <SavedResultApproval key={check.id} check={check} updatedAt={updatedAt} />;
}

function SavedResultApproval({ check, updatedAt }: { check: CheckRecord; updatedAt?: string }) {
  const { projectId, id, reviewId, autoTestId, approvalRequired } = check;
  const mode = check.requestedMode ?? check.mode;
  const [result, setResult] = useState<CheckResultApproval>();
  const [choice, setChoice] = useState<'accepted' | 'rejected'>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setChoice(undefined);
    setReason('');
    setOpening(false);
    setError('');
    const target = { mode, reviewId, autoTestId };
    void api.checkResultApproval(projectId!, id, target).then(async saved => {
      if (!active) return;
      if (saved.eligible && saved.owner && !saved.approval && saved.revision && approvalRequired) {
        saved = await api.checkResultApproval(projectId!, id, target, { kind: 'request', revision: saved.revision });
      }
      if (active) setResult(saved);
    }).catch(() => { if (active) setError('Result approval could not be loaded.'); });
    return () => { active = false; };
  }, [projectId, id, reviewId, autoTestId, mode, approvalRequired, updatedAt, reload]);

  async function save(kind: 'request' | 'decide') {
    if (!result?.revision || (kind === 'decide' && (!choice || (choice === 'rejected' && !reason.trim())))) return;
    setBusy(true);
    setError('');
    try {
      const saved = await api.checkResultApproval(projectId!, id, { mode, reviewId, autoTestId }, {
        revision: result.revision, kind, ...(kind === 'decide' ? { decision: choice, reason, automatic: false } : {}),
      });
      setResult(saved);
      if (kind === 'decide') setOpening(false);
    } catch {
      setError('The decision could not be saved. Refresh approval before trying again.');
    } finally {
      setBusy(false);
    }
  }

  if (!result?.eligible && !error && !approvalRequired) return null;
  const approval = result?.approval;
  const status = approval?.decision === 'accepted' ? 'Accepted' : approval?.decision === 'rejected' ? 'Rejected' : approval ? 'Approval required' : '';
  return <section className="ck-group ck-result-approval" aria-label="Result approval">
    <h3>Result approval</h3>
    {result?.eligible === false && <p>This Check has no eligible saved result for approval.</p>}
    {status && <p role="status"><strong>{status}</strong></p>}
    {approval?.at && <p>Recorded {new Date(approval.at).toLocaleString()}{approval.actor ? ' by the project owner' : ''}.</p>}
    {approval?.reason && <p>{approval.reason}</p>}
    {result?.owner && !approval && <button className="ck-button" type="button" disabled={busy} onClick={() => void save('request')}>Require result approval</button>}
    {result?.owner && approval && !approval.decision && !opening && <button className="ck-button" type="button" onClick={() => setOpening(true)}>Review decision</button>}
    {opening && approval && !approval.decision && <form onSubmit={event => { event.preventDefault(); void save('decide'); }}>
      <fieldset disabled={busy}>
        <legend>Decide on this Check result</legend>
        <p>Choose explicitly. This decision applies to the saved {mode === 'both' ? 'Code and browser' : mode === 'code' ? 'Code' : 'Browser'} result.</p>
        <label><input type="radio" name="result-decision" checked={choice === 'accepted'} onChange={() => setChoice('accepted')} /> Accept result</label>
        <label><input type="radio" name="result-decision" checked={choice === 'rejected'} onChange={() => setChoice('rejected')} /> Reject result</label>
        <label>{choice === 'rejected' ? 'Reason for rejection' : 'Reason (optional)'}
          <textarea maxLength={2000} rows={2} value={reason} onChange={event => setReason(event.currentTarget.value)} required={choice === 'rejected'} />
        </label>
        <div className="ck-actions-row">
          <button type="button" className="ck-button" onClick={() => { setOpening(false); setChoice(undefined); setReason(''); }}>Cancel</button>
          <button type="submit" className="ck-button is-primary" disabled={!choice || (choice === 'rejected' && !reason.trim())}>Record decision</button>
        </div>
      </fieldset>
    </form>}
    {error && <><p role="alert">{error}</p><button className="ck-button" type="button" onClick={() => setReload(value => value + 1)}>Refresh approval</button></>}
  </section>;
}
