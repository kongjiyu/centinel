import type { ReviewLiveView } from '../../check/live';

export function CodeReviewFile({ path }: { path: string }) {
  const parts = path.replace(/^[a-z]:[\\/]/i, '').split(/[\\/]+/).filter(Boolean);
  const shortened = parts.length > 4;
  return (
    <span className="ck-review-file" title={shortened ? path : undefined}>
      <span className="ck-mono">{shortened ? `.../${parts.slice(-2).join('/')}` : path}</span>
    </span>
  );
}

export function CodeReviewWorkers({ workers }: { workers: ReviewLiveView['workers'] }) {
  if (!workers.length) return null;
  return <ul className="ck-review-workers" role="list" aria-label="Active Code Review workers">
    {workers.map(worker => <li className="ck-review-worker" key={worker.worker}>
      <span className="ck-review-worker-name">Worker {worker.worker} · {worker.batchName}</span>
      {worker.filePath && <CodeReviewFile path={worker.filePath} key={`${worker.batchId}:${worker.filePath}`} />}
    </li>)}
  </ul>;
}
