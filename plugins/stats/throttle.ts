// Request pacing for the scrobble services. Last.fm asks for at most five
// requests a second per key; ListenBrainz rate-limits per token. One throttle
// per service spaces calls by a minimum gap and runs them one at a time, and
// waits while the window is hidden so nothing is fetched off-screen.
// Clock, sleep and visibility are injected so tests run without timers.

export interface ThrottleDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Resolves when the window is visible (immediately if it already is). */
  whenVisible?: () => Promise<void>;
}

export interface Throttle {
  /** Runs `fn` after the previous call has finished and at least `gapMs` after it started. */
  run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

export class AbortedError extends Error {
  constructor() { super('Aborted'); this.name = 'AbortedError'; }
}

export const isAborted = (e: unknown) => e instanceof AbortedError || (e instanceof Error && e.name === 'AbortError');

export function createThrottle(gapMs: number, deps: ThrottleDeps): Throttle {
  let tail: Promise<unknown> = Promise.resolve();
  let lastStart = -Infinity;
  return {
    run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      const go = async (): Promise<T> => {
        if (signal?.aborted) throw new AbortedError();
        if (deps.whenVisible) await deps.whenVisible();
        const wait = lastStart + gapMs - deps.now();
        if (wait > 0) await deps.sleep(wait);
        if (signal?.aborted) throw new AbortedError();
        lastStart = deps.now();
        return fn();
      };
      const p = tail.then(go, go);
      tail = p.catch(() => {});
      return p;
    },
  };
}

/** Last.fm: ≤ 5 req/s. 220 ms keeps a margin. */
export const LASTFM_GAP_MS = 220;
/** ListenBrainz: modest pacing; it also answers 429 with a reset hint. */
export const LB_GAP_MS = 250;
