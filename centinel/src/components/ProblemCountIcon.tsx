import { Check, Info, OctagonAlert, TriangleAlert } from 'lucide-react';
import type { CheckRecord } from '../check/types';
import { Icon } from './Icon';
import './ProblemCountIcon.css';

type Summary = Pick<CheckRecord, 'problemCount' | 'problemRisk' | 'highProblemCount'> & { coverageIncomplete?: boolean };

export function problemCountTone(summary: Summary) {
  // No problems but parts not checked is never shown as a clean tick (alpha finding A-6).
  if (!summary.problemCount) return summary.coverageIncomplete ? 'incomplete' : 'none';
  return summary.problemRisk === 'critical' || (summary.highProblemCount ?? 0) > 3 ? 'critical'
    : summary.problemRisk ?? 'unknown';
}

export function ProblemCountIcon({ summary }: { summary: Summary }) {
  const tone = problemCountTone(summary);
  const icon = tone === 'none' ? Check : tone === 'incomplete' ? TriangleAlert : tone === 'critical' ? OctagonAlert : tone === 'low' ? Info : TriangleAlert;
  return <Icon icon={icon} shape={icon === TriangleAlert ? 'triangle' : undefined} className={`problem-count-tone is-${tone}`} />;
}
