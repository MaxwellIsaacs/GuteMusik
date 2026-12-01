import { useState } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
import { addBookmark, formatTime, STORAGE_KEY, type Bookmark } from './bookmarks';

// The plugin page. usePluginAPI() gives playback (audio), the library, navigation,
// toasts and per-plugin storage. Style with Tailwind classes; the app is dark.
export function View() {
  const { audio, ui, storage } = usePluginAPI();
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => storage.get<Bookmark[]>(STORAGE_KEY) ?? []);
  const track = audio.state.currentTrack;

  const save = (next: Bookmark[]) => { setBookmarks(next); storage.set(STORAGE_KEY, next); };

  const bookmarkNow = () => {
    if (!track) return;
    const { currentTime } = audio.getProgress();
    save(addBookmark(bookmarks, track, currentTime));
    ui.toast(`Bookmarked ${track.title} at ${formatTime(currentTime)}`);
  };

  return (
    <div className="max-w-2xl py-6">
      <p className="text-[11px] uppercase tracking-[0.2em] text-white/40">Plugins / My Plugin</p>
      <h1 className="mt-2 text-4xl font-medium tracking-tight text-white">My Plugin</h1>

      <div className="mt-8 flex items-center gap-4">
        <button
          onClick={bookmarkNow}
          disabled={!track}
          className="rounded-full bg-white px-5 py-2.5 text-sm font-bold text-black transition-opacity disabled:opacity-30"
        >
          Bookmark this moment
        </button>
        <span className="text-sm text-white/50">
          {track ? `${track.title} · ${track.artist} · ${formatTime(audio.state.currentTime)}` : 'Nothing playing.'}
        </span>
      </div>

      {bookmarks.length === 0 ? (
        <p className="mt-10 text-sm text-white/30">No bookmarks yet.</p>
      ) : (
        <ul className="mt-10 divide-y divide-white/5">
          {bookmarks.map(b => (
            <li key={`${b.trackId}:${b.at}`} className="flex items-baseline gap-4 py-3 text-sm">
              <span className="w-12 font-mono text-white/40">{formatTime(b.at)}</span>
              <span className="text-white">{b.title}</span>
              <span className="text-white/40">{b.artist}</span>
            </li>
          ))}
        </ul>
      )}
      {bookmarks.length > 0 && (
        <button onClick={() => save([])} className="mt-6 text-xs text-white/40 hover:text-white">Clear</button>
      )}
    </div>
  );
}
