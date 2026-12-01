import { describe, it, expect, beforeEach } from 'vitest';
import { ScrobblerEngine, EngineDeps, SECRET_LB, SECRET_LASTFM } from './engine';
import { PlayMeta } from './timing';
import { MAX_QUEUE } from './queue';

const meta = (id: string, durationSec = 200, source: 'navidrome' | 'spotify' = 'navidrome'): PlayMeta =>
  ({ trackId: id, title: `T${id}`, artist: 'Artist', album: 'Album', durationSec, source });

interface Call { url: string; method: string; body: any; headers: Record<string, string> }

function setup(opts: { lb?: boolean; lastfm?: boolean } = {}) {
  let now = 1_700_000_000_000;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextId = 1;
  const store = new Map<string, unknown>();
  const secrets = new Map<string, unknown>();
  if (opts.lb) secrets.set(SECRET_LB, { token: 'lb-token', user: 'max' });
  if (opts.lastfm) secrets.set(SECRET_LASTFM, { apiKey: 'a'.repeat(32), secret: 'b'.repeat(32), sessionKey: 'sk', user: 'maxfm' });
  const calls: Call[] = [];
  let offline = false;
  let lbStatus = 200;
  let lfmBody: any = null;
  let hidden = false;
  const hiddenSubs = new Set<(h: boolean) => void>();

  const deps: EngineDeps = {
    storage: {
      get: <T,>(k: string) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) as T : null),
      set: (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); },
      remove: k => { store.delete(k); },
    },
    secrets: {
      load: async <T,>(n: string) => (secrets.get(n) as T) ?? null,
      save: async (n, v) => { secrets.set(n, v); },
      clear: async n => { secrets.delete(n); },
    },
    fetch: async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const raw = init?.body as string | undefined;
      const body = raw ? (url.includes('listenbrainz') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))) : null;
      calls.push({ url, method: init?.method ?? 'GET', body, headers });
      if (offline) throw new TypeError('NetworkError');
      if (url.includes('listenbrainz')) {
        if (url.endsWith('/validate-token')) return new Response(JSON.stringify({ valid: headers.Authorization === 'Token good', user_name: 'max' }), { status: 200 });
        return new Response(JSON.stringify(lbStatus === 200 ? { status: 'ok' } : { error: 'nope' }), { status: lbStatus });
      }
      const method = body?.method;
      if (lfmBody) return new Response(JSON.stringify(lfmBody), { status: 200 });
      if (method === 'auth.getToken') return new Response(JSON.stringify({ token: 'tok' }), { status: 200 });
      if (method === 'auth.getSession') return new Response(JSON.stringify({ session: { name: 'maxfm', key: 'newsk' } }), { status: 200 });
      if (method === 'track.scrobble') return new Response(JSON.stringify({ scrobbles: { '@attr': { accepted: 1, ignored: 0 } } }), { status: 200 });
      return new Response(JSON.stringify({ nowplaying: {} }), { status: 200 });
    },
    now: () => now,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: h => { timers.delete(h as number); },
    isHidden: () => hidden,
    onHidden: cb => { hiddenSubs.add(cb); return () => hiddenSubs.delete(cb); },
  };
  const engine = new ScrobblerEngine(deps);
  const flushMicro = () => new Promise(r => setTimeout(r, 0));
  /** Advance the fake clock, firing due timers in order. */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!due || due[1].at > end) break;
      timers.delete(due[0]);
      now = Math.max(now, due[1].at);
      due[1].fn();
      await flushMicro();
    }
    now = end;
    await flushMicro();
  };
  return {
    engine, calls, store, secrets, advance, flushMicro,
    setOffline: (v: boolean) => { offline = v; },
    setLbStatus: (s: number) => { lbStatus = s; },
    setLfmBody: (b: any) => { lfmBody = b; },
    setHidden: (h: boolean) => { hidden = h; hiddenSubs.forEach(s => s(h)); },
    get now() { return now; },
    timerCount: () => timers.size,
  };
}

const submits = (calls: Call[]) => calls.filter(c => c.url.includes('submit-listens') && c.body.listen_type !== 'playing_now');
const scrobbleCalls = (calls: Call[]) => calls.filter(c => c.body?.method === 'track.scrobble');

describe('ScrobblerEngine', () => {
  it('does nothing until a service is connected', async () => {
    const h = setup();
    h.engine.start();
    await h.flushMicro();
    h.engine.feed({ type: 'track', meta: meta('a'), playing: true });
    await h.advance(300_000);
    expect(h.calls).toHaveLength(0);
    expect(h.timerCount()).toBe(0);
  });

  it('sends now playing and one scrobble to both services', async () => {
    const h = setup({ lb: true, lastfm: true });
    h.engine.start();
    await h.flushMicro();
    h.engine.feed({ type: 'track', meta: meta('a'), playing: true });
    await h.flushMicro();
    expect(h.calls.filter(c => c.body?.listen_type === 'playing_now')).toHaveLength(1);
    expect(h.calls.filter(c => c.body?.method === 'track.updateNowPlaying')).toHaveLength(1);
    await h.advance(250_000);
    expect(submits(h.calls)).toHaveLength(1);
    expect(submits(h.calls)[0].body.listen_type).toBe('single');
    expect(submits(h.calls)[0].body.payload[0].listened_at).toBe(1_700_000_000);
    expect(submits(h.calls)[0].headers.Authorization).toBe('Token lb-token');
    const s = scrobbleCalls(h.calls);
    expect(s).toHaveLength(1);
    expect(s[0].body['timestamp[0]']).toBe('1700000000');
    expect(s[0].body.api_sig).toMatch(/^[0-9a-f]{32}$/);
    const snap = h.engine.getSnapshot();
    expect(snap.recent[0].status).toEqual({ listenbrainz: 'sent', lastfm: 'sent' });
    expect(snap.services.lastfm.lastScrobbleAt).not.toBeNull();
  });

  it('only sends credentials to their own service', async () => {
    const h = setup({ lb: true, lastfm: true });
    h.engine.start();
    await h.flushMicro();
    h.engine.feed({ type: 'track', meta: meta('a'), playing: true });
    await h.advance(250_000);
    for (const c of h.calls) {
      const blob = JSON.stringify(c);
      if (c.url.startsWith('https://api.listenbrainz.org/')) {
        expect(blob).not.toContain('a'.repeat(32));
        expect(blob).not.toContain('"sk"');
      } else {
        expect(c.url).toBe('https://ws.audioscrobbler.com/2.0/');
        expect(blob).not.toContain('lb-token');
      }
    }
  });

  it('respects the Spotify toggle', async () => {
    const h = setup({ lb: true });
    h.engine.start();
    await h.flushMicro();
    h.engine.setScrobbleSpotify(false);
    h.engine.feed({ type: 'track', meta: meta('spotify:track:x', 200, 'spotify'), playing: true });
    await h.advance(250_000);
    expect(h.calls).toHaveLength(0);
    h.engine.setScrobbleSpotify(true);
    h.engine.feed({ type: 'track', meta: meta('spotify:track:x', 200, 'spotify'), playing: true });
    await h.advance(250_000);
    const s = submits(h.calls);
    expect(s).toHaveLength(1);
    expect(s[0].body.payload[0].track_metadata.additional_info.spotify_id).toBe('https://open.spotify.com/track/x');
  });

  it('queues offline, backs off, and batch-submits when back', async () => {
    const h = setup({ lb: true });
    h.engine.start();
    await h.flushMicro();
    h.setOffline(true);
    for (const id of ['a', 'b', 'c']) {
      h.engine.feed({ type: 'track', meta: meta(id, 60), playing: true });
      await h.advance(60_000);
    }
    h.engine.feed({ type: 'ended' });
    await h.flushMicro();
    expect(h.engine.getSnapshot().services.listenbrainz.queued).toBe(3);
    expect((h.store.get('queue:listenbrainz') as any).items).toHaveLength(3);
    h.setOffline(false);
    await h.advance(60 * 60_000);
    const ok = submits(h.calls).filter((_, i, all) => i === all.length - 1)[0];
    expect(ok.body.listen_type).toBe('import');
    expect(ok.body.payload).toHaveLength(3);
    expect(h.engine.getSnapshot().services.listenbrainz.queued).toBe(0);
    expect(h.engine.getSnapshot().recent.every(r => r.status.listenbrainz === 'sent')).toBe(true);
  });

  it('survives a restart: the persisted queue is submitted', async () => {
    const h = setup({ lb: true });
    h.engine.start();
    await h.flushMicro();
    h.setOffline(true);
    h.engine.feed({ type: 'track', meta: meta('a', 60), playing: true });
    await h.advance(60_000);
    h.engine.stop();
    h.setOffline(false);
    const again = new ScrobblerEngine({ ...(h.engine as any).deps });
    again.start();
    await h.flushMicro();
    await h.flushMicro();
    expect(again.getSnapshot().services.listenbrainz.queued).toBe(0);
  });

  it('does not retry while the window is hidden, resumes on show', async () => {
    const h = setup({ lb: true });
    h.engine.start();
    await h.flushMicro();
    h.setOffline(true);
    h.engine.feed({ type: 'track', meta: meta('a', 60), playing: true });
    await h.advance(60_000);
    h.engine.feed({ type: 'ended' });
    h.setHidden(true);
    h.setOffline(false);
    const before = h.calls.length;
    await h.advance(2 * 60 * 60_000);
    expect(h.calls.length).toBe(before);
    expect(h.timerCount()).toBe(0);
    h.setHidden(false);
    await h.flushMicro();
    await h.flushMicro();
    expect(h.engine.getSnapshot().services.listenbrainz.queued).toBe(0);
  });

  it('bounds the queue', async () => {
    const h = setup({ lb: true });
    h.store.set('queue:listenbrainz', { items: Array.from({ length: MAX_QUEUE + 20 }, (_, i) => ({ key: `k${i}`, artist: 'A', track: 'T', album: '', durationSec: 100, timestamp: i, source: 'navidrome', trackId: 'x' })), attempts: 0, nextRetryAt: null });
    await h.engine.load();
    expect(h.engine.getSnapshot().services.listenbrainz.queued).toBe(MAX_QUEUE);
  });

  it('stops and flags a reconnect on an auth failure, keeping the queue', async () => {
    const h = setup({ lb: true });
    h.engine.start();
    await h.flushMicro();
    h.setLbStatus(401);
    h.engine.feed({ type: 'track', meta: meta('a', 60), playing: true });
    await h.advance(60_000);
    await h.advance(60 * 60_000);
    const st = h.engine.getSnapshot().services.listenbrainz;
    expect(st.needsReconnect).toBe(true);
    expect(st.queued).toBe(1);
    // The 401 on "now playing" already flagged it, so no scrobble submit was even tried.
    expect(submits(h.calls)).toHaveLength(0);
  });

  it('drops a batch the service rejects', async () => {
    const h = setup({ lb: true });
    h.engine.start();
    await h.flushMicro();
    h.setLbStatus(400);
    h.engine.feed({ type: 'track', meta: meta('a', 60), playing: true });
    await h.advance(60_000);
    expect(h.engine.getSnapshot().services.listenbrainz.queued).toBe(0);
    expect(h.engine.getSnapshot().recent[0].status.listenbrainz).toBe('failed');
  });

  it('connects ListenBrainz by validating the token', async () => {
    const h = setup();
    await h.engine.load();
    await expect(h.engine.connectListenBrainz('bad')).rejects.toThrow();
    expect(h.secrets.has(SECRET_LB)).toBe(false);
    await h.engine.connectListenBrainz(' good ');
    expect(h.secrets.get(SECRET_LB)).toEqual({ token: 'good', user: 'max' });
    expect(h.engine.getSnapshot().services.listenbrainz.connected).toBe(true);
    await h.engine.disconnectListenBrainz();
    expect(h.secrets.has(SECRET_LB)).toBe(false);
  });

  it('runs the Last.fm desktop auth flow', async () => {
    const h = setup();
    await h.engine.load();
    await expect(h.engine.setLastfmKeys('short', 'x')).rejects.toThrow();
    await h.engine.setLastfmKeys('a'.repeat(32), 'b'.repeat(32));
    const url = await h.engine.beginLastfmAuth();
    expect(url).toBe(`https://www.last.fm/api/auth/?api_key=${'a'.repeat(32)}&token=tok`);
    expect(h.engine.getSnapshot().lastfmPendingToken).toBe('tok');
    await h.engine.completeLastfmAuth();
    expect(h.secrets.get(SECRET_LASTFM)).toMatchObject({ sessionKey: 'newsk', user: 'maxfm' });
    expect(h.engine.getSnapshot().services.lastfm.connected).toBe(true);
    await h.engine.disconnectLastfm();
    expect(h.secrets.get(SECRET_LASTFM)).toEqual({ apiKey: 'a'.repeat(32), secret: 'b'.repeat(32) });
    expect(h.engine.getSnapshot().services.lastfm.connected).toBe(false);
    expect(h.engine.getSnapshot().lastfmHasKeys).toBe(true);
  });

  it('marks scrobbles Last.fm ignored', async () => {
    const h = setup({ lastfm: true });
    h.engine.start();
    await h.flushMicro();
    h.setLfmBody({ scrobbles: { '@attr': { accepted: 0, ignored: 1 } } });
    h.engine.feed({ type: 'track', meta: meta('a', 60), playing: true });
    await h.advance(60_000);
    expect(h.engine.getSnapshot().recent[0].status.lastfm).toBe('ignored');
  });
});
