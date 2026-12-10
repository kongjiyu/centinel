import { waitForCheckReadiness, type CheckReadiness } from '../../../sidecar/src/readiness/beforeCheck';
import type { api } from '../api/client';

export type { CheckReadiness };
export const checkingSources = 'Checking project sources for requirements, design, and coding standards';
export const missingStandardsGap = 'Coding standards are missing from the reviewed sources. Add the project’s coding standards to check the code against them.';

const missingSourceGaps = {
  requirements: 'Requirements are missing from the project sources. Add requirements to check the intended behavior.',
  design: 'Design documentation is missing from the project sources. Add it to check the intended design.',
  standards: missingStandardsGap,
};

export function readinessGaps(readiness?: CheckReadiness) {
  return readiness?.state === 'completed'
    ? Object.entries(missingSourceGaps).filter(([category]) => readiness.missing.some(id => id === category)).map(([, gap]) => gap)
    : [];
}

export function readinessAction(readiness: CheckReadiness) {
  if (readiness.state === 'checking') return checkingSources;
  return readiness.state === 'completed' ? 'Checked project sources' : readiness.state === 'paused'
    ? 'Paused while checking project sources' : 'Could not finish checking project sources';
}

export function assessCheckReadiness(client: Pick<typeof api, 'getProjectReadiness' | 'startCheckReadiness'>, projectId: string, signal?: AbortSignal) {
  const owner = sessionStorage.getItem('centinel:supabase-user-id');
  const confirmOwner = () => {
    if (sessionStorage.getItem('centinel:supabase-user-id') !== owner) throw new Error('The signed-in account changed. Start the check again.');
  };
  return waitForCheckReadiness(projectId, () => client.startCheckReadiness(projectId), () => {
    confirmOwner();
    return client.getProjectReadiness(projectId);
  }, signal).then(result => {
    confirmOwner();
    return result;
  });
}

export function requireUnpausedReadiness(readiness: CheckReadiness) {
  if (readiness.state === 'paused') throw new Error('The assessment is paused. Restore provider access before starting a new check.');
}
