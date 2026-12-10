/**
 * A Check is everything Centinel did after one press of Start (DESIGN.md §3).
 * It is a thin, device-local index over existing records: the project, one Review
 * and one Auto test session. Results always come from those saved records.
 */
export type CheckMode = 'both' | 'code' | 'browser';
export const CHECK_MODES: Array<{ value: CheckMode; label: string }> = [
  { value: 'both', label: 'Code and browser' },
  { value: 'code', label: 'Code' },
  { value: 'browser', label: 'Browser' },
];

export type CheckPhase = 'preparing' | 'running' | 'done' | 'failed';

export type CheckPrepStep = 'project' | 'documents' | 'github' | 'readiness' | 'review' | 'browser';

export type CheckRecord = {
  id: string;
  createdAt: string;
  updatedAt: string;
  projectId?: string;
  projectName: string;
  title?: string;
  referenceCheckIds?: string[];
  sourceArtifactIds?: string[];
  folder?: string;
  githubUrl?: string;
  documents: string[];
  focus: string;
  mode: CheckMode;
  requestedMode?: CheckMode;
  phase: CheckPhase;
  prepStep?: CheckPrepStep;
  readiness?: import('./readiness').CheckReadiness;
  reviewId?: string;
  autoTestId?: string;
  /** Plain-language notes about parts that could not run, shown on Live and Result. */
  notes: string[];
  error?: string;
  /** Cached for compact displays; Result recomputes from saved records. */
  problemCount?: number;
  coverageIncomplete?: boolean;
  highProblemCount?: number;
  problemRisk?: import('../riskPolicy').RiskLevel;
  finishedAt?: string;
  viewedAt?: string;
};

export type CheckDocument = { name: string; base64: string; saved?: { projectId: string; artifactId: string } };

export type StartCheckInput = {
  startupPermission?: import('./projectPrefs').PermissionMode;
  sourceArtifactIds?: string[];
  /** The test focus for the browser tests; it steers planning and never removes the fixed tests. */
  browserRequest?: string;
  referenceCheckIds?: string[];
  projectId?: string;
  folder?: string;
  githubUrl?: string;
  documents: CheckDocument[];
  focus: string;
  mode: CheckMode;
};
