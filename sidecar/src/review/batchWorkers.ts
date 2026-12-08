import type { AssessmentBatch } from './assessmentBatches.js';
import { reviewProviderPause } from './providerPause.js';
import { ReviewCancelledError } from './retry.js';

export const PARALLEL_REVIEW_WORKERS = 3;

/** A run owns the local Code Review slot until every admitted operation settles. */
export class CodeReviewQueue {
  private active = false;
  private readonly pausedOwners = new Set<string>();
  private readonly waiting: Array<{ owner: string; resume: boolean; start: () => void }> = [];

  restorePause(owner: string): void {
    this.pausedOwners.add(owner);
  }

  run<T>(options: {
    owner: string;
    resume: boolean;
    signal: AbortSignal;
    operation: () => Promise<T>;
    providerPaused: (value: T) => boolean;
    providerResumed: (value: T) => boolean;
  }): Promise<T> {
    return new Promise((resolve, reject) => {
      if (options.signal.aborted) return reject(new ReviewCancelledError());
      const abort = () => {
        const index = this.waiting.indexOf(entry);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new ReviewCancelledError());
      };
      const entry = { owner: options.owner, resume: options.resume, start: () => {
        options.signal.removeEventListener('abort', abort);
        void (async () => {
          try {
            const result = await options.operation();
            if (options.providerPaused(result)) this.pausedOwners.add(options.owner);
            else if (options.resume && options.providerResumed(result)) this.pausedOwners.delete(options.owner);
            resolve(result);
          } catch (error) {
            reject(error);
          } finally {
            this.active = false;
            this.advance();
          }
        })();
      } };
      options.signal.addEventListener('abort', abort, { once: true });
      this.waiting.push(entry);
      this.advance();
    });
  }

  private advance(): void {
    if (this.active) return;
    const index = this.waiting.findIndex(entry => !this.pausedOwners.has(entry.owner) || entry.resume);
    if (index < 0) return;
    const [next] = this.waiting.splice(index, 1);
    this.active = true;
    next.start();
  }
}

/** Stop admission after the first fatal error and wait for all admitted batches. */
export async function runBatchWorkers<T>(
  batches: readonly T[], limit: number, signal: AbortSignal,
  operation: (batch: T, index: number, worker: number, stop: (error: unknown) => void, checkAdmission: () => void) => Promise<void>,
): Promise<{ stopped: boolean; error?: unknown }> {
  let next = 0;
  let stopped = false;
  let failure: unknown;
  const stop = (error: unknown) => {
    if (stopped && (!reviewProviderPause(error) || reviewProviderPause(failure))) return;
    stopped = true;
    failure = error;
  };
  const checkAdmission = () => {
    if (signal.aborted) throw new ReviewCancelledError();
    if (stopped) throw failure;
  };
  await Promise.all(Array.from({ length: Math.min(limit, batches.length) }, async (_, slot) => {
    while (!stopped && !signal.aborted && next < batches.length) {
      const index = next++;
      try { await operation(batches[index], index, slot + 1, stop, checkAdmission); }
      catch (error) { stop(error); }
    }
  }));
  return signal.aborted ? { stopped: true, error: new ReviewCancelledError() } : { stopped, error: failure };
}

export function assessmentBatchName(batch: AssessmentBatch, phase: 'documents' | 'behaviors' | 'environment'): string {
  const file = batch.sources[0]?.artifact.filePath.split(/[/\\]/).at(-1)?.replace(/\.[^.]+$/, '');
  const focus = batch.features[0]?.label || file || '';
  const words = focus.replace(/([a-z\d])([A-Z])/g, '$1 $2').match(/[\p{L}\p{N}]+/gu) ?? [];
  const shortName = words.slice(0, 4).map(word => word.length > 24 ? `${word.slice(0, 23)}…` : word);
  if (shortName.length > 1) return shortName.join(' ');
  if (shortName.length === 1) return `${shortName[0]} ${phase === 'documents' ? 'document' : 'review'}`;
  return phase === 'documents' ? 'Document review' : phase === 'environment' ? 'Source sweep' : 'Code behavior';
}
