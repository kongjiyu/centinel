import type { ReadinessStatus } from './types.js';

type MissingSource = 'requirements' | 'design' | 'standards';
export type CheckReadiness = { state: 'checking' } | {
  state: 'completed' | 'unavailable' | 'paused';
  missing: MissingSource[];
};

export async function waitForCheckReadiness(
  projectId: string,
  start: () => Promise<ReadinessStatus>,
  refresh: () => Promise<ReadinessStatus>,
  signal?: AbortSignal,
): Promise<Exclude<CheckReadiness, { state: 'checking' }>> {
  const deadline = Date.now() + 21 * 60_000; // The coordinator allows up to 20 minutes per assessment.
  signal?.throwIfAborted();
  let current = await start();
  while (current.status === 'queued' || current.status === 'running') {
    signal?.throwIfAborted();
    if (current.projectId !== projectId || Date.now() >= deadline) throw new Error('Readiness could not finish before this check.');
    await new Promise(resolve => setTimeout(resolve, 2000));
    signal?.throwIfAborted();
    current = await refresh();
  }
  signal?.throwIfAborted();
  if (current.projectId !== projectId) throw new Error('The readiness assessment belongs to another project.');
  if (current.status === 'paused') return { state: 'paused', missing: [] };
  const snapshot = current.status === 'completed' && !current.stale && current.snapshot?.projectId === projectId ? current.snapshot : null;
  if (!snapshot) return { state: 'unavailable', missing: [] };
  const missing = (['requirements', 'design', 'standards'] as const).filter(id =>
    snapshot.categories.some(category => category.id === id && category.state === 'missing'
      && snapshot.findings.some(gap => gap.category === id && category.gapIds.includes(gap.id))));
  return { state: 'completed', missing };
}
