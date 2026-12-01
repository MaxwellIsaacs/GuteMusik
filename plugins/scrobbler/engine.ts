// Scrobbler runtime: drives the timing machine, fans "now playing" and
// scrobbles out to the connected services, and keeps the offline queues.
// Everything external (storage, secrets, fetch, clock, timers, window
// visibility) is injected so the engine runs under a fake clock in tests.
//
// Timers: while a track plays, one timeout at most every 15 s (the scrobble
// clock, which keeps running while the window is hidden: it is audio, not UI).
// Retries use one backoff timeout per service and wait for the window to be
// visible again rather than firing while hidden.

import { PluginStorageAPI, SourceId } from '../../types';
import { FetchFn, ServiceError, failureOf } from './errors';
import * as lb from './listenbrainz';
import * as lfm from './lastfm';
import {
  PendingScrobble, ServiceQueue, emptyQueue, enqueue, takeBatch, ack, failRetry, dueIn, reviveQueue,
} from './queue';
import { Play, PlayMeta, TimingEvent, TimingState, initialTiming, nextCheckIn, step } from './timing';

export type ServiceId = 'listenbrainz' | 'lastfm';
export const SERVICES: ServiceId[] = ['listenbrainz', 'lastfm'];
export const SERVICE_LABEL: Record<ServiceId, string> = { listenbrainz: 'ListenBrainz', lastfm: 'Last.fm' };

export const SECRET_LB = 'scrobbler:listenbrainz';
export const SECRET_LASTFM = 'scrobbler:lastfm';
export const MAX_RECENT = 50;

export interface LbSecret { token: string; user: string }
export interface LastfmSecret { apiKey: string; secret: string; sessionKey?: string; user?: string }

export type DeliveryStatus = 'queued' | 'sent' | 'ignored' | 'failed';

export interface RecentScrobble {
  key: string;
  title: string;
  artist: string;
  album: string;
  source: SourceId;
  /** Epoch ms the play started. */
  at: number;
  status: Partial<Record<ServiceId, DeliveryStatus>>;
}

export interface ServiceStatus {
  connected: boolean;
  user: string | null;
  /** Last problem worth showing (auth, repeated failures); null when healthy. */
  error: string | null;
  /** The credentials were refused; the queue waits for a reconnect. */
  needsReconnect: boolean;
  lastScrobbleAt: number | null;
  queued: number;
  retryAt: number | null;
}

export interface ScrobblerSnapshot {
  loaded: boolean;
  scrobbleSpotify: boolean;
  services: Record<ServiceId, ServiceStatus>;
  /** Last.fm API key + secret are saved (radio reuses the key). */
  lastfmHasKeys: boolean;
  /** A desktop-auth token waiting for the user to approve it on last.fm. */
  lastfmPendingToken: string | null;
  recent: RecentScrobble[];
  nowPlaying: { title: string; artist: string } | null;
}

export interface Secrets {
  load<T>(name: string): Promise<T | null>;
  save<T>(name: string, value: T): Promise<void>;
  clear(name: string): Promise<void>;
}

export interface EngineDeps {
  storage: PluginStorageAPI;
  secrets: Secrets;
  fetch: FetchFn;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  isHidden: () => boolean;
  onHidden: (cb: (hidden: boolean) => void) => () => void;
}

interface Persisted { scrobbleSpotify: boolean; lastAt: Partial<Record<ServiceId, number>> }

const emptyStatus = (): ServiceStatus => ({ connected: false, user: null, error: null, needsReconnect: false, lastScrobbleAt: null, queued: 0, retryAt: null });

export class ScrobblerEngine {
  private deps: EngineDeps;
  private timing: TimingState = initialTiming();
  private tickTimer: unknown = null;
  private retryTimers: Partial<Record<ServiceId, unknown>> = {};
  private inFlight: Partial<Record<ServiceId, boolean>> = {};
  private queues: Record<ServiceId, ServiceQueue> = { listenbrainz: emptyQueue(), lastfm: emptyQueue() };
  private lbSecret: LbSecret | null = null;
  private lfmSecret: LastfmSecret | null = null;
  private settings: Persisted = { scrobbleSpotify: true, lastAt: {} };
  private recent: RecentScrobble[] = [];
  private errors: Partial<Record<ServiceId, { msg: string; reconnect: boolean }>> = {};
  private pendingToken: string | null = null;
  private listeners = new Set<() => void>();
  private snapshot: ScrobblerSnapshot;
  private loaded = false;
  private loading: Promise<void> | null = null;
  private unHidden: (() => void) | null = null;
  private running = 0;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.snapshot = this.build();
  }

  // ─── Store ──────────────────────────────────────────────────

  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = this.build();
    this.listeners.forEach(l => l());
  }

  private build(): ScrobblerSnapshot {
    const services = {} as Record<ServiceId, ServiceStatus>;
    for (const id of SERVICES) {
      const s = emptyStatus();
      s.connected = this.isConnected(id);
      s.user = id === 'listenbrainz' ? this.lbSecret?.user ?? null : this.lfmSecret?.user ?? null;
      s.error = this.errors[id]?.msg ?? null;
      s.needsReconnect = this.errors[id]?.reconnect ?? false;
      s.lastScrobbleAt = this.settings.lastAt[id] ?? null;
      s.queued = this.queues[id].items.length;
      s.retryAt = this.queues[id].nextRetryAt;
      services[id] = s;
    }
    const p = this.timing.play;
    return {
      loaded: this.loaded,
      scrobbleSpotify: this.settings.scrobbleSpotify,
      services,
      lastfmHasKeys: !!(this.lfmSecret?.apiKey && this.lfmSecret?.secret),
      lastfmPendingToken: this.pendingToken,
      recent: this.recent,
      nowPlaying: p && p.resumedAt !== null ? { title: p.meta.title, artist: p.meta.artist } : null,
    };
  }

  // ─── Lifecycle ──────────────────────────────────────────────

  /** Loads persisted state once; safe to call repeatedly. */
  load(): Promise<void> {
    if (!this.loading) {
      this.loading = (async () => {
        const st = this.deps.storage;
        const s = st.get<Partial<Persisted>>('settings');
        this.settings = { scrobbleSpotify: s?.scrobbleSpotify !== false, lastAt: s?.lastAt ?? {} };
        // A launch is a good moment to retry: the persisted backoff is not carried over.
        const revive = (k: string): ServiceQueue => ({ ...reviveQueue(st.get(k)), nextRetryAt: null });
        this.queues = { listenbrainz: revive('queue:listenbrainz'), lastfm: revive('queue:lastfm') };
        const r = st.get<RecentScrobble[]>('recent');
        this.recent = Array.isArray(r) ? r.slice(0, MAX_RECENT) : [];
        const [lbS, lfmS] = await Promise.all([
          this.deps.secrets.load<LbSecret>(SECRET_LB),
          this.deps.secrets.load<LastfmSecret>(SECRET_LASTFM),
        ]);
        this.lbSecret = lbS?.token ? lbS : null;
        this.lfmSecret = lfmS?.apiKey ? lfmS : null;
        this.loaded = true;
        this.emit();
      })();
    }
    return this.loading;
  }

  /** Called by the background service on mount. */
  start(): void {
    this.running += 1;
    if (this.running > 1) return;
    this.unHidden = this.deps.onHidden(hidden => { if (!hidden) this.flushAll(); });
    this.load().then(() => this.flushAll());
  }

  stop(): void {
    this.running = Math.max(0, this.running - 1);
    if (this.running > 0) return;
    this.unHidden?.();
    this.unHidden = null;
    if (this.tickTimer !== null) this.deps.clearTimer(this.tickTimer);
    this.tickTimer = null;
    for (const id of SERVICES) this.clearRetry(id);
    this.timing = initialTiming();
  }

  isConnected(id: ServiceId): boolean {
    return id === 'listenbrainz' ? !!this.lbSecret?.token : !!this.lfmSecret?.sessionKey;
  }

  private anyConnected(): boolean {
    return SERVICES.some(id => this.isConnected(id));
  }

  // ─── Playback → timing ──────────────────────────────────────

  feed(ev: TimingEvent): void {
    if (ev.type === 'track' && ev.meta) {
      // Nothing to do until a service is connected; Spotify plays only when wanted.
      if (!this.loaded || !this.anyConnected() || (ev.meta.source === 'spotify' && !this.settings.scrobbleSpotify)) {
        ev = { ...ev, meta: null };
      }
    }
    const before = this.timing.play;
    const r = step(this.timing, ev, this.deps.now());
    this.timing = r.state;
    for (const e of r.effects) {
      if (e.type === 'nowPlaying') this.sendNowPlaying(e.play.meta);
      else this.recordScrobble(e.play);
    }
    this.schedule();
    const after = this.timing.play;
    if (before !== after && (!before || !after || before.resumedAt !== after.resumedAt || before.key !== after.key)) this.emit();
  }

  private schedule() {
    if (this.tickTimer !== null) this.deps.clearTimer(this.tickTimer);
    this.tickTimer = null;
    const due = nextCheckIn(this.timing, this.deps.now());
    if (due === null) return;
    this.tickTimer = this.deps.setTimer(() => { this.tickTimer = null; this.feed({ type: 'tick' }); }, due);
  }

  // ─── Now playing ────────────────────────────────────────────

  private sendNowPlaying(meta: PlayMeta) {
    const { fetch } = this.deps;
    const lbS = this.lbSecret, lfmS = this.lfmSecret;
    if (lbS?.token && !this.errors.listenbrainz?.reconnect) {
      lb.submitNowPlaying(fetch, lbS.token, meta).catch(e => this.noteFailure('listenbrainz', failureOf(e), false));
    }
    if (lfmS?.sessionKey && !this.errors.lastfm?.reconnect) {
      lfm.updateNowPlaying(fetch, lfmS, lfmS.sessionKey, meta).catch(e => this.noteFailure('lastfm', failureOf(e), false));
    }
  }

  // ─── Scrobbles ──────────────────────────────────────────────

  private recordScrobble(play: Play) {
    const targets = SERVICES.filter(id => this.isConnected(id));
    if (targets.length === 0) return;
    const m = play.meta;
    const item: PendingScrobble = {
      key: play.key, artist: m.artist, track: m.title, album: m.album, durationSec: m.durationSec,
      timestamp: Math.floor(play.startedAt / 1000), source: m.source, trackId: m.trackId,
    };
    const status: RecentScrobble['status'] = {};
    for (const id of targets) {
      const { queue, dropped } = enqueue(this.queues[id], item);
      this.queues[id] = queue;
      status[id] = 'queued';
      for (const d of dropped) this.markRecent(d.key, id, 'failed');
    }
    this.recent = [{ key: play.key, title: m.title, artist: m.artist, album: m.album, source: m.source, at: play.startedAt, status }, ...this.recent].slice(0, MAX_RECENT);
    this.persist();
    this.emit();
    for (const id of targets) this.flush(id, true);
  }

  private markRecent(key: string, id: ServiceId, s: DeliveryStatus) {
    let changed = false;
    this.recent = this.recent.map(r => {
      if (r.key !== key || r.status[id] === s) return r;
      changed = true;
      return { ...r, status: { ...r.status, [id]: s } };
    });
    return changed;
  }

  private persist() {
    const st = this.deps.storage;
    st.set('settings', this.settings);
    st.set('queue:listenbrainz', this.queues.listenbrainz);
    st.set('queue:lastfm', this.queues.lastfm);
    st.set('recent', this.recent);
  }

  flushAll(): void {
    for (const id of SERVICES) this.flush(id, false);
  }

  /** Submits the oldest batch if due. `fresh` = a new scrobble just arrived (skips the backoff wait once). */
  async flush(id: ServiceId, fresh = false): Promise<void> {
    if (!this.loaded || this.inFlight[id] || !this.isConnected(id) || this.errors[id]?.reconnect) return;
    const q = this.queues[id];
    const due = dueIn(q, this.deps.now());
    if (due === null) return;
    if (due > 0 && !fresh) { this.scheduleRetry(id, due); return; }
    if (this.deps.isHidden() && !fresh && q.attempts > 0) return; // resumes on unhide
    const batch = takeBatch(q);
    this.inFlight[id] = true;
    this.clearRetry(id);
    let outcome: DeliveryStatus = 'sent';
    let failure: ServiceError | null = null;
    try {
      if (id === 'listenbrainz') {
        await lb.submitListens(this.deps.fetch, this.lbSecret!.token, batch);
      } else {
        const s = this.lfmSecret!;
        const r = await lfm.scrobble(this.deps.fetch, s, s.sessionKey!, batch);
        if (r.accepted === 0 && r.ignored > 0) outcome = 'ignored';
      }
    } catch (e) {
      failure = failureOf(e);
    } finally {
      this.inFlight[id] = false;
    }
    const keys = batch.map(b => b.key);
    if (!failure) {
      this.queues[id] = ack(this.queues[id], keys);
      for (const k of keys) this.markRecent(k, id, outcome);
      this.settings.lastAt[id] = this.deps.now();
      delete this.errors[id];
    } else if (failure.kind === 'rejected') {
      this.queues[id] = ack(this.queues[id], keys);
      for (const k of keys) this.markRecent(k, id, 'failed');
      this.errors[id] = { msg: failure.message, reconnect: false };
    } else {
      this.noteFailure(id, failure, true);
    }
    this.persist();
    this.emit();
    if (!failure || failure.kind === 'rejected') {
      if (this.queues[id].items.length > 0) await this.flush(id, false);
    } else if (failure.kind === 'retry') {
      const wait = dueIn(this.queues[id], this.deps.now());
      if (wait !== null) this.scheduleRetry(id, wait);
    }
  }

  private noteFailure(id: ServiceId, f: ServiceError, fromSubmit: boolean) {
    if (f.kind === 'auth') {
      this.errors[id] = { msg: `${SERVICE_LABEL[id]} refused the credentials. Reconnect to resume.`, reconnect: true };
      this.clearRetry(id);
    } else if (fromSubmit && f.kind === 'retry') {
      this.queues[id] = failRetry(this.queues[id], this.deps.now());
      if (this.queues[id].attempts >= 3) this.errors[id] = { msg: `Can't reach ${SERVICE_LABEL[id]}; will keep retrying.`, reconnect: false };
    }
    if (!fromSubmit) this.emit();
  }

  private scheduleRetry(id: ServiceId, ms: number) {
    this.clearRetry(id);
    this.retryTimers[id] = this.deps.setTimer(() => { delete this.retryTimers[id]; this.flush(id, false); }, ms);
  }

  private clearRetry(id: ServiceId) {
    const t = this.retryTimers[id];
    if (t !== undefined) this.deps.clearTimer(t);
    delete this.retryTimers[id];
  }

  // ─── Settings actions ───────────────────────────────────────

  setScrobbleSpotify(on: boolean) {
    this.settings = { ...this.settings, scrobbleSpotify: on };
    this.persist();
    this.emit();
  }

  async connectListenBrainz(token: string): Promise<string> {
    const t = token.trim();
    if (!t) throw new ServiceError('auth', 'Paste your ListenBrainz user token');
    const user = await lb.validateToken(this.deps.fetch, t);
    this.lbSecret = { token: t, user };
    await this.deps.secrets.save(SECRET_LB, this.lbSecret);
    delete this.errors.listenbrainz;
    this.emit();
    this.flush('listenbrainz');
    return user;
  }

  async disconnectListenBrainz(): Promise<void> {
    this.lbSecret = null;
    await this.deps.secrets.clear(SECRET_LB);
    this.dropQueue('listenbrainz');
  }

  async setLastfmKeys(apiKey: string, secret: string): Promise<void> {
    const k = apiKey.trim(), s = secret.trim();
    if (!/^[0-9a-f]{32}$/i.test(k) || !/^[0-9a-f]{32}$/i.test(s)) {
      throw new ServiceError('rejected', 'Last.fm keys are 32 hex characters each');
    }
    this.lfmSecret = { apiKey: k, secret: s };
    this.pendingToken = null;
    await this.deps.secrets.save(SECRET_LASTFM, this.lfmSecret);
    this.emit();
  }

  /** Step 1 of the desktop flow: returns the page the user must open to approve GuteMusik. */
  async beginLastfmAuth(): Promise<string> {
    const s = this.lfmSecret;
    if (!s?.apiKey || !s.secret) throw new ServiceError('rejected', 'Save your Last.fm API key and secret first');
    const token = await lfm.getToken(this.deps.fetch, s);
    this.pendingToken = token;
    this.emit();
    return lfm.authUrl(s.apiKey, token);
  }

  /** Step 2: after the user approved on last.fm, exchange the token for a session. */
  async completeLastfmAuth(): Promise<string> {
    const s = this.lfmSecret;
    const token = this.pendingToken;
    if (!s || !token) throw new ServiceError('rejected', 'Start the Last.fm connection first');
    const session = await lfm.getSession(this.deps.fetch, s, token);
    this.lfmSecret = { ...s, sessionKey: session.key, user: session.name };
    this.pendingToken = null;
    await this.deps.secrets.save(SECRET_LASTFM, this.lfmSecret);
    delete this.errors.lastfm;
    this.emit();
    this.flush('lastfm');
    return session.name;
  }

  cancelLastfmAuth() {
    this.pendingToken = null;
    this.emit();
  }

  /** Signs out of Last.fm. The API key + secret stay unless `forgetKeys`. */
  async disconnectLastfm(forgetKeys = false): Promise<void> {
    this.pendingToken = null;
    if (forgetKeys || !this.lfmSecret) {
      this.lfmSecret = null;
      await this.deps.secrets.clear(SECRET_LASTFM);
    } else {
      this.lfmSecret = { apiKey: this.lfmSecret.apiKey, secret: this.lfmSecret.secret };
      await this.deps.secrets.save(SECRET_LASTFM, this.lfmSecret);
    }
    this.dropQueue('lastfm');
  }

  private dropQueue(id: ServiceId) {
    this.clearRetry(id);
    for (const it of this.queues[id].items) this.markRecent(it.key, id, 'failed');
    this.queues[id] = emptyQueue();
    delete this.errors[id];
    delete this.settings.lastAt[id];
    this.persist();
    this.emit();
  }

  /** Manual "retry now" from the settings panel. */
  retryNow() {
    for (const id of SERVICES) {
      if (this.queues[id].items.length) this.queues[id] = { ...this.queues[id], nextRetryAt: null };
      this.flush(id, true);
    }
  }
}
