/**
 * Why a call to a scrobbling service failed:
 * - `auth`: credentials are bad or revoked; stop and ask the user to reconnect.
 * - `retry`: network, rate limit or server trouble; keep the data and try later.
 * - `rejected`: the service refused this payload; retrying won't help.
 */
export type FailureKind = 'auth' | 'retry' | 'rejected';

export class ServiceError extends Error {
  constructor(public kind: FailureKind, message: string) {
    super(message);
    this.name = 'ServiceError';
  }
}

export function failureOf(e: unknown): ServiceError {
  if (e instanceof ServiceError) return e;
  // fetch() throws TypeError on network failure; anything unexpected is retried.
  return new ServiceError('retry', e instanceof Error ? e.message : String(e));
}

export function kindForStatus(status: number): FailureKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status >= 500) return 'retry';
  return 'rejected';
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
