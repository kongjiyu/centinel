import { TriangleAlert } from 'lucide-react';
import type { FindingCitationWarning } from '../../check/result';
import { Icon } from '../../components/Icon';

const warnings = {
  main_quote: {
    title: 'Source reference needs verification',
    detail: 'Centinel could not confirm the exact location in the saved code.',
  },
  supporting_quote: {
    title: 'Supporting references need verification',
    detail: 'Centinel could not confirm every supporting reference in the saved code.',
  },
  support_unverified: {
    title: 'Finding needs verification',
    detail: 'The review could not confirm that the cited code supports this finding.',
  },
};

export function FindingCitationNotice({ warning }: { warning: FindingCitationWarning }) {
  const { title, detail } = warnings[warning.reason];
  const { closestMatch, supportingReferences } = warning;
  return <div className="ck-citation-notice">
    <p className="ci-pair ck-citation-warning"><Icon icon={TriangleAlert} shape="triangle" /><strong>{title}</strong></p>
    <p>{detail}{closestMatch && <> Closest match <code>{closestMatch.filePath}:{closestMatch.lineNumber}</code>.</>}</p>
    {supportingReferences.length > 0 && <>
      <p><strong>Verified supporting references</strong></p>
      <ul aria-label="Verified supporting references">
        {supportingReferences.map(({ filePath, lineNumber }) => (
          <li key={JSON.stringify([filePath, lineNumber])}><code>{filePath}:{lineNumber}</code></li>
        ))}
      </ul>
    </>}
  </div>;
}
