import React, { useEffect, useMemo, useState } from 'react';
import { DiceFive } from '@phosphor-icons/react';
import { usePluginAPI } from '../../context/PluginContext';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';
import { coverAt } from '../../utils/imageSize';
import { colorCache } from '../../utils/coverColorCache';
import { HSL, HUE_BUCKETS, HueBucket, Lab, MONO_LABEL, RGB, bucketOf, hslToRgb, nearestByColor, rgbToHsl, rgbToOklab, sortByColor, toHex } from '../../utils/coverColor';
import { ColorWheel } from './ColorWheel';
import { Album } from '../../types';
import { ScanProgress, coverScanner } from './scanner';

const crumb = 'text-[10px] font-mono uppercase tracking-[0.2em] text-white/30';
const serif = { fontFamily: 'var(--font-serif)' } as const;
const GRID_PAGE = 120;

interface Colored { album: Album; rgb: RGB }
interface LabItem extends Colored { lab: Lab }
type Mode = 'wheel' | 'swatches';

const DEFAULT_WHEEL: HSL = { h: 271, s: 0.6, l: 0.5 };
/** policy: the grid follows the wheel this long after the last drag/key step, so a drag does not re-sort per pointer move. */
const WHEEL_SETTLE_MS = 160;

/** Hue name for a colour, e.g. "Violet", or "Greys". */
const nameOf = (hsl: HSL) => {
  const b = bucketOf(hslToRgb(hsl.h, hsl.s, hsl.l));
  return b === 'mono' ? MONO_LABEL : HUE_BUCKETS[b].label;
};

const swatchColor = (hue: number) => `hsl(${hue} 62% 52%)`;

const onImgError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const img = e.target as HTMLImageElement;
  if (img.src !== PLACEHOLDER_COVER) img.src = PLACEHOLDER_COVER;
};

const Card: React.FC<{ item: Colored; onOpen: (id: string) => void }> = React.memo(({ item: { album, rgb }, onOpen }) => (
  <button onClick={() => onOpen(album.id)} className="group text-left min-w-0">
    <div className="relative aspect-square overflow-hidden rounded-lg bg-white/[0.04]" style={{ backgroundColor: toHex(rgb) }}>
      <img src={coverAt(album.cover, 180) || PLACEHOLDER_COVER} alt="" loading="lazy" decoding="async" onError={onImgError}
        className="absolute object-cover cover-zoom" />
    </div>
    <p className="mt-2 flex items-center gap-2 min-w-0">
      <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: toHex(rgb) }} />
      <span className="truncate text-sm text-white group-hover:text-purple-300 transition-colors">{album.title}</span>
    </p>
    <p className="truncate pl-4 text-xs text-white/40">{album.artist}</p>
  </button>
));

export const CoverColorsView: React.FC = () => {
  const api = usePluginAPI();
  const { albums } = api.library;
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [bucket, setBucket] = useState<HueBucket | null>(() => api.storage.get<HueBucket>('bucket'));
  const [limit, setLimit] = useState(GRID_PAGE);
  const [mode, setMode] = useState<Mode>(() => api.storage.get<Mode>('mode') ?? 'wheel');
  const [wheel, setWheel] = useState<HSL>(() => api.storage.get<HSL>('wheel') ?? DEFAULT_WHEEL);
  const [target, setTarget] = useState<HSL>(wheel);

  useEffect(() => {
    const t = setTimeout(() => { setTarget(wheel); setLimit(GRID_PAGE); api.storage.set('wheel', wheel); }, WHEEL_SETTLE_MS);
    return () => clearTimeout(t);
  }, [wheel]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = useMemo(() => albums.filter(a => a.cover).map(a => ({ id: a.id, cover: a.cover })), [albums]);

  useEffect(() => {
    const scanner = coverScanner();
    const unsub = scanner.subscribe(setProgress);
    scanner.start(items);
    return () => { unsub(); scanner.stop(); };
  }, [items]);

  // Re-derived when a batch lands (progress changes), not per cover.
  const colored = progress?.colored ?? 0;
  const groups = useMemo(() => {
    const cache = colorCache();
    const by = new Map<HueBucket, Colored[]>();
    for (const album of albums) {
      const rgb = cache.get(album.id);
      if (!rgb) continue;
      const b = bucketOf(rgb);
      const list = by.get(b);
      if (list) list.push({ album, rgb }); else by.set(b, [{ album, rgb }]);
    }
    return by;
  }, [albums, colored]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (b: HueBucket | null) => {
    setBucket(b);
    setLimit(GRID_PAGE);
    if (b === null) api.storage.remove('bucket'); else api.storage.set('bucket', b);
  };

  // OKLab of every read cover, once per batch, so a wheel change is one sort.
  const labs = useMemo<LabItem[]>(() => [...groups.values()].flat().map(c => ({ ...c, lab: rgbToOklab(c.rgb) })), [groups]);
  const nearest = useMemo(() => {
    if (mode !== 'wheel') return [];
    return nearestByColor(labs, c => c.lab, hslToRgb(target.h, target.s, target.l)).map(r => r.item);
  }, [labs, target, mode]);

  const switchMode = (m: Mode) => { setMode(m); setLimit(GRID_PAGE); api.storage.set('mode', m); };

  const randomColour = () => {
    if (mode === 'wheel') {
      if (!labs.length) return;
      const hsl = rgbToHsl(...labs[Math.floor(Math.random() * labs.length)].rgb);
      setWheel(hsl);
      setTarget(hsl);
      setLimit(GRID_PAGE);
      return;
    }
    const filled = [...groups.keys()].filter(k => k !== bucket);
    if (filled.length) pick(filled[Math.floor(Math.random() * filled.length)]);
  };

  const shown = useMemo(() => {
    if (bucket === null) return [];
    return sortByColor(groups.get(bucket) ?? [], c => c.rgb, bucket);
  }, [groups, bucket]);

  const max = Math.max(1, ...[...groups.values()].map(g => g.length));
  const pct = progress && progress.total ? Math.round(((progress.colored + progress.skipped + progress.failed) / progress.total) * 100) : 0;
  const bucketLabel = bucket === null ? '' : bucket === 'mono' ? MONO_LABEL : HUE_BUCKETS[bucket].label;

  const swatch = (b: HueBucket, label: string, bg: string) => {
    const n = groups.get(b)?.length ?? 0;
    const active = bucket === b;
    return (
      <button
        key={String(b)} onClick={() => pick(active ? null : b)} disabled={n === 0} title={`${label}: ${n} album${n === 1 ? '' : 's'}`}
        className="group flex flex-1 min-w-0 flex-col items-center gap-2 disabled:cursor-default"
      >
        <div className="flex h-24 w-full items-end">
          <div
            className={`w-full rounded-md transition-[opacity] ${active ? 'ring-2 ring-purple-400 ring-offset-2 ring-offset-black' : ''} ${n === 0 ? 'opacity-15' : 'opacity-80 group-hover:opacity-100'}`}
            style={{ height: `${Math.max(8, (n / max) * 100)}%`, background: bg }}
          />
        </div>
        <span className={`text-[10px] font-mono tabular-nums ${active ? 'text-purple-300' : 'text-white/40'}`}>{n}</span>
        <span className="text-[9px] font-mono uppercase tracking-wider text-white/25 truncate w-full text-center">{label}</span>
      </button>
    );
  };

  const grid = (list: Colored[], empty: string) => list.length === 0 ? <p className="text-sm font-mono text-white/40">{empty}</p> : (
    <>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-5">
        {list.slice(0, limit).map(c => <Card key={c.album.id} item={c} onOpen={api.nav.navigateToAlbum} />)}
      </div>
      {list.length > limit && (
        <button onClick={() => setLimit(l => l + GRID_PAGE)} className="mt-6 text-[10px] font-mono uppercase tracking-wider text-white/30 hover:text-white/70 transition-colors">
          Show {Math.min(GRID_PAGE, list.length - limit)} more
        </button>
      )}
    </>
  );

  const wheelHex = toHex(hslToRgb(wheel.h, wheel.s, wheel.l));
  const wheelSection = (
    <>
      <div className="mb-10 flex items-center gap-10">
        <ColorWheel value={wheel} onChange={setWheel} hueLabel={nameOf(wheel)} />
        <div className="min-w-0">
          <div className="mb-4 h-14 w-14 rounded-xl border border-white/10" style={{ backgroundColor: wheelHex }} />
          <p className="text-4xl tracking-tight text-white" style={serif}>{nameOf(wheel)}</p>
          <p className={`mt-2 ${crumb}`}>{wheelHex} · h {Math.round(wheel.h)}° · s {Math.round(wheel.s * 100)} · l {Math.round(wheel.l * 100)}</p>
          <p className="mt-4 max-w-xs text-xs text-white/40">Drag the ring for hue and the square for saturation and lightness, or use the arrow keys. Covers are ranked by perceptual distance.</p>
        </div>
      </div>
      <section>
        <div className="mb-6 flex items-baseline gap-4">
          <h2 className="text-2xl font-medium tracking-tight text-white">Nearest covers</h2>
          <span className={crumb}>{nearest.length} album{nearest.length === 1 ? '' : 's'} · closest first</span>
        </div>
        {grid(nearest, albums.length === 0 ? 'Your library is empty. Connect a source in Settings.' : 'No covers read yet.')}
      </section>
    </>
  );

  return (
    <div className="animate-fade-in pb-40">
      <header className="mb-10 flex items-end justify-between gap-8 select-none">
        <div className="min-w-0">
          <p className={`mb-3 ${crumb}`}>Colors · {progress ? `${progress.colored} of ${progress.total} covers read` : 'reading covers'}</p>
          <h1 className="text-7xl tracking-tight text-white mb-2" style={serif}>Browse by colour</h1>
          <p className="text-white/50 text-sm font-mono">Every cover in your library, sorted onto the colour wheel.</p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-3">
          <div role="radiogroup" aria-label="Picker" className="flex gap-1 rounded-full border border-white/10 p-1">
            {(['wheel', 'swatches'] as const).map(m => (
              <button key={m} role="radio" aria-checked={mode === m} onClick={() => switchMode(m)}
                className={`rounded-full px-4 py-1.5 text-[10px] font-mono uppercase tracking-[0.18em] transition-colors ${mode === m ? 'bg-purple-500/20 text-purple-200' : 'text-white/45 hover:text-white/80'}`}>
                {m === 'wheel' ? 'Wheel' : 'Swatches'}
              </button>
            ))}
          </div>
          <button onClick={randomColour} disabled={groups.size === 0}
            className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-sm text-white/80 hover:border-purple-400/50 hover:text-white disabled:opacity-40 transition-colors">
            <DiceFive size={14} /> Random colour
          </button>
        </div>
      </header>

      {progress && progress.total > 0 && pct < 100 && (
        <div className="mb-8">
          <div className="h-px w-full bg-white/10">
            <div className="h-px bg-purple-400/70 transition-[width] duration-500" style={{ width: `${pct}%` }} />
          </div>
          <p className={`mt-2 ${crumb}`}>{progress.paused ? 'Paused while the window is in the background' : `Reading covers in idle time · ${pct}%`}</p>
        </div>
      )}

      {mode === 'wheel' ? wheelSection : <>
      <div className="mb-3 flex gap-2">
        {HUE_BUCKETS.map(h => swatch(h.id, h.label, swatchColor(h.hue)))}
        <div className="w-3 flex-shrink-0" />
        {swatch('mono', MONO_LABEL, 'linear-gradient(to top, #0a0a0a, #8a8a8a, #f2f2f2)')}
      </div>
      </>}
      {progress && (progress.skipped > 0 || progress.failed > 0) && (
        <p className="mb-10 text-[11px] text-white/30">
          {progress.skipped > 0 && <>{progress.skipped} cover{progress.skipped === 1 ? '' : 's'} skipped: the image host sends no CORS headers, so the app may not read its pixels. </>}
          {progress.failed > 0 && <>{progress.failed} did not load; they are retried next time.</>}
        </p>
      )}

      {mode === 'wheel' ? null : bucket === null ? (
        <p className="mt-12 text-3xl font-light tracking-tight text-white/60 max-w-xl">
          {albums.length === 0 ? 'Your library is empty. Connect a source in Settings.' : 'Pick a colour to see its covers.'}
        </p>
      ) : (
        <section className="mt-10">
          <div className="mb-6 flex items-baseline gap-4">
            <h2 className="text-2xl font-medium tracking-tight text-white">{bucketLabel}</h2>
            <span className={crumb}>{shown.length} album{shown.length === 1 ? '' : 's'} · {bucket === 'mono' ? 'light to dark' : 'most vivid first'}</span>
          </div>
          {grid(shown, 'No covers in this colour yet.')}
        </section>
      )}
    </div>
  );
};

export default CoverColorsView;
