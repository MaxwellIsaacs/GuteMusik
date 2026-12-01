// Stats: your scrobbles from Last.fm (primary) or ListenBrainz. Top lists per
// period come from the service; the clock, weekday, heatmap, streaks and
// monthly artists come from the cached history (about a year, fetched
// progressively). Rows open library pages / play library copies when they
// resolve; anything that doesn't resolve is plain text.

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowClockwise } from '@phosphor-icons/react';
import { usePluginAPI } from '../../context/PluginContext';
import { useLibrary } from '../../context/LibraryContext';
import { librarySearchLocal } from '../../services/library/rustLibrary';
import { sourceOfId } from '../../services/library/ids';
import { ArtistImage } from '../../components/ArtistImage';
import { ColumnChart } from '../../components/StatCharts';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';
import { coverAt } from '../../utils/imageSize';
import { Track } from '../../types';
import { scrobbler, useScrobbler, lastfmReadCreds, listenbrainzReadCreds } from '../scrobbler/runtime';
import { ServiceMark } from '../scrobbler/ScrobblerSettings';
import { PLUGIN_ID as SCROBBLER_ID } from '../scrobbler/runtime';
import { Creds, Reader, Source, history, readerFor, readCache, writeCache, clearCache, resolveTrack, storage } from './data';
import { Period, PERIODS, PERIOD_COPY, isPeriod } from './periods';
import { TopAlbum, TopArtist, TopTrack, UserInfo } from './lastfm';
import {
  activity, heatmap, streaks, peakIndex, hourLabel, dayPart, WEEKDAYS, newObsessions, monthlyTopArtists,
  perDay, onThisDayWindows, summarizeDay, DaySummary, localParts, Heatmap,
} from './aggregate';
import { HistoryState } from './history';
import { LibraryIndex, libraryIndex } from './match';

const ACCENT = '#a78bfa';
const crumb = 'text-[10px] font-mono uppercase tracking-[0.2em] text-white/30';
const serif = { fontFamily: 'var(--font-serif)' } as const;
const SOURCE_LABEL: Record<Source, string> = { lastfm: 'Last.fm', listenbrainz: 'ListenBrainz' };
const HOUR = 3_600_000;

// ─── Credentials ────────────────────────────────────────────────────

function useCreds(): { loading: boolean; all: Creds[] } {
  const snap = useScrobbler();
  const [state, setState] = useState<{ loading: boolean; all: Creds[] }>({ loading: true, all: [] });
  useEffect(() => { scrobbler.load(); }, []);
  const lfmUser = snap.services.lastfm.user;
  const lbUser = snap.services.listenbrainz.user;
  useEffect(() => {
    if (!snap.loaded) return;
    let live = true;
    Promise.all([lastfmReadCreds(), listenbrainzReadCreds()]).then(([lfm, lb]) => {
      if (!live) return;
      const all: Creds[] = [];
      if (lfm) all.push({ source: 'lastfm', user: lfm.user, key: lfm.apiKey });
      if (lb) all.push({ source: 'listenbrainz', user: lb.user, key: lb.token });
      setState({ loading: false, all });
    }, () => { if (live) setState({ loading: false, all: [] }); });
    return () => { live = false; };
  }, [snap.loaded, lfmUser, lbUser, snap.lastfmHasKeys]);
  return state;
}

// ─── Cached loads ───────────────────────────────────────────────────

type Load<T> = { value?: T; error?: string };

/** Shows the cached value at once, refetches when it is older than `ttl` (or on `nonce`). */
function useCached<T>(key: string | null, load: () => Promise<T>, ttl: number, nonce: number): Load<T> {
  const [state, setState] = useState<Load<T>>(() => ({ value: key ? readCache<T>(key)?.v : undefined }));
  const forced = useRef(nonce);
  useEffect(() => {
    if (!key) { setState({}); return; }
    let live = true;
    const hit = readCache<T>(key);
    setState({ value: hit?.v });
    const force = forced.current !== nonce;
    forced.current = nonce;
    if (hit && !force && Date.now() - hit.at < ttl) return;
    load().then(
      v => { if (!live) return; writeCache(key, v); setState({ value: v }); },
      e => { if (live && !(e instanceof Error && /abort/i.test(e.name))) setState(s => ({ value: s.value, error: String(e?.message ?? e) })); },
    );
    return () => { live = false; };
  }, [key, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

/** `v`, but updated at most every `ms` while it keeps changing (the history grows batch by batch). */
function useThrottled<T>(v: T, ms: number): T {
  const [shown, setShown] = useState(v);
  const last = useRef(0);
  useEffect(() => {
    const wait = last.current + ms - Date.now();
    if (wait <= 0) { last.current = Date.now(); setShown(v); return; }
    const t = setTimeout(() => { last.current = Date.now(); setShown(v); }, wait);
    return () => clearTimeout(t);
  }, [v, ms]);
  return shown;
}

// ─── Small pieces ───────────────────────────────────────────────────

const SectionHeader: React.FC<{ index: number; title: string; sub: string; right?: React.ReactNode }> = ({ index, title, sub, right }) => (
  <div className="mb-6 flex items-baseline gap-4">
    <span className="text-[10px] font-mono text-white/20 tabular-nums">{String(index).padStart(2, '0')}</span>
    <h2 className="text-3xl font-light tracking-tight text-white" style={serif}>{title}</h2>
    <span className={`${crumb} truncate`}>{sub}</span>
    {right && <span className="ml-auto">{right}</span>}
  </div>
);

const Panel: React.FC<{ title: string; children: React.ReactNode; className?: string }> = ({ title, children, className = '' }) => (
  <div className={`rounded-2xl border border-white/5 bg-white/[0.02] p-6 ${className}`}>
    <p className={`mb-5 ${crumb}`}>{title}</p>
    {children}
  </div>
);

const Block: React.FC<{ className?: string }> = ({ className = '' }) => <div className={`rounded bg-white/[0.05] ${className}`} />;
const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="text-sm font-mono text-white/40">{children}</p>;

const Figure: React.FC<{ value: string; label: string }> = ({ value, label }) => (
  <div>
    <p className="text-5xl font-light tracking-tight text-white tabular-nums" style={serif}>{value}</p>
    <p className={`mt-2 ${crumb}`}>{label}</p>
  </div>
);

const onImgError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const img = e.target as HTMLImageElement;
  if (img.src !== PLACEHOLDER_COVER) img.src = PLACEHOLDER_COVER;
};

const fmtDate = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const fmtDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const todayKey = () => localParts(Math.floor(Date.now() / 1000)).day;
const plays = (n: number) => `${n.toLocaleString()} play${n === 1 ? '' : 's'}`;

// ─── Top artists ────────────────────────────────────────────────────

const TopArtists: React.FC<{ artists: TopArtist[]; index: LibraryIndex; onOpen: (id: string) => void }> = ({ artists, index, onOpen }) => {
  const [all, setAll] = useState(false);
  const rest = artists.slice(10, all ? undefined : 30);
  return (
    <div>
      <div className="flex gap-5 overflow-x-auto no-scrollbar pb-2 -mx-1 px-1">
        {artists.slice(0, 10).map((a, i) => {
          const lib = index.artist(a.name);
          const body = (
            <>
              <div className="relative aspect-square overflow-hidden rounded-full bg-white/[0.04] ring-1 ring-white/5">
                <ArtistImage artistName={a.name} src={lib?.cover || a.image} alt={a.name}
                  className="absolute inset-0 h-full w-full object-cover grayscale-[35%] group-hover:grayscale-0 transition-[filter] duration-300" />
              </div>
              <p className="mt-3 flex items-baseline gap-2">
                <span className="text-[10px] font-mono text-purple-300/70 tabular-nums">{String(i + 1).padStart(2, '0')}</span>
                <span className={`text-sm font-medium text-white truncate ${lib ? 'group-hover:text-purple-300 transition-colors' : ''}`}>{a.name}</span>
              </p>
              <p className="mt-0.5 pl-6 text-[10px] font-mono uppercase tracking-wider text-white/25">{plays(a.plays)}</p>
            </>
          );
          return lib
            ? <button key={a.name} onClick={() => onOpen(lib.id)} className="group w-36 flex-shrink-0 text-left">{body}</button>
            : <div key={a.name} className="w-36 flex-shrink-0">{body}</div>;
        })}
      </div>
      {rest.length > 0 && (
        <ol className="mt-8 grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-x-8 gap-y-1.5">
          {rest.map((a, i) => {
            const lib = index.artist(a.name);
            return (
              <li key={a.name} className="flex items-baseline gap-3 min-w-0">
                <span className="w-6 text-right text-[10px] font-mono text-white/20 tabular-nums flex-shrink-0">{i + 11}</span>
                {lib
                  ? <button onClick={() => onOpen(lib.id)} className="truncate text-sm text-white/70 hover:text-purple-300 transition-colors">{a.name}</button>
                  : <span className="truncate text-sm text-white/50">{a.name}</span>}
                <span className="ml-auto text-[10px] font-mono text-white/20 tabular-nums flex-shrink-0">{a.plays.toLocaleString()}</span>
              </li>
            );
          })}
        </ol>
      )}
      {artists.length > 30 && <ShowMore open={all} total={artists.length} onToggle={() => setAll(x => !x)} />}
    </div>
  );
};

const ShowMore: React.FC<{ open: boolean; total: number; onToggle: () => void }> = ({ open, total, onToggle }) => (
  <button onClick={onToggle} className="mt-4 text-[10px] font-mono uppercase tracking-wider text-white/30 hover:text-white/70 transition-colors">
    {open ? 'Show fewer' : `Show all ${total}`}
  </button>
);

// ─── Top albums ─────────────────────────────────────────────────────

const TopAlbums: React.FC<{ albums: TopAlbum[]; index: LibraryIndex; onOpen: (id: string) => void }> = ({ albums, index, onOpen }) => (
  <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8 gap-5">
    {albums.slice(0, 16).map((a, i) => {
      const lib = index.album(a.artist, a.name);
      const src = coverAt(lib?.cover, 160) || a.image || PLACEHOLDER_COVER;
      const body = (
        <>
          <img src={src} alt="" width={160} height={160} loading="lazy" decoding="async" onError={onImgError}
            className="aspect-square w-full rounded-lg object-cover bg-white/[0.04] ring-1 ring-white/5" />
          <p className="mt-2 flex items-baseline gap-2 min-w-0">
            <span className="text-[10px] font-mono text-purple-300/70 tabular-nums">{String(i + 1).padStart(2, '0')}</span>
            <span className={`truncate text-sm text-white ${lib ? 'group-hover:text-purple-300 transition-colors' : ''}`}>{a.name}</span>
          </p>
          <p className="truncate pl-6 text-xs text-white/40">{a.artist}</p>
          <p className="pl-6 text-[10px] font-mono uppercase tracking-wider text-white/25">{plays(a.plays)}</p>
        </>
      );
      return lib
        ? <button key={`${a.artist}|${a.name}`} onClick={() => onOpen(lib.id)} className="group min-w-0 text-left">{body}</button>
        : <div key={`${a.artist}|${a.name}`} className="min-w-0">{body}</div>;
    })}
  </div>
);

// ─── Top tracks (resolved against the library, Navidrome first) ─────

function usePlayable() {
  const lib = useLibrary();
  const live = useRef(lib);
  live.current = lib;
  const search = useCallback(async (q: string) => (await librarySearchLocal({ navidrome: live.current.hasNavidrome, spotify: live.current.hasSpotify }, q)).songs, []);
  const playable = useCallback((t: Track) => !!t.id && (sourceOfId(t.id) === 'spotify' ? live.current.hasSpotify : live.current.hasNavidrome), []);
  return { search, playable, key: `${lib.hasNavidrome}|${lib.hasSpotify}` };
}

const TopTracks: React.FC<{ tracks: TopTrack[]; onPlay: (t: Track, q: Track[]) => void }> = ({ tracks, onPlay }) => {
  const { search, playable, key } = usePlayable();
  const [all, setAll] = useState(false);
  const shown = all ? tracks : tracks.slice(0, 20);
  const [hits, setHits] = useState<Record<string, Track | null>>({});
  const rowKey = (t: TopTrack) => `${t.artist}|${t.name}`;

  useEffect(() => {
    let live = true;
    (async () => {
      for (const t of shown) {
        if (!live) return;
        const hit = await resolveTrack(t.artist, t.name, search, playable);
        if (live) setHits(h => (h[rowKey(t)] === hit ? h : { ...h, [rowKey(t)]: hit }));
      }
    })();
    return () => { live = false; };
  }, [shown.length, tracks, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const queue = useMemo(() => tracks.map(t => hits[rowKey(t)]).filter((t): t is Track => !!t), [tracks, hits]);

  return (
    <div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-1">
        {shown.map((t, i) => {
          const hit = hits[rowKey(t)];
          const cover = coverAt(hit?.cover, 44) || t.image || PLACEHOLDER_COVER;
          return (
            <div key={rowKey(t)}
              onClick={hit ? () => onPlay(hit, queue) : undefined}
              className={`group flex items-center gap-4 rounded-lg p-2 transition-colors ${hit ? 'cursor-pointer hover:bg-white/[0.05]' : ''}`}
              title={hit === null ? 'Not in your library' : undefined}>
              <span className="w-6 text-right text-[10px] font-mono text-white/20 tabular-nums flex-shrink-0">{String(i + 1).padStart(2, '0')}</span>
              <img src={cover} alt="" width={44} height={44} loading="lazy" decoding="async" onError={onImgError}
                className={`h-11 w-11 rounded object-cover flex-shrink-0 ${hit ? '' : 'opacity-50'}`} />
              <div className="min-w-0 flex-1">
                <p className={`truncate text-sm ${hit ? 'text-white group-hover:text-purple-300 transition-colors' : 'text-white/45'}`}>{t.name}</p>
                <p className="truncate text-xs text-white/35">{t.artist}</p>
              </div>
              <span className="text-[10px] font-mono text-white/25 flex-shrink-0 tabular-nums">{t.plays.toLocaleString()}</span>
            </div>
          );
        })}
      </div>
      {tracks.length > 20 && <div className="pl-2"><ShowMore open={all} total={tracks.length} onToggle={() => setAll(x => !x)} /></div>}
    </div>
  );
};

// ─── Heatmap: one SVG, one path per level, one hover handler ────────

const CELL = 11;
const GAP = 3;
const LEVEL_FILL = ['rgba(255,255,255,0.05)', 'rgba(167,139,250,0.22)', 'rgba(167,139,250,0.42)', 'rgba(167,139,250,0.68)', 'rgba(167,139,250,0.95)'];
const UNCOVERED_FILL = 'rgba(255,255,255,0.02)';

const YearHeatmap: React.FC<{ map: Heatmap }> = ({ map }) => {
  const [hover, setHover] = useState<number | null>(null);
  const left = 28;
  const top = 16;
  const step = CELL + GAP;
  const width = left + map.weeks * step;
  const height = top + 7 * step;
  const paths = useMemo(() => {
    const d: string[] = new Array(LEVEL_FILL.length + 1).fill('');
    for (const c of map.cells) {
      const i = c.covered ? c.level : LEVEL_FILL.length;
      d[i] += `M${left + c.x * step} ${top + c.y * step}h${CELL}v${CELL}h-${CELL}z`;
    }
    return d;
  }, [map, step]);
  const byPos = useMemo(() => new Map(map.cells.map((c, i) => [c.x * 7 + c.y, i])), [map]);
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const sx = width / r.width;
    const x = Math.floor(((e.clientX - r.left) * sx - left) / step);
    const y = Math.floor(((e.clientY - r.top) * sx - top) / step);
    const i = x >= 0 && y >= 0 && y < 7 ? byPos.get(x * 7 + y) : undefined;
    setHover(i ?? null);
  };
  const cell = hover !== null ? map.cells[hover] : null;
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full max-w-4xl" onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label="Scrobbles per day, last year">
        {map.months.map(m => <text key={`${m.x}-${m.label}`} x={left + m.x * step} y={10} fontSize={9} fill="rgba(255,255,255,0.3)" fontFamily="ui-monospace, monospace">{m.label.toUpperCase()}</text>)}
        {[0, 2, 4].map(y => <text key={y} x={0} y={top + y * step + CELL - 2} fontSize={8} fill="rgba(255,255,255,0.25)" fontFamily="ui-monospace, monospace">{WEEKDAYS[y].toUpperCase()}</text>)}
        {paths.map((d, i) => d && <path key={i} d={d} fill={i < LEVEL_FILL.length ? LEVEL_FILL[i] : UNCOVERED_FILL} />)}
        {cell && <rect x={left + cell.x * step - 1} y={top + cell.y * step - 1} width={CELL + 2} height={CELL + 2} rx={2} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth={1} />}
      </svg>
      <div className="mt-3 flex items-center gap-4 h-4">
        <p className="text-[11px] font-mono text-white/45">
          {cell ? (cell.covered ? `${fmtDay(cell.day)} · ${plays(cell.count)}` : `${fmtDay(cell.day)} · not fetched yet`) : ' '}
        </p>
        <span className="ml-auto flex items-center gap-1 text-[9px] font-mono uppercase tracking-wider text-white/25">
          Less {LEVEL_FILL.map(f => <span key={f} className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: f }} />)} More
        </span>
      </div>
    </div>
  );
};

// ─── On this day ────────────────────────────────────────────────────

interface OtdYear { year: number; yearsAgo: number; summary: DaySummary }

function useOnThisDay(reader: Reader | null, since: number | null | undefined, cacheId: string, nonce: number): Load<OtdYear[]> {
  const today = todayKey();
  return useCached<OtdYear[]>(
    reader && since ? `${cacheId}:otd:${today}` : null,
    async () => {
      const out: OtdYear[] = [];
      for (const w of onThisDayWindows(Math.floor(Date.now() / 1000), since!)) {
        const b = await reader!.window(w.from, w.to);
        const summary = summarizeDay(b.entries);
        if (b.total && b.total > summary.count) summary.count = b.total;
        out.push({ year: w.year, yearsAgo: w.yearsAgo, summary });
      }
      return out;
    },
    24 * HOUR,
    nonce,
  );
}

// ─── Dashboard ──────────────────────────────────────────────────────

export const Dashboard: React.FC<{ creds: Creds; all: Creds[]; onSource: (s: Source) => void }> = ({ creds, all, onSource }) => {
  const api = usePluginAPI();
  const lib = useLibrary();
  const [period, setPeriod] = useState<Period>(() => { const p = storage.get('period'); return isPeriod(p) ? p : '1month'; });
  const [nonce, setNonce] = useState(0);
  const pickPeriod = (p: Period) => { setPeriod(p); storage.set('period', p); };

  const [reader, setReader] = useState<Reader | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    setReader(readerFor(creds, ctl.signal));
    return () => ctl.abort();
  }, [creds]);

  const id = `${creds.source}:${creds.user}`;
  const ready = reader ? id : null;
  const info = useCached<UserInfo>(ready && `${id}:info`, () => reader!.info(), 6 * HOUR, nonce);
  const topArtists = useCached<TopArtist[]>(ready && `${id}:artists:${period}`, () => reader!.topArtists(period), 6 * HOUR, nonce);
  const topAlbums = useCached<TopAlbum[]>(ready && `${id}:albums:${period}`, () => reader!.topAlbums(period), 6 * HOUR, nonce);
  const topTracks = useCached<TopTrack[]>(ready && `${id}:tracks:${period}`, () => reader!.topTracks(period), 6 * HOUR, nonce);
  const recentTop = useCached<TopArtist[]>(ready && `${id}:artists:1month`, () => reader!.topArtists('1month'), 6 * HOUR, nonce);
  const yearTop = useCached<TopArtist[]>(ready && `${id}:artists:12month`, () => reader!.topArtists('12month'), 6 * HOUR, nonce);
  const otd = useOnThisDay(reader, info.value?.since, id, nonce);

  // Scrobble history: sync while this page is open, pause when it closes.
  const hist = useSyncExternalStore(history.subscribe, history.getSnapshot, history.getSnapshot);
  useEffect(() => {
    history.run(creds, nonce > 0);
    return () => history.stop();
  }, [creds, nonce]);
  const state = useThrottled<HistoryState | null>(hist.state && hist.state.user === creds.user && hist.state.source === creds.source ? hist.state : null, 1200);

  const today = todayKey();
  const act = useMemo(() => (state ? activity(state.entries) : null), [state]);
  const coveredFrom = state ? localParts(state.lo).day : null;
  const map = useMemo(() => (act ? heatmap(act.days, today, coveredFrom) : null), [act, today, coveredFrom]);
  const st = useMemo(() => (act ? streaks(act.days, today) : null), [act, today]);
  const monthly = useMemo(() => (act ? monthlyTopArtists(act.months, today) : null), [act, today]);
  const obsessions = useMemo(() => (recentTop.value && yearTop.value ? newObsessions(recentTop.value, yearTop.value) : undefined), [recentTop.value, yearTop.value]);
  const index = useMemo(() => libraryIndex(lib.artists, lib.albums), [lib.artists, lib.albums]);

  const refresh = () => { clearCache(); setNonce(n => n + 1); };
  const onArtist = api.nav.navigateToArtist;
  const onAlbum = api.nav.navigateToAlbum;
  const nowS = Math.floor(Date.now() / 1000);
  const i = info.value;
  const peakHour = act ? peakIndex(act.hours) : null;
  const peakDay = act ? peakIndex(act.weekdays) : null;
  const periodCrumb = PERIOD_COPY[period].crumb;
  const historyNote = state
    ? `${state.entries.length.toLocaleString()} scrobbles since ${fmtDate(state.lo)}${!state.done || hist.syncing ? ' · fetching' : ''}`
    : 'Loading your history';
  let n = 0;

  return (
    <div className="animate-fade-in pb-40">
      <header className="mb-14 select-none">
        <div className="flex items-start justify-between gap-8">
          <div className="min-w-0">
            <p className={`mb-3 flex items-center gap-2 ${crumb}`}>
              <ServiceMark id={creds.source} size={16} /> Plugins / Stats · {SOURCE_LABEL[creds.source]} · {creds.user}
            </p>
            <h1 className="text-7xl font-light tracking-tight text-white" style={serif}>Your listening</h1>
          </div>
          <div className="flex items-center gap-5 flex-shrink-0 pt-6">
            {all.length > 1 && (
              <div className="flex items-center gap-1 rounded-full border border-white/10 p-1">
                {all.map(c => (
                  <button key={c.source} onClick={() => onSource(c.source)}
                    className={`px-3 py-1 rounded-full text-[10px] font-mono uppercase tracking-wider transition-colors ${c.source === creds.source ? 'bg-white/10 text-white' : 'text-white/40 hover:text-white/80'}`}>
                    {SOURCE_LABEL[c.source]}
                  </button>
                ))}
              </div>
            )}
            <button onClick={refresh} className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-white/30 hover:text-white/70 transition-colors">
              <ArrowClockwise size={12} weight="bold" /> Refresh
            </button>
          </div>
        </div>
        <div className="mt-10 grid grid-cols-3 gap-8 max-w-3xl">
          <Figure value={i ? i.total.toLocaleString() : '–'} label="Scrobbles" />
          <Figure value={i?.since ? new Date(i.since * 1000).getFullYear().toString() : '–'} label={i?.since ? `Since ${fmtDate(i.since)}` : 'Since'} />
          <Figure value={i?.since ? Math.round(perDay(i.total, i.since, nowS)).toLocaleString() : '–'} label="Per day, on average" />
        </div>
        {info.error && !i && <p className="mt-4 text-[11px] font-mono text-amber-300/80">Couldn't reach {SOURCE_LABEL[creds.source]}: {info.error}</p>}
      </header>

      <div className="mb-10 flex items-center gap-1 rounded-full border border-white/10 p-1 w-fit">
        {PERIODS.map(p => (
          <button key={p} onClick={() => pickPeriod(p)}
            className={`px-3.5 py-1 rounded-full text-[10px] font-mono uppercase tracking-wider transition-colors ${
              p === period ? 'bg-purple-500/20 text-white ring-1 ring-inset ring-purple-400/40' : 'text-white/40 hover:text-white/80'}`}>
            {PERIOD_COPY[p].tab}
          </button>
        ))}
      </div>

      <div className="space-y-16">
        <section>
          <SectionHeader index={++n} title="Top artists" sub={periodCrumb} />
          {topArtists.value ? (topArtists.value.length ? <TopArtists artists={topArtists.value} index={index} onOpen={onArtist} /> : <Note>No scrobbles in this period.</Note>)
            : topArtists.error ? <Note>Couldn't load top artists: {topArtists.error}</Note> : <Block className="h-48 w-full bg-white/[0.03]" />}
        </section>

        <section>
          <SectionHeader index={++n} title="Top albums" sub={periodCrumb} />
          {topAlbums.value ? (topAlbums.value.length ? <TopAlbums albums={topAlbums.value} index={index} onOpen={onAlbum} /> : <Note>No albums in this period.</Note>)
            : topAlbums.error ? <Note>Couldn't load top albums: {topAlbums.error}</Note> : <Block className="h-48 w-full bg-white/[0.03]" />}
        </section>

        <section>
          <SectionHeader index={++n} title="Top tracks" sub={`${periodCrumb} · playable when in your library`} />
          {topTracks.value ? (topTracks.value.length ? <TopTracks tracks={topTracks.value} onPlay={api.audio.playTrack} /> : <Note>No tracks in this period.</Note>)
            : topTracks.error ? <Note>Couldn't load top tracks: {topTracks.error}</Note> : <Block className="h-64 w-full bg-white/[0.03]" />}
        </section>

        <section>
          <SectionHeader index={++n} title="New obsessions" sub="In your month, not in your year" />
          {obsessions === undefined ? (recentTop.error || yearTop.error ? <Note>Couldn't load your top artists.</Note> : <Block className="h-20 w-full bg-white/[0.03]" />)
            : obsessions.length === 0 ? <Note>Nobody new this month: your month's top artists are all in your year's top.</Note> : (
              <div className="grid grid-cols-2 lg:grid-cols-4 2xl:grid-cols-6 gap-2">
                {obsessions.map(a => {
                  const lib2 = index.artist(a.name);
                  const inner = (
                    <>
                      <ArtistImage artistName={a.name} src={lib2?.cover || a.image} alt="" className="h-10 w-10 rounded-full object-cover flex-shrink-0 ring-1 ring-white/5" />
                      <span className="min-w-0">
                        <span className={`block truncate text-sm text-white ${lib2 ? 'group-hover:text-purple-300 transition-colors' : ''}`}>{a.name}</span>
                        <span className="block text-[10px] font-mono uppercase tracking-wider text-white/25">{plays(a.plays)} this month</span>
                      </span>
                    </>
                  );
                  return lib2
                    ? <button key={a.name} onClick={() => onArtist(lib2.id)} className="group flex items-center gap-3 rounded-lg p-1.5 text-left hover:bg-white/[0.05] transition-colors min-w-0">{inner}</button>
                    : <div key={a.name} className="flex items-center gap-3 p-1.5 min-w-0">{inner}</div>;
                })}
              </div>
            )}
        </section>

        <section>
          <SectionHeader index={++n} title="When you listen" sub={historyNote} />
          {!act ? <div className="grid grid-cols-1 xl:grid-cols-2 gap-6"><Block className="h-48" /><Block className="h-48" /></div> : act.total === 0 ? (
            hist.syncing ? <Note>Fetching your scrobbles.</Note> : <Note>No scrobbles in the last year.</Note>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <Panel title="Hour of day">
                <ColumnChart values={act.hours} labels={act.hours.map((_, h) => (h % 6 === 0 ? hourLabel(h) : ''))}
                  titles={act.hours.map((v, h) => `${hourLabel(h)}: ${plays(v)}`)} highlight={peakHour} color={ACCENT} />
                {peakHour !== null && <p className="mt-5 text-[11px] text-white/30">Busiest around {hourLabel(peakHour)}: a {dayPart(peakHour)} listener.</p>}
              </Panel>
              <Panel title="Day of week">
                <ColumnChart values={act.weekdays} labels={WEEKDAYS} titles={act.weekdays.map((v, d) => `${WEEKDAYS[d]}: ${plays(v)}`)} highlight={peakDay} color={ACCENT} />
                {peakDay !== null && <p className="mt-5 text-[11px] text-white/30">Most scrobbles on {WEEKDAYS[peakDay]}.</p>}
              </Panel>
            </div>
          )}
        </section>

        <section>
          <SectionHeader index={++n} title="Your year" sub="Scrobbles per day" />
          {map ? <YearHeatmap map={map} /> : <Block className="h-32 w-full max-w-4xl bg-white/[0.03]" />}
          {hist.error && <p className="mt-3 text-[11px] font-mono text-amber-300/80">History paused: {hist.error}. Refresh to retry.</p>}
          {st && (
            <div className="mt-10 grid grid-cols-3 gap-8 max-w-3xl">
              <Figure value={st.current.toLocaleString()} label="Current streak, days" />
              <Figure value={st.longest.toLocaleString()} label={st.longestEnd ? `Longest, ended ${fmtDay(st.longestEnd)}` : 'Longest streak'} />
              <Figure value={st.activeDays.toLocaleString()} label="Days with music" />
            </div>
          )}
        </section>

        <section>
          <SectionHeader index={++n} title="Year in artists" sub="Most scrobbled, month by month" />
          {!monthly ? <Block className="h-32 w-full bg-white/[0.03]" /> : (
            <ol className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6 gap-x-8 gap-y-5">
              {monthly.map(m => {
                const lib2 = m.artist ? index.artist(m.artist) : null;
                return (
                  <li key={m.month} className="min-w-0 border-t border-white/5 pt-3">
                    <p className={crumb}>{m.label} {m.month.slice(0, 4)}</p>
                    {m.artist ? (
                      lib2
                        ? <button onClick={() => onArtist(lib2.id)} className="mt-1 block max-w-full truncate text-xl text-white hover:text-purple-300 transition-colors" style={serif}>{m.artist}</button>
                        : <p className="mt-1 truncate text-xl text-white/80" style={serif}>{m.artist}</p>
                    ) : <p className="mt-1 text-xl text-white/20" style={serif}>{state && state.lo > Date.parse(`${m.month}-28T00:00:00`) / 1000 ? 'Fetching' : 'Quiet'}</p>}
                    {m.artist && <p className="text-[10px] font-mono text-white/25">{plays(m.count)} of {m.total.toLocaleString()}</p>}
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <section>
          <SectionHeader index={++n} title="On this day" sub={new Date().toLocaleDateString(undefined, { month: 'long', day: 'numeric' })} />
          {!i?.since ? (info.error ? <Note>Needs your account's start date, which didn't load.</Note> : <Block className="h-24 w-full bg-white/[0.03]" />)
            : otd.value ? (otd.value.every(y => y.summary.count === 0) ? <Note>{otd.value.length ? 'Nothing scrobbled on this date in earlier years.' : 'Your first year: come back next year.'}</Note> : (
              <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-6">
                {otd.value.filter(y => y.summary.count > 0).map(y => (
                  <Panel key={y.year} title={`${y.year} · ${y.yearsAgo} year${y.yearsAgo === 1 ? '' : 's'} ago`}>
                    <p className="text-3xl font-light text-white" style={serif}>{plays(y.summary.count)}</p>
                    {y.summary.artists.length > 0 && <p className="mt-2 truncate text-sm text-white/50">{y.summary.artists.slice(0, 4).join(', ')}</p>}
                    <ul className="mt-4 space-y-1">
                      {y.summary.top.map(t => (
                        <li key={`${t.artist}|${t.track}`} className="flex items-baseline gap-2 text-xs min-w-0">
                          <span className="truncate text-white/70">{t.track}</span>
                          <span className="truncate text-white/30">{t.artist}</span>
                          {t.plays > 1 && <span className="ml-auto font-mono text-[10px] text-purple-300/70 flex-shrink-0">×{t.plays}</span>}
                        </li>
                      ))}
                    </ul>
                  </Panel>
                ))}
              </div>
            )) : otd.error ? <Note>Couldn't load earlier years: {otd.error}</Note> : <Block className="h-24 w-full bg-white/[0.03]" />}
        </section>
      </div>
    </div>
  );
};

// ─── Empty state ────────────────────────────────────────────────────

export const EmptyState: React.FC<{ onOpenScrobbler: () => void }> = ({ onOpenScrobbler }) => (
  <div className="animate-fade-in pb-40">
    <p className={crumb}>Plugins / Stats</p>
    <h1 className="mt-3 text-7xl font-light tracking-tight text-white" style={serif}>Your listening</h1>
    <div className="mt-16 max-w-xl">
      <p className="text-3xl font-light leading-snug tracking-tight text-white/75" style={serif}>
        Stats is built from your scrobbles. Connect Last.fm or ListenBrainz in the Scrobbler and this page fills with your top
        artists, albums and tracks, when you listen, and your year day by day.
      </p>
      <p className="mt-5 text-sm text-white/40">
        Your past Last.fm history shows up immediately once connected, including what Spotify scrobbled for you if you turned that on in Spotify.
      </p>
      <button onClick={onOpenScrobbler} className="mt-8 px-4 py-2 rounded-lg text-xs font-medium bg-purple-500 text-white hover:bg-purple-400 transition-colors">
        Open Scrobbler
      </button>
    </div>
  </div>
);

// ─── View ───────────────────────────────────────────────────────────

export const StatsView: React.FC = () => {
  const api = usePluginAPI();
  const { loading, all } = useCreds();
  const [pref, setPref] = useState<Source | null>(() => storage.get<Source>('source'));
  const creds = all.find(c => c.source === pref) ?? all[0] ?? null;
  // Stable identity per account, so effects keyed on it don't rerun every render.
  const stable = useMemo(() => creds, [creds?.source, creds?.user, creds?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (s: Source) => { setPref(s); storage.set('source', s); };

  if (loading) return <div className="pb-40"><p className={crumb}>Plugins / Stats</p></div>;
  if (!stable) return <EmptyState onOpenScrobbler={() => api.nav.navigateToPlugin(SCROBBLER_ID)} />;
  return <Dashboard key={`${stable.source}:${stable.user}`} creds={stable} all={all} onSource={pick} />;
};

export default StatsView;
