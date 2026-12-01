// "Now playing" desktop integration settings (Settings → Now playing).
// Stored in localStorage: they are per-machine preferences, not secrets.

export type NotifyMode = 'off' | 'unfocused' | 'always';

export interface NowPlayingSettings {
  /** Desktop notification on track change. Default: only while the window is unfocused. */
  notify: NotifyMode;
  /** Shell command run on every track change with GUTEMUSIK_* env vars ('' = none). */
  hook: string;
}

const KEY = 'gutemusik.nowPlaying';
export const DEFAULT_NOW_PLAYING: NowPlayingSettings = { notify: 'unfocused', hook: '' };

const subs = new Set<(s: NowPlayingSettings) => void>();
let cached: NowPlayingSettings | null = null;

export function getNowPlayingSettings(): NowPlayingSettings {
  if (cached) return cached;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const parsed = raw ? JSON.parse(raw) : {};
    const notify: NotifyMode = ['off', 'unfocused', 'always'].includes(parsed.notify) ? parsed.notify : DEFAULT_NOW_PLAYING.notify;
    cached = { notify, hook: typeof parsed.hook === 'string' ? parsed.hook : '' };
  } catch {
    cached = { ...DEFAULT_NOW_PLAYING };
  }
  return cached;
}

export function setNowPlayingSettings(patch: Partial<NowPlayingSettings>): NowPlayingSettings {
  const next = { ...getNowPlayingSettings(), ...patch };
  cached = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private mode etc. */ }
  subs.forEach(s => s(next));
  return next;
}

export function onNowPlayingSettings(cb: (s: NowPlayingSettings) => void): () => void {
  subs.add(cb);
  return () => { subs.delete(cb); };
}

/** Should this track change raise a desktop notification? */
export function shouldNotify(mode: NotifyMode, windowHidden: boolean): boolean {
  return mode === 'always' || (mode === 'unfocused' && windowHidden);
}
