import type { GovernanceResult } from '../../types';

function sourceLabel(path: string) {
  return path.replace(/^uploads\/[0-9a-f-]{36}-/i, '');
}

export function ArtifactGovernance({ governance }: { governance?: GovernanceResult }) {
  if (!governance) return null;
  return <section className="ck-group ck-governance" aria-label="Document-related concerns">
    <h3>Document-related concerns</h3>
    {!governance.scopeComplete && <p>Some selected sources could not be fully checked for document evidence.</p>}
    {governance.categories.map(category => <section key={category.kind}>
      <h4>{category.kind === 'standards' ? 'Coding standards' : 'Design documentation'}</h4>
      <p>{category.presence === 'provided' ? 'Provided' : category.presence === 'missing' ? 'Missing from selected sources' : 'Could not verify'}
        {category.kind === 'design' && category.presence === 'provided' && (category.quality === 'clear' ? ' · Specific and clear for the assessed items' : category.quality === 'unclear' ? ' · Needs clarification' : ' · Clarity unchecked')}</p>
      {category.items.map((item, index) => <details key={item.document.artifactId + '-' + index} className="ck-about">
        <summary>{item.verdict === 'deviates' ? 'Deviates' : item.verdict === 'conforms' ? 'Conforms' : 'Unchecked'} · {sourceLabel(item.document.path)}:{item.document.line}</summary>
        <p>{item.document.excerpt}</p>
        {item.code && <p><strong>{sourceLabel(item.code.path)}:{item.code.line}</strong> <code>{item.code.excerpt}</code></p>}
      </details>)}
    </section>)}
  </section>;
}
