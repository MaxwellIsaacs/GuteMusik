---
name: gutemusik-plugin
description: Write, test, build and install a GuteMusik plugin (a React page in the music client's sidebar, with optional Settings panel and headless background service) from a short description. Use when asked to make, scaffold, fix or extend a GuteMusik plugin, add something "as a plugin", or work in importable-plugins/, plugin-template/, plugin-sdk/ or plugins/.
---

# GuteMusik plugins

GuteMusik is a Tauri 2 + React 19 music client (Navidrome + Spotify). A plugin
is a `PluginDefinition`: a `view` page in the sidebar, optional `settings`
panel, optional headless `service`. All three reach the app through
`usePluginAPI()`. Full guide: `PLUGINS.md` (repo root). Contract types with
JSDoc: `types.ts` (section "Plugin Host API"). Do not invent API members: if it
is not in `PluginHostAPI`, it does not exist.

## Pick the kind

- **Imported** (default): lives in `importable-plugins/<id>/`, imports only
  `@gutemusik/sdk`, `react`, npm packages and its own files. Ships as a
  `.gutemusik` zip the user installs in Settings → Plugins.
- **Built-in**: only when it needs app internals (library services,
  `credentialStore`, a new Rust command). Lives in `plugins/<id>/`, default-exports
  the definition from `index.tsx`, is added to `frontendPlugins` in
  `plugins/index.ts`. Same API; may import app modules. Copy `plugins/liner-notes`
  (view only) or `plugins/scrobbler` (view + settings + service).

## Workflow (imported)

1. `npm run plugin:new <id>` (id: lowercase, digits, dashes). Creates
   `importable-plugins/<id>/` with `manifest.json`, `index.tsx`, `View.tsx`,
   `bookmarks.ts`, `View.test.tsx` (a working example; replace it).
2. Set `manifest.json` `permissions` to what you use: `audio`, `library`,
   `nav`, `ui`, `ipc` (`storage` is always granted, listing it is fine).
3. Put logic in plain `.ts` modules; keep components thin.
4. Edit `index.tsx`: `registerPlugin({ id, label, icon, view, settings?, service? })`.
   `id` must equal the manifest id.
5. Test: `npx vitest run importable-plugins/<id>`; typecheck: `npx tsc --noEmit`.
6. Build: `npm run plugin:build importable-plugins/<id>`. It bundles, loads the
   bundle like the app does, and renders view/settings/service once against an
   empty mock API. Fix every `error:` it prints. Do not hand-edit `index.js`.
7. Tell the user: Settings → Plugins, drop the folder or `<id>.gutemusik`.
   You cannot install it for them (it lives in the app's localStorage).

## The contract

```tsx
// index.tsx
import { registerPlugin } from '@gutemusik/sdk';
import { View } from './View';
registerPlugin({ id: 'my-id', label: 'My Label', icon: 'star', view: View });

// View.tsx
import { useState, useEffect } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
export function View() {
  const { audio, library, nav, ui, storage, ipc } = usePluginAPI();
  ...
}
```

- `icon`: a ChromeIcon name, i.e. a file in `public/32x32/` without `.png`
  (`album`, `download`, `equalizer`, `headphones`, `heart`, `microphone`,
  `music-folder`, `music-note`, `playlist`, `search`, `settings`, `share`,
  `shuffle`, `sliders`, `star`, ...), or a component `({ size, className })`.
  `@phosphor-icons/react` icons work as components (it is an npm package, so it gets bundled).
- JSX is fine (automatic runtime). `react` resolves to the host's React.
- Never import from the app tree (`../../services/...`) in an imported plugin:
  the build refuses it. Never import `react-dom`.

## Lifecycle

- App start: each installed `index.js` runs once in its own function scope and
  must call `registerPlugin` synchronously. No other top-level side effects.
- `view`: mounted while its page is open; state is lost on leave, so persist
  with `storage`.
- `settings`: mounted while Settings is open and the plugin is enabled.
- `service`: mounted while enabled, for the app's lifetime. Return `null`.
  Do work in `useEffect` with cleanup; key effects on primitive values
  (`audio.state.currentTrack?.id`), never on the API object.
- `init`/`cleanup` on the definition are dead (never called). Do not use them.

## Host API (cheat sheet; JSDoc in types.ts)

- `audio.state`: `currentTrack: Track | null`, `isPlaying`, `currentTime`,
  `duration` (seconds), `volume` (0..1), `isMuted`, `isLoading`, `error`.
  `audio.getProgress()` reads position without subscribing.
  Actions: `playTrack(track, queue?)`, `pause`, `resume`, `togglePlay`, `next`,
  `previous`, `seek(seconds)`, `seekPercent(0..100)`, `setVolume(0..1)`,
  `toggleMute`, `toggleShuffle`, `cycleRepeat`; `isShuffled`, `repeatMode`.
- `library`: `albums`, `artists`, `playlists`, `starredTracks`,
  `starredAlbums`, `queueTracks`, `serverState.isConnected`, `refreshAll()`,
  `addToQueue(track)`, `toggleStar(id, 'song'|'album', currentlyStarred)`,
  `search(q)` then `searchResults.{songs,albums,artists}` (shared with the app search bar).
- `nav`: `navigateToAlbum(id)`, `navigateToArtist(id)`, `navigateToPlugin(id)`.
- `ui`: `toast(msg)`, `contextMenu(e, item, 'track'|'album'|'artist'|'playlist')`.
- `storage`: `get<T>(key): T | null`, `set(key, value)`, `remove(key)`.
  Synchronous JSON in localStorage, scoped per plugin. Small values; no secrets.
- `ipc`: `invoke(cmd, args)`, `listen(event, cb)` resolves to unlisten. Only
  commands registered in `src-tauri/src/lib.rs`. Rarely needed.
- `Track`: `id`, `title`, `artist`, `album`, `albumId?`, `artistId?`,
  `duration` (display string "4:24"), `cover?` (URL), `liked`, `source?`
  (`'navidrome' | 'spotify'`). Album/Artist/Playlist: `types.ts`.
- Outside React: `createStorage(id)` from the SDK.

## Rules that bite

- Views re-render 4x/second while playing (progress ticks). Keep render cheap,
  `useMemo` heavy derivations. In settings/service `state.currentTime` is 0:
  use `audio.getProgress()`.
- A namespace without its permission is silent no-ops (ipc rejects). If a
  call "does nothing", check `manifest.json` permissions first.
- Tailwind: only classes already in the app's CSS are guaranteed. Prefer common
  ones (`text-white/60`, `bg-white/[0.03]`, `border-white/5`, `rounded-xl`,
  `px-4 py-2`, `text-sm`, `font-medium`, `flex`, `gap-4`, `grid`); use
  `style={{...}}` for anything unusual. Dark UI, no bright greens/gradients.
- `fetch` works for http(s) if the remote sends CORS headers.
- Storage keys persist across versions: change shapes compatibly.

## Testing

```tsx
import { renderToStaticMarkup } from 'react-dom/server';
import { withPluginAPI, createMockPluginAPI, createMemoryStorage } from '@gutemusik/sdk/testing';
const html = renderToStaticMarkup(withPluginAPI(<View />, {
  audio: { state: { currentTrack: track, isPlaying: true } },
  storage: createMemoryStorage(),
}));
```

Effects do not run in `renderToStaticMarkup`; test logic modules directly.
A `Track` literal needs `id, title, artist, album, duration, bitrate, format, liked`.
Done means: vitest green, `npx tsc --noEmit` clean, `plugin:build` prints `ok`.

## Worked example

`reference/worked-example.md`: `track-notes`, a note per track with a view,
a settings toggle and a service that toasts the note when the track starts.
It builds and its test passes; copy its shape.
