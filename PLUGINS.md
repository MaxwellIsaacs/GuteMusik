# Writing GuteMusik plugins

A plugin is a React page in the sidebar (`view`), plus optionally a panel in
Settings → Plugins (`settings`) and a headless background component (`service`).
It talks to the app only through `usePluginAPI()`.

```
npm run plugin:new night-notes            # importable-plugins/night-notes/ from plugin-template/
$EDITOR importable-plugins/night-notes/View.tsx
npx vitest run importable-plugins/night-notes
npm run plugin:build importable-plugins/night-notes
# Settings → Plugins: drop the folder, or night-notes.gutemusik
```

`plugin:build` bundles the plugin, loads it in a sandbox the way the app does,
and renders `view`, `settings` and `service` once with nothing playing and an
empty library. Wrong id, unknown icon, a render crash or an import from the app
tree fails the build with a message that says what to fix.

## Two kinds of plugin

| | Imported (`importable-plugins/<id>/`) | Built-in (`plugins/<id>/`) |
|---|---|---|
| Ships as | `index.js` + `manifest.json` (zip: `.gutemusik`) | part of the app build |
| May import | `@gutemusik/sdk`, `react`, npm packages, files in its folder | anything in the repo |
| Registered by | `registerPlugin(...)` in `index.tsx` | `export default` from `plugins/<id>/index.tsx`, listed in `plugins/index.ts` |
| Permissions | from manifest/definition (default: all) | always all |
| Install/remove | Settings → Plugins | edit `plugins/index.ts`; users can disable |

Write an imported plugin unless you need app internals (the library services,
`credentialStore`, a new Rust command). Built-ins follow the same definition
shape; read `plugins/liner-notes` (small) or `plugins/scrobbler` (view + settings + service).

## Files of an imported plugin

```
manifest.json    { "id", "name", "version", "description"?, "author"?, "permissions"? }
index.tsx        registerPlugin({ id, label, icon, view, settings?, service? })
View.tsx         the page component
*.ts             pure logic (unit-test this)
*.test.tsx       vitest; run in the repo's normal `npm test`
```

`id`: lowercase letters, digits, dashes; the same in `manifest.json` and
`registerPlugin`. It scopes storage keys and the route `Plugin:<id>`, so never change it.

## The definition (`PluginDefinition`, types.ts)

| Field | |
|---|---|
| `id`, `label` | id as above; label shows in the sidebar |
| `icon` | a ChromeIcon name (any `public/32x32/<name>.png`: `album`, `equalizer`, `heart`, `microphone`, `music-note`, `playlist`, `search`, `share`, `sliders`, `star`, ...) or a component `({ size, className }) => ...` (e.g. a `@phosphor-icons/react` icon) |
| `view` | the page. Required |
| `settings` | panel under the plugin's row in Settings → Plugins |
| `service` | renders `null`, lives as long as the plugin is enabled |
| `permissions` | overrides the manifest's list |
| `init`, `cleanup` | deprecated, never called. Use `service` |

## Lifecycle

1. **Startup**: the app runs each installed plugin's `index.js` once (own
   function scope, not a `<script>` tag). It must call `registerPlugin` with its
   manifest id. A throw or a missing/mismatched registration is reported in a toast.
2. **view** mounts when the user opens the page and unmounts on leaving it.
   Component state is lost; persist with `storage`.
3. **settings** mounts while Settings is open and the plugin is enabled.
4. **service** mounts at startup (if enabled) and unmounts when disabled. Do the
   work in `useEffect` and return a cleanup.
5. **Disable** (Settings toggle): hidden from the sidebar, service unmounted.
   The code stays loaded.
6. **Import again** with the same id: replaces the stored code. Module-level state
   from the old version lives until the app restarts.
7. **Crashes**: a view crash shows the app's error screen; a settings panel or
   service crash removes just that part, logged as `[plugin <id>] ... crashed`.

## Host API: `usePluginAPI()`

Call it in `view`, `settings` or `service` (anywhere else it throws). Full
JSDoc in `types.ts` (`PluginHostAPI`); `@gutemusik/sdk` re-exports every type.

| Namespace | Permission | Members |
|---|---|---|
| `audio` | `audio` | `state` {`currentTrack`, `isPlaying`, `currentTime`, `duration` (seconds), `volume` 0..1, `isMuted`, `isLoading`, `error`}, `getProgress()`, `playTrack(track, queue?)`, `pause`, `resume`, `togglePlay`, `next`, `previous`, `seek(s)`, `seekPercent(0..100)`, `setVolume`, `toggleMute`, `isShuffled`, `repeatMode`, `toggleShuffle`, `cycleRepeat` |
| `library` | `library` | `albums`, `artists`, `playlists`, `starredTracks`, `starredAlbums`, `queueTracks`, `serverState`, `refresh*()`, `addToQueue(track)`, `toggleStar(id, 'song'\|'album', current)`, `search(q)` + `searchResults`/`isSearching`/`clearSearch` (shared with the search bar) |
| `nav` | `nav` | `navigateToAlbum(id)`, `navigateToArtist(id)`, `navigateToPlugin(id)` |
| `ui` | `ui` | `toast(msg)`, `contextMenu(event, item, 'track'\|'album'\|'artist'\|'playlist')` |
| `storage` | always | `get<T>(key)` → `T \| null`, `set(key, value)`, `remove(key)`; JSON in localStorage, scoped to the plugin |
| `ipc` | `ipc` | `invoke(cmd, args)`, `listen(event, handler)` → unlisten. Raw Tauri; only commands in `src-tauri/src/lib.rs` |

Outside React: `createStorage(id)` from the SDK gives the same storage.

Data shapes: `Track` {`id`, `title`, `artist`, `album`, `albumId?`, `artistId?`,
`duration` ("4:24"), `cover?`, `liked`, `source?` 'navidrome'|'spotify'},
`Album`, `Artist`, `Playlist` in `types.ts`.

### Re-render rules

- In a **view**, the API object changes four times a second while playing
  (`currentTime`). Keep render cheap; `useMemo` derived lists.
- In **settings** and **service** there are no ticks: `state.currentTime` and
  `duration` read 0. Call `audio.getProgress()` when you need the position.
- A service re-renders on track and play/pause changes. Key effects on
  `audio.state.currentTrack?.id`, not on the whole API object.

## Permissions

`"permissions": ["audio", "library", "nav", "ui", "storage", "ipc"]` in
`manifest.json`. Omitted: all. A namespace you did not ask for becomes no-ops
(`ipc.invoke` rejects with "Permission denied"). Ask for what you use, so the
list tells the user what the plugin touches. This is a courtesy, not a sandbox:
imported code runs in the app's page and could reach `window.GuteMusik.invoke`
directly. Only install plugins you trust.

What that means in practice. An imported plugin has the same reach as the app's
own page: it can read your library, play and queue music, call any command the
app registers (including Spotify Web API calls on your account and the
downloader), read your saved server settings and use the network. What it
cannot do is start programs on your machine, because the app registers no
command that does:

- The terminal plugin's PTY is behind the `terminal` Cargo feature, off by
  default and never in a release build.
- The track-change command is stored and run by Rust. Setting a new one opens a
  native dialog that shows the command in full, and the webview has no access
  to that dialog, so a plugin can ask but cannot approve.
- The downloader passes its arguments to yt-dlp as an argument list (no shell)
  and only ever writes `NN-title.mp3` files inside `Artist/Album` folders.

A real sandbox (imported plugins in an isolated frame, talking to the app only
through the permissioned API) is planned. Until then, treat a plugin like a
browser extension with access to this app.

## Environment and limits

- **Styling**: Tailwind classes, but only ones present in the app's CSS. Classes
  in files inside this repo are picked up when the app is built; a plugin
  written after that may use a class nobody else uses, so use `style={{...}}`
  for anything unusual. The app is dark: white text at `/40`–`/60` opacity,
  `bg-white/[0.03]` panels, `border-white/5`.
- **Network**: `fetch` to any http(s) URL is allowed (CSP `connect-src`); the
  remote server must allow CORS. Images from http(s)/data URLs load.
- **No** `react-dom`, no second copy of React (the build maps `react` to the
  host's), no imports from app modules (build error), no inline `<script>`.
- **Storage** is synchronous localStorage: keep values small (KBs). Not for
  secrets.

## Testing

```tsx
import { renderToStaticMarkup } from 'react-dom/server';
import { withPluginAPI, createMockPluginAPI } from '@gutemusik/sdk/testing';

renderToStaticMarkup(withPluginAPI(<View />, { audio: { state: { currentTrack: track } } }));
```

`createMockPluginAPI(overrides)` is a complete inert API (nothing playing, empty
library, in-memory storage, IPC rejects); override any namespace partially.
Effects do not run under `renderToStaticMarkup`: put logic in plain functions
and test those directly. `plugin-template/View.test.tsx` shows both.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Toast "never called registerPlugin" | `index.tsx` does not call it, or it is behind a condition |
| "does not match manifest id" | `registerPlugin({ id })` differs from `manifest.json` |
| Build: "outside the plugin folder" | imported an app module; use the SDK or make it a built-in |
| `usePluginAPI must be used within a <PluginProvider>` | called outside view/settings/service, e.g. at module level |
| Plugin missing after import | the import toast said why; check the devtools console for `[Plugins]` |
| Class has no effect | Tailwind class not in the app CSS; use `style` |

## Legacy

- `window.GuteMusik` (`React`, hooks, `registerPlugin`, `usePluginAPI`,
  `invoke`, `listen`, `createElement`, and now `apiVersion`, `createStorage`,
  `jsxRuntime`) stays for hand-written JS plugins; `test-plugin/` is one.
- Imported views still receive the old `PluginViewProps` (`onToast`,
  `onPlayTrack`, ...); `importable-plugins/downloader` uses them. New code: `usePluginAPI()`.
