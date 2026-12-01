import { describe, it, expect } from 'vitest';
import { emptyQueue, enqueue, takeBatch, ack, failRetry, dueIn, backoffMs, reviveQueue, BACKOFF_MAX_MS, PendingScrobble } from './queue';

const item = (key: string): PendingScrobble => ({ key, artist: 'A', track: 'T', album: '', durationSec: 100, timestamp: 1, source: 'navidrome', trackId: 'x' });

describe('scrobble queue', () => {
  it('drops the oldest beyond the bound and ignores duplicates', () => {
    let q = emptyQueue();
    for (const k of ['a', 'b', 'c']) q = enqueue(q, item(k), 2).queue;
    expect(q.items.map(i => i.key)).toEqual(['b', 'c']);
    expect(enqueue(q, item('c')).queue).toBe(q);
  });

  it('batches oldest first and acks', () => {
    let q = emptyQueue();
    for (let i = 0; i < 60; i++) q = enqueue(q, item(`k${i}`)).queue;
    const b = takeBatch(q);
    expect(b).toHaveLength(50);
    expect(b[0].key).toBe('k0');
    q = ack(failRetry(q, 0), b.map(x => x.key));
    expect(q.items).toHaveLength(10);
    expect(q.attempts).toBe(0);
    expect(dueIn(q, 0)).toBe(0);
  });

  it('backs off exponentially up to a cap', () => {
    expect([1, 2, 3].map(backoffMs)).toEqual([30_000, 60_000, 120_000]);
    expect(backoffMs(20)).toBe(BACKOFF_MAX_MS);
    let q = enqueue(emptyQueue(), item('a')).queue;
    q = failRetry(q, 1000);
    expect(dueIn(q, 1000)).toBe(30_000);
    expect(dueIn(emptyQueue(), 0)).toBeNull();
  });

  it('revives junk safely', () => {
    expect(reviveQueue(null).items).toEqual([]);
    expect(reviveQueue({ items: [{ nope: 1 }, item('a')] }).items.map(i => i.key)).toEqual(['a']);
  });
});
