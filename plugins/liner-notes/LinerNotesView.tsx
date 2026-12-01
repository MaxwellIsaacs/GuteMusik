import React, { useEffect, useMemo, useState } from 'react';
import { SpotifyLogo } from '@phosphor-icons/react';
import { useAudio, useAudioProgressRef } from '../../context/AudioContext';
import { lyricsQueryFor } from '../../services/lyrics';
import { Track } from '../../types';
import { cachedLinerNotes, LinerNotes, liveDeps, loadLinerNotes } from './data';
import { TrackQuery } from './match';
import { CreditRow, durationSeconds, releaseRows } from './parse';

// Liner Notes: an editorial panel for the playing track. Data loads once per
// track (debounced, so skipping through a queue does not queue MusicBrainz
// calls), renders step by step, and is cached; nothing polls or animates.

const crumb = 'text-[10px] font-mono uppercase tracking-[0.2em] text-white/30';
/** Wait this long after a track change before asking MusicBrainz; a skipped track costs nothing. */
const SETTLE_MS = 700;

type State = { key: string; notes?: LinerNotes; error?: boolean };

function toQuery(track: Track, duration: number): TrackQuery {
  const { artist, title } = lyricsQueryFor(track);
  return { title, artist, album: track.album || undefined, duration };
}

function useLinerNotes(track: Track | null): { notes?: LinerNotes; error?: boolean; retry: () => void } {
  const progress = useAudioProgressRef();
  const [nonce, setNonce] = useState(0);
  const query = useMemo(
    () => (track ? toQuery(track, progress.current.duration > 0 ? progress.current.duration : durationSeconds(track.duration)) : null),
    [track?.id], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const key = track?.id ?? '';
  const [state, setState] = useState<State>(() => ({ key, notes: query ? cachedLinerNotes(query) : undefined }));

  useEffect(() => {
    if (!query) { setState({ key }); return; }
    const warm = cachedLinerNotes(query);
    setState({ key, notes: warm });
    if (warm) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      loadLinerNotes(query, liveDeps, notes => { if (!ctl.signal.aborted) setState({ key, notes }); }, ctl.signal).then(
        notes => { if (!ctl.signal.aborted) setState({ key, notes }); },
        err => { if (!ctl.signal.aborted && err?.name !== 'AbortError') setState(s => ({ key, notes: s.key === key ? s.notes : undefined, error: true })); },
      );
    }, SETTLE_MS);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [query, key, nonce]);

  const current = state.key === key ? state : { key, notes: query ? cachedLinerNotes(query) : undefined };
  return { notes: current.notes, error: current.error, retry: () => setNonce(n => n + 1) };
}

// ─── Pieces ─────────────────────────────────────────────────────────

const SectionHeader: React.FC<{ index: number; title: string; sub?: string }> = ({ index, title, sub }) => (
  <div className="mb-5 flex items-baseline gap-4 border-b border-white/[0.06] pb-3">
    <span className="text-[10px] font-mono text-purple-300/70 tabular-nums">{String(index).padStart(2, '0')}</span>
    <h2 className="font-serif text-3xl tracking-tight text-white">{title}</h2>
    {sub && <span className={`${crumb} truncate`}>{sub}</span>}
  </div>
);

const Pending: React.FC<{ what: string }> = ({ what }) => <p className={crumb}>{what}</p>;

const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="text-sm font-mono text-white/40">{children}</p>
);

/** One booklet line: mono uppercase key, mono value. */
const Row: React.FC<{ k: string; children: React.ReactNode }> = ({ k, children }) => (
  <div className="grid grid-cols-[9.5rem_minmax(0,1fr)] gap-4 border-b border-white/[0.04] py-2">
    <dt className="pt-[3px] text-[10px] font-mono uppercase tracking-[0.2em] text-white/35">{k}</dt>
    <dd className="text-[13px] font-mono leading-relaxed text-white/85">{children}</dd>
  </div>
);

const Credits: React.FC<{ rows: CreditRow[] }> = React.memo(({ rows }) => (
  <dl>{rows.map(r => <Row key={r.role} k={r.role}>{r.names.join(', ')}</Row>)}</dl>
));

const Message: React.FC<{ children: React.ReactNode; sub?: React.ReactNode }> = ({ children, sub }) => (
  <div className="flex min-h-[40vh] flex-col items-start justify-center gap-4">
    <p className="max-w-3xl font-serif text-4xl leading-tight tracking-tight text-white/40">{children}</p>
    {sub}
  </div>
);

// ─── View ───────────────────────────────────────────────────────────

export const LinerNotesView: React.FC = () => {
  const { state } = useAudio();
  const track = state.currentTrack;
  const { notes, error, retry } = useLinerNotes(track);

  const release = notes?.release;
  const year = (release?.firstReleased ?? release?.date)?.slice(0, 4);
  const heading = release?.title || track?.album || track?.title || 'Liner Notes';
  const byline = [release?.artist || track?.artist, year].filter(Boolean).join(' · ');
  const loading = !!track && !error && (!notes || !notes.done);

  const header = (
    <header className="mb-12 select-none">
      <p className={`mb-3 flex min-w-0 items-center gap-2 ${crumb}`}>
        {track?.source === 'spotify' && <SpotifyLogo size={12} weight="fill" className="flex-shrink-0 text-white/40" />}
        <span className="truncate">Liner Notes{track ? ` · ${track.title}` : ''} · MusicBrainz</span>
      </p>
      <h1 className="mb-2 font-serif text-6xl xl:text-7xl tracking-tight text-white">{heading}</h1>
      {track && <p className="truncate text-sm font-mono tracking-wide text-white/50">{byline}</p>}
    </header>
  );

  if (!track) {
    return (
      <div className="animate-fade-in pb-40">
        {header}
        <Message>Play something and its credits, release and story appear here.</Message>
      </div>
    );
  }

  if (error && !notes) {
    return (
      <div className="animate-fade-in pb-40">
        {header}
        <Message sub={<button onClick={retry} className="text-sm font-mono text-purple-300 hover:text-purple-200 transition-colors">Try again</button>}>
          Couldn't reach MusicBrainz.
        </Message>
      </div>
    );
  }

  if (notes?.status === 'none') {
    return (
      <div className="animate-fade-in pb-40">
        {header}
        <Message sub={<p className={crumb}>Liner notes come from MusicBrainz and Wikipedia</p>}>
          MusicBrainz has no entry for “{track.title}” by {track.artist} yet.
        </Message>
      </div>
    );
  }

  const story = notes?.story;
  const rows = release ? releaseRows(release) : [];
  let n = 0;

  return (
    <div className="animate-fade-in pb-40">
      {header}
      <div className="grid grid-cols-1 gap-16 xl:grid-cols-[minmax(0,1fr)_30rem]">
        <section className="min-w-0">
          <SectionHeader index={++n} title={story?.about === 'artist' ? 'The artist' : 'The story'} sub={story ? `Wikipedia · ${story.title}` : undefined} />
          {story ? (
            <article className="max-w-2xl">
              <p className="font-serif text-2xl leading-[1.5] text-white/80 first-letter:float-left first-letter:mr-3 first-letter:font-serif first-letter:text-7xl first-letter:leading-[0.85] first-letter:text-purple-300">
                {story.extract}
              </p>
              <p className={`mt-6 ${crumb}`}>Text from Wikipedia, CC BY-SA</p>
            </article>
          ) : story === null ? (
            <Note>Wikipedia has no article for this album or artist.</Note>
          ) : (
            <Pending what={notes ? 'Looking for the album story' : 'Asking MusicBrainz'} />
          )}
        </section>

        <aside className="min-w-0 space-y-14">
          <section>
            <SectionHeader index={++n} title="Credits" sub={notes?.recording ? `“${notes.recording.title}”` : undefined} />
            {!notes ? <Pending what="Asking MusicBrainz" />
              : notes.credits.length ? <Credits rows={notes.credits} />
              : loading ? <Pending what="Reading the album credits" />
              : <Note>MusicBrainz lists no credits for this recording yet.</Note>}
          </section>

          <section>
            <SectionHeader index={++n} title="Release" />
            {release ? <dl>{rows.map(r => <Row key={r.key} k={r.key}>{r.value}</Row>)}</dl>
              : release === null ? <Note>No release on MusicBrainz for this recording.</Note>
              : <Pending what="Looking up the release" />}
          </section>

          {notes && notes.links.length > 0 && (
            <section>
              <SectionHeader index={++n} title="Links" sub="Select to copy" />
              <dl>
                {notes.links.map(l => (
                  <Row key={l.url} k={l.label}>
                    <span className="select-all break-all text-purple-300/80">{l.url}</span>
                  </Row>
                ))}
              </dl>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
};
