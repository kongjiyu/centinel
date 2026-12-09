import { Check, Copy, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { openExternalUrl } from '../utils/openExternalUrl';

type Props = {
  userCode: string;
  verificationUri: string;
};

/**
 * GitHub device flow: installed apps carry no client secret, so the person
 * enters this one-time code on GitHub's own device page.
 */
export function GitHubDeviceCode({ userCode, verificationUri }: Props) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(userCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="github-device-code" role="group" aria-labelledby="github-device-code-label">
      <p id="github-device-code-label" className="github-device-code-label">Enter this code on GitHub</p>
      <div className="github-device-code-row">
        <output className="github-device-code-value" aria-live="polite">{userCode}</output>
        <button type="button" className="btn-secondary" onClick={() => void copy()} aria-label={copied ? 'Code copied' : 'Copy code'}>
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />} {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn-secondary" onClick={() => void openExternalUrl(verificationUri)}>
          <ExternalLink size={15} aria-hidden="true" /> Open GitHub
        </button>
      </div>
      <p className="github-device-code-help">Centinel connects as soon as you approve access on GitHub. The code works for 15 minutes.</p>
    </div>
  );
}
