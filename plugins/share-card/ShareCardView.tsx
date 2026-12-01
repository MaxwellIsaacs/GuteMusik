import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CopySimple, DownloadSimple } from '@phosphor-icons/react';
import { usePluginAPI } from '../../context/PluginContext';
import { useLibrary } from '../../context/LibraryContext';
import { coverAt } from '../../utils/imageSize';
import { colorCache } from '../../utils/coverColorCache';
import { colorOfImage, loadImage } from '../../utils/coverSample';
import { RGB } from '../../utils/coverColor';
import { Track } from '../../types';
import { CardData, CardFormat, FORMATS, cardFileName, drawCard } from './draw';

const crumb = 'text-[10px] font-mono uppercase tracking-[0.2em] text-white/30';
const serif = { fontFamily: 'var(--font-serif)' } as const;

interface Art { cover: HTMLImageElement | null; rgb: RGB | null; blocked: boolean }

/** Cover (CORS) and its colour for `track`. `blocked`: the host refused CORS, so the card goes type-only. */
async function loadArt(track: Track): Promise<Art> {
  if (!track.cover || track.cover.startsWith('data:')) return { cover: null, rgb: null, blocked: false };
  const cached = track.albumId ? colorCache().get(track.albumId) : undefined;
  try {
    const img = await loadImage(coverAt(track.cover, 820, 1), true);
    let rgb: RGB | null = cached || null;
    if (!rgb) {
      const c = colorOfImage(img);
      if (c === 'tainted') return { cover: null, rgb: null, blocked: true };
      rgb = c;
      if (rgb && track.albumId) { colorCache().set(track.albumId, rgb); colorCache().flush(); }
    }
    return { cover: img, rgb, blocked: false };
  } catch {
    return { cover: null, rgb: cached || null, blocked: true };
  }
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('empty canvas'))), 'image/png');
    } catch (e) {
      reject(e); // SecurityError on a tainted canvas
    }
  });
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const canCopyImages = (): boolean =>
  typeof navigator !== 'undefined' && !!navigator.clipboard?.write && typeof ClipboardItem !== 'undefined';

export const ShareCardView: React.FC = () => {
  const api = usePluginAPI();
  const library = useLibrary();
  const track = api.audio.state.currentTrack;
  const [format, setFormat] = useState<CardFormat>(() => api.storage.get<CardFormat>('format') ?? 'portrait');
  const [art, setArt] = useState<Art | null>(null);
  const [year, setYear] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const trackKey = track ? `${track.id}|${track.cover ?? ''}` : '';

  // Year: from the merged library, else the album detail (read-only).
  useEffect(() => {
    setYear(undefined);
    if (!track?.albumId) return;
    const local = library.albums.find(a => a.id === track.albumId || a.alternates?.some(r => r.id === track.albumId));
    if (local?.year) { setYear(local.year); return; }
    let live = true;
    library.getAlbum(track.albumId).then(d => { if (live) setYear(d.album.year); }, () => {});
    return () => { live = false; };
  }, [track?.albumId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setArt(null);
    if (!track) return;
    let live = true;
    loadArt(track).then(a => { if (live) setArt(a); });
    return () => { live = false; };
  }, [trackKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const data: CardData | null = useMemo(() => track && ({
    title: track.title,
    artists: track.artists?.length ? track.artists.map(a => a.name).join(', ') : track.artist,
    album: track.album,
    year,
  }), [track, year]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data || !art) return;
    let live = true;
    // Playfair is self-hosted with font-display: swap; draw only once it is in.
    const ready = document.fonts
      ? Promise.all([document.fonts.load(`500 64px "Playfair Display"`), document.fonts.load(`500 22px ui-monospace`)]).then(() => document.fonts.ready).catch(() => undefined)
      : Promise.resolve();
    ready.then(() => {
      if (!live) return;
      const { w, h } = FORMATS[format];
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) drawCard(ctx, { format, data, cover: art.cover, rgb: art.rgb });
    });
    return () => { live = false; };
  }, [data, art, format]);

  const pickFormat = (f: CardFormat) => { setFormat(f); api.storage.set('format', f); };

  const blob = async (): Promise<Blob | null> => {
    const canvas = canvasRef.current;
    if (!canvas || !data) return null;
    try {
      return await canvasBlob(canvas);
    } catch {
      // Tainted after all: redraw type-only and export that.
      setArt(a => (a ? { ...a, cover: null, blocked: true } : a));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      drawCard(ctx, { format, data, cover: null, rgb: art?.rgb ?? null });
      return canvasBlob(canvas).catch(() => null);
    }
  };

  const save = async () => {
    if (!data || busy) return;
    setBusy(true);
    const b = await blob();
    setBusy(false);
    if (!b) { api.ui.toast("Couldn't render the card"); return; }
    const name = cardFileName(data, format);
    downloadBlob(b, name);
    api.ui.toast(`Saved ${name} to your Downloads folder`);
  };

  const copy = async () => {
    if (!data || busy) return;
    setBusy(true);
    const b = await blob();
    setBusy(false);
    if (!b) { api.ui.toast("Couldn't render the card"); return; }
    if (canCopyImages()) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]);
        api.ui.toast('Card copied to the clipboard');
        return;
      } catch { /* WebKitGTK may refuse image clipboard writes: fall through to a file */ }
    }
    const name = cardFileName(data, format);
    downloadBlob(b, name);
    api.ui.toast(`This window can't copy images, so ${name} went to your Downloads folder`);
  };

  const { w, h } = FORMATS[format];

  return (
    <div className="animate-fade-in pb-40">
      <header className="mb-10 flex items-end justify-between gap-8 select-none">
        <div className="min-w-0">
          <p className={`mb-3 ${crumb}`}>Share Card · {FORMATS[format].label} · {w}×{h}</p>
          <h1 className="text-7xl tracking-tight text-white mb-2" style={serif}>Now playing, framed</h1>
          <p className="text-white/50 text-sm font-mono">A card of the current track to post or send.</p>
        </div>
        {track && (
          <div className="flex items-center gap-3 flex-shrink-0">
            <div className="flex items-center gap-1 rounded-full border border-white/10 p-1">
              {(Object.keys(FORMATS) as CardFormat[]).map(f => (
                <button key={f} onClick={() => pickFormat(f)}
                  className={`px-3.5 py-1 rounded-full text-[10px] font-mono uppercase tracking-wider transition-colors ${
                    f === format ? 'bg-purple-500/20 text-white ring-1 ring-inset ring-purple-400/40' : 'text-white/40 hover:text-white/80'
                  }`}>
                  {FORMATS[f].label}
                </button>
              ))}
            </div>
            <button onClick={copy} disabled={!art || busy}
              className="flex items-center gap-2 rounded-full bg-purple-500/90 px-5 py-2 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-40 transition-colors">
              <CopySimple size={14} /> Copy image
            </button>
            <button onClick={save} disabled={!art || busy}
              className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-sm text-white/80 hover:border-purple-400/50 hover:text-white disabled:opacity-40 transition-colors">
              <DownloadSimple size={14} /> Save PNG
            </button>
          </div>
        )}
      </header>

      {!track ? (
        <p className="mt-12 text-3xl font-light tracking-tight text-white/60 max-w-xl">Play something and its card shows up here.</p>
      ) : (
        <div className="flex flex-col items-center">
          <canvas
            ref={canvasRef} width={w} height={h}
            className={`rounded-xl ring-1 ring-white/10 bg-black/40 ${art ? '' : 'opacity-40'}`}
            style={{ height: 'min(68vh, 760px)', width: 'auto', aspectRatio: `${w} / ${h}` }}
          />
          <p className={`mt-4 ${crumb}`}>
            {!art ? 'Drawing' : art.blocked ? "Type-only card: the cover's host doesn't allow exporting its image" : 'PNG · drawn locally, nothing uploaded'}
          </p>
        </div>
      )}
    </div>
  );
};

export default ShareCardView;
