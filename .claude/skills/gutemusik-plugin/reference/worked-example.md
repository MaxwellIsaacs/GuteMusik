# Worked example: track-notes (view + settings + service)

A note per track, edited on the plugin page, optionally toasted when the track starts. Built and tested with this repo (`plugin:build` passes; `notes.test.ts` passes). Covers: manifest permissions, pure logic module over `storage`, a view, a settings panel, a headless service keyed on track id, and a unit test with `createMemoryStorage`.

## `manifest.json`

```json
{
  "id": "track-notes",
  "name": "Track Notes",
  "version": "0.1.0",
  "description": "A note per track; optionally shown when the track starts.",
  "permissions": ["audio", "nav", "ui", "storage"]
}
```

## `index.tsx`

```tsx
import { registerPlugin } from '@gutemusik/sdk';
import { View } from './View';
import { Settings } from './Settings';
import { Service } from './Service';

registerPlugin({
  id: 'track-notes',
  label: 'Track Notes',
  icon: 'playlist',
  view: View,
  settings: Settings,
  service: Service,
});
```

## `notes.ts`

```ts
import type { PluginStorageAPI, Track } from '@gutemusik/sdk';

export interface Note { trackId: string; title: string; artist: string; albumId?: string; text: string }
export type Notes = Record<string, Note>;

const NOTES = 'notes';
const TOAST_ON_PLAY = 'toastOnPlay';

export const readNotes = (s: PluginStorageAPI): Notes => s.get<Notes>(NOTES) ?? {};
export const readToastOnPlay = (s: PluginStorageAPI): boolean => s.get<boolean>(TOAST_ON_PLAY) ?? true;
export const writeToastOnPlay = (s: PluginStorageAPI, on: boolean) => s.set(TOAST_ON_PLAY, on);

/** Sets (or, for blank text, deletes) the note for `track`. Returns the new map. */
export function setNote(notes: Notes, track: Track, text: string): Notes {
  const next = { ...notes };
  if (text.trim()) next[track.id] = { trackId: track.id, title: track.title, artist: track.artist, albumId: track.albumId, text };
  else delete next[track.id];
  return next;
}

export const saveNotes = (s: PluginStorageAPI, notes: Notes) => s.set(NOTES, notes);
```

## `View.tsx`

```tsx
import { useState } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
import { readNotes, saveNotes, setNote } from './notes';

export function View() {
  const { audio, nav, storage } = usePluginAPI();
  const [notes, setNotes] = useState(() => readNotes(storage));
  const track = audio.state.currentTrack;

  const edit = (text: string) => {
    if (!track) return;
    const next = setNote(notes, track, text);
    setNotes(next);
    saveNotes(storage, next);
  };

  return (
    <div className="max-w-2xl py-6">
      <h1 className="text-4xl font-medium tracking-tight text-white">Track Notes</h1>
      {track ? (
        <textarea
          className="mt-8 w-full rounded-xl border border-white/5 bg-white/[0.03] p-4 text-sm text-white"
          rows={4}
          placeholder={`A note for ${track.title}`}
          value={notes[track.id]?.text ?? ''}
          onChange={e => edit(e.target.value)}
        />
      ) : (
        <p className="mt-8 text-sm text-white/40">Play something to write a note.</p>
      )}
      <ul className="mt-10 divide-y divide-white/5">
        {Object.values(notes).map(n => (
          <li key={n.trackId} className="py-3 text-sm">
            <button className="text-white hover:underline" disabled={!n.albumId} onClick={() => n.albumId && nav.navigateToAlbum(n.albumId)}>
              {n.title} · {n.artist}
            </button>
            <p className="text-white/50">{n.text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
```

## `Settings.tsx`

```tsx
import { useState } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
import { readToastOnPlay, writeToastOnPlay } from './notes';

export function Settings() {
  const { storage } = usePluginAPI();
  const [on, setOn] = useState(() => readToastOnPlay(storage));
  return (
    <label className="flex items-center gap-3 text-sm text-white/60">
      <input type="checkbox" checked={on} onChange={e => { setOn(e.target.checked); writeToastOnPlay(storage, e.target.checked); }} />
      Show the note when its track starts
    </label>
  );
}
```

## `Service.tsx`

```tsx
import { useEffect } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
import { readNotes, readToastOnPlay } from './notes';

/** Headless: toasts a track's note when that track starts. */
export function Service() {
  const { audio, ui, storage } = usePluginAPI();
  const trackId = audio.state.currentTrack?.id;
  useEffect(() => {
    if (!trackId || !readToastOnPlay(storage)) return;
    const note = readNotes(storage)[trackId];
    if (note) ui.toast(`Note: ${note.text}`);
  }, [trackId]); // only on track change, not on every API update
  return null;
}
```

## `notes.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { createMemoryStorage } from '@gutemusik/sdk/testing';
import type { Track } from '@gutemusik/sdk';
import { readNotes, saveNotes, setNote } from './notes';

const track = { id: 't1', title: 'Song', artist: 'Band', album: 'LP', duration: '3:00', bitrate: '', format: '', liked: false } as Track;

describe('notes', () => {
  it('sets, persists and clears a note', () => {
    const s = createMemoryStorage();
    saveNotes(s, setNote({}, track, 'great bridge'));
    expect(readNotes(s).t1.text).toBe('great bridge');
    expect(setNote(readNotes(s), track, '  ')).toEqual({});
  });
});
```

