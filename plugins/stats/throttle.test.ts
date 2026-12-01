import { describe, it, expect } from 'vitest';
import { createThrottle, AbortedError } from './throttle';

function fakeClock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => { sleeps.push(ms); t += ms; },
    advance: (ms: number) => { t += ms; },
    sleeps,
  };
}

describe('createThrottle', () => {
  it('spaces call starts by the gap and runs them in order', async () => {
    const c = fakeClock();
    const th = createThrottle(200, c);
    const starts: number[] = [];
    const job = (i: number) => async () => { starts.push(c.now()); return i; };
    const out = await Promise.all([th.run(job(1)), th.run(job(2)), th.run(job(3))]);
    expect(out).toEqual([1, 2, 3]);
    expect(starts).toEqual([0, 200, 400]);
  });

  it('does not wait when the gap already passed', async () => {
    const c = fakeClock();
    const th = createThrottle(200, c);
    await th.run(async () => 1);
    c.advance(500);
    await th.run(async () => 2);
    expect(c.sleeps).toEqual([]);
  });

  it('keeps going after a failed call', async () => {
    const c = fakeClock();
    const th = createThrottle(100, c);
    await expect(th.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(th.run(async () => 'ok')).resolves.toBe('ok');
  });

  it('waits for the window to be visible before each call', async () => {
    const c = fakeClock();
    let release!: () => void;
    const visible = new Promise<void>(r => { release = r; });
    let ran = false;
    const th = createThrottle(100, { ...c, whenVisible: () => visible });
    const p = th.run(async () => { ran = true; });
    await Promise.resolve();
    expect(ran).toBe(false);
    release();
    await p;
    expect(ran).toBe(true);
  });

  it('rejects aborted calls without running them', async () => {
    const c = fakeClock();
    const th = createThrottle(100, c);
    const ctl = new AbortController();
    ctl.abort();
    let ran = false;
    await expect(th.run(async () => { ran = true; }, ctl.signal)).rejects.toBeInstanceOf(AbortedError);
    expect(ran).toBe(false);
  });
});
