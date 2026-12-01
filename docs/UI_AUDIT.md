# UI audit: jitter, speed, polish

Diagnosis pass on `grenade/perf` (2026-11-25). Goal: find why the app feels
"a little glitchy, jitters" and slower than it should, with evidence, and rank
the fixes. No rewrite was done; one surgical fix was landed (see end).

## How this was measured

- **Real app** (debug build, WebKitGTK 2.54.1, Wayland/sway, 8 cores):
  per-process and per-thread CPU with `top`, RSS from `/proc`, the app log.
- **Firefox harness**: the frontend served by a second vite with the Tauri IPC
  mocked from the cached snapshots in
  `~/.local/share/app.gutemusik.player/library/*.json` (200 albums, 91
  artists, 418 liked tracks, 90 playlists), the mock emitting `audio:state`
  at the same 4 Hz as the Rust engine. React commits and rendered components
  were counted through `__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot`,
  frame times from `requestAnimationFrame` gaps, JS attribution from the
  Firefox profiler (1 ms sampling). Firefox numbers measure React/JS cost;
  WebKit paint cost is inferred from CPU on the real app and from what is
  known to be expensive in WebKitGTK (backdrop-filter, blur, blend modes).
- **Static audit** of every view/component for CSS and React hazards.

Screenshots: `~/.firefox-devtools-mcp/output/gm-{discover,collection,artists,artist-hover}.png`.
Profile: `/tmp/gm-harness/profile-play.json`.

## Headline numbers

| Scenario | Measurement |
|---|---|
| Collection view, idle (mock paused) | 0 React commits in 10 s. Good. |
| Collection view, playing | **4 commits/s** (one per `audio:state` tick). Each tick: a **66 ms frame** (16 of 209 frames over 20 ms in 4 s, p99 66 ms). The profiler attributes 22% of wall time to `performWorkOnRoot`, almost all in `LibraryView` → `AlbumCard` (memo, defeated) → `SourceDot`/`ArtistLink`, plus `Sidebar`, `TemporalDock`, `App`. Paint: 50 samples of 6700. |
| Artist index, playing | 10 commits in 2.2 s, 36 components re-rendered per tick: App, Sidebar (5 NavItem + 15 ChromeIcon), PlayerCapsule, Toast, ContextMenu, ArtistView, header icons. |
| Collection scroll (24 px/frame, before fix) | **136 commits in 138 frames**, 57,200 component renders in 3 s, 40/138 frames over 20 ms, p90 33 ms. |
| Collection scroll (after the landed fix) | 23 commits, 10,500 renders, 8/167 frames over 20 ms, p90 17 ms. The remaining commits are year groups mounting; each still re-renders every mounted card. |
| Artist row hover | 3 commits, one 66 ms frame when the preview card (backdrop blur 80 px) and the full-window wash mount. |
| Real app, playing a Navidrome FLAC, window on another workspace | `app` 30–37% CPU (three `cpal_alsa` threads: 31+26+20%), `WebKitWebProcess` **20–26% CPU while not visible** (three threads at ~13% each). Idle, not playing: WebKit 0–1%, app 12%. |
| Real app memory | WebKitWebProcess RSS **1.17 GB** (896 MB anon), app 439 MB, network process 96 MB. |
| Production bundle (`vite build`) | main 524 kB (136 kB gz), lyrics chunk 260 kB + 88 kB CSS, jszip 98 kB. `dist/` is **14 MB**: `public/512x512` icons 7.3 MB + `logo.png` 1.5 MB (2048×2048, rendered at 28 px). |

## Jank / jitter (ranked by felt impact)

### J1. The whole UI re-renders four times a second while anything plays

Evidence: 4 commits/s and 66 ms frames on Collection while playing; the Firefox
profile puts 22% of wall time in React render for LibraryView's cards. 36–400+
components per tick depending on the view. On the real app this is the
20–26% CPU the webview burns while hidden.

Root cause: `context/AudioContext.tsx:137-149` writes a new `state` object per
`audio:state` event (250 ms, `engine.rs:285`, `spotify.rs:495`). `App.tsx:107`
calls `useAudio()` for `isPlaying`/`volume` only, so **App** re-renders, and
`renderView()` (App.tsx:467-566) hands every view fresh inline lambdas
(`onPlayTrack={(track, queue) => …}`, `onNavigateToAlbum={(id) => navigate(…)}`),
as do `Sidebar` (611) and `PlayerCapsule` (659). That defeats every
`React.memo` downstream (`LibraryView` `AlbumCard` line 72, Discover
`AlbumTile`/`ArtistTile` 98/124). `ArtistView:315`, `AlbumView:28`,
`PlaylistView:26`, `QueueView:23`, `DiscoverView:148` also subscribe to the
whole context but need only `currentTrack.id`/`isPlaying`; only
`PlayerCapsule`, `FullScreenPlayer` and a QueueView progress bar need
`currentTime`. `previous()` (AudioContext.tsx:339) depends on `state.currentTime`,
so it, and everything memoised on it, is also recreated every tick.

Fix: split the context into `AudioState` (track, isPlaying, volume, mute,
loading, error) and `AudioProgress` (currentTime, duration), or expose a
`useAudioProgress()` built on `useSyncExternalStore` with a selector. Read
`currentTime` in `previous()` from a ref. Wrap App's view callbacks in
`useCallback` (they only need `navigate`, `playTrack`, `showToast`, all
already stable) and memo the views. Bail out in the listener when the
payload is identical. Effort: half a day. This is the single biggest lever.

### J2. Collection scroll committed React on every frame (fixed)

`views/LibraryView.tsx:355` set a new `Set` on every scroll rAF, so each
scroll frame re-rendered the view and all ~65 mounted cards. Landed: bail out
when the set is unchanged (numbers above). Still open in the same handler:
`setGridCols` every frame (same value, React bails), and the inline
`cardRef={el => …}` (LibraryView.tsx:583, 638) plus App's inline `onPlay…`
props mean a year group mounting re-renders every card. Make `cardRef` a
stable callback and the card memo will hold. Effort: 30 min.

### J3. Progress bar animates layout properties at 4 Hz, inside a backdrop-blurred, fixed capsule

`PlayerCapsule.tsx:376,380`: `width: ${progress}%` and `left: calc(…)` change
every tick; the capsule (321) has `backdrop-blur-2xl`, a
`shadow-[0_30px_60px_rgba(0,0,0,0.8)]` and `transition-all duration-500`, and
is `position: fixed` over scrolling content. In WebKitGTK a backdrop-filter
element must re-sample what is behind it whenever either side changes, so
every tick and every scroll frame repaints the blur. Same width-% pattern in
`FullScreenPlayer.tsx:279`, `QueueView.tsx:170`, `MiniPlayer.tsx:236`.
Fix: `transform: scaleX(p)` with `transform-origin: left` on a
`will-change: transform` fill, thumb via `translateX`; drop
`transition-all` (it also animates the shadow). Consider an opaque or
near-opaque capsule (`bg-[#0a0a0a]/95`) without backdrop blur; the blur is
barely visible over a #050505 page. Effort: 1 h.

### J4. Artist index hover: layout-animating rows, a full-window image wash and an 80 px backdrop blur

`src/index.css:93-117`: `.artist-row::before` transitions `width`, and
`.artist-row:hover > div` transitions `padding-left` (layout properties, each
hover reflows the list). `ArtistView.tsx:776-788` mounts a full-window
`position: fixed` `<img>` with a CSS `filter` (index.css:81-86) and swaps its
`src` on every row (`hoveredArtist`, not the debounced `previewArtistId`),
and `hooks/useArtistBackground.ts` fires a fanart lookup per hovered row.
`.artist-preview-card` (index.css:141-149) is `backdrop-filter: blur(80px)`
plus a 100 px shadow over that wash, and its enter animation animates
`filter: blur`. Measured: a 66 ms frame on popup mount in Firefox; in WebKit
the blur is the single most expensive paint in the app. Also
`ArtistView.tsx:398/491` recreates `sortedLetters` every render and uses it
as an effect dependency, so in ABC mode the IntersectionObserver is torn down
and rebuilt on every render (4 Hz while playing).
Fix: `transform: translateX/scaleX` for the row reveal, drive the wash from
`previewArtistId`, crossfade two stacked imgs, remove the CSS filter, make the
card near-opaque with a ≤24 px shadow, `useMemo(sortedLetters)`. Effort: 2 h.

### J5. Sidebar collapse animates `width`

`components/Sidebar.tsx:86` `transition: width 150ms` reflows `<main>` and the
whole view on every frame of the collapse; NavItems use `transition-all` with
padding changes (25, 47). PlayerCapsule follows with `transition: left`
(PlayerCapsule.tsx:296). Fix: snap the width, animate an inner panel with
`transform`/`clip-path`, and move the capsule with `transform`. Effort: 1 h.

### J6. Permanent animations and filters keep the compositor busy

`DiscoverView.tsx:226` hero `<img>` with `blur-3xl scale-125` (a 64 px blur
on an image, repainted on hover scale); `:130` every artist tile has a
permanent `grayscale-[35%]` and transitions `filter`; skeletons pulse
~150–170 elements at once (190-219); `FullScreenPlayer.tsx:217-225` four
35–60 vw orbs with `blur-[60px]`/`blur-[80px]`; `Toast.tsx:9-12` an
`animate-pulse` dot that runs forever at opacity 0; `MiniPlayer.tsx:217`
`animate-pulse` on the art for the whole playback. Fix: pre-blur via a tiny
upscaled image or `radial-gradient`s, one shimmer per skeleton container,
unmount hidden animated elements. Effort: 2 h.

## Speed

### S1. Startup

ARCHITECTURE.md: first `library_get` at +3.3 s after launch, of which ~2.5 s
is webview + vite dev-server module load. In production the JS is one 524 kB
chunk (136 kB gz) from the custom protocol, so expect well under 1 s to first
paint; the remaining dev-only cost is HMR module graph (hundreds of requests).
Not measured here (no release build; `target/release` would not fit the task's
disk budget comfortably). Cheap wins regardless:
- `src/index.css:1` imports Playfair Display from Google Fonts. Render-blocking,
  network-dependent, FOUT on every cold start in dev, and in a production build
  the CSP (`style-src 'self' 'unsafe-inline'`, `font-src 'self' data:`)
  blocks both the stylesheet and the font files, so the serif headings
  silently fall back to Georgia. Self-host the woff2 with `font-display: swap`
  and add a `--font-serif` token instead of the 10 inline `fontFamily` styles.
- `public/logo.png` 1.5 MB / 2048² for a 28 px sidebar mark; 512×512 chrome
  icons (7.3 MB) shipped in the bundle but only `pickDir()` ≤128 is ever used
  at 1× DPR. Ship a 64 px logo and drop 256/512 (or make them SVG).
- `lyrics` chunk (260 kB + 88 kB CSS, xterm included) is loaded on demand;
  fine. jszip (98 kB) is only for plugin import: lazy-import it.

### S2. Images

- Every card gets a full-size cover: Spotify `largestImage` (640 px,
  `services/library/spotifySource.ts:97,108,120`) in 36–180 px boxes;
  Navidrome always `size=300` (`services/subsonic.ts:383`) from 40 px rows to
  the 384 px hero (blurry at 2×). Add size variants: ~96 rows, 300 cards,
  600 heroes; Spotify has 64/300/640.
- `LibraryView.tsx:281-301` warms **every** cover with `new Image()` on each
  `baseAlbums` change (200 decodes competing with the visible ones; also
  re-runs after `useEnrichedAlbums` resolves).
- Missing `loading="lazy"`: `PlaylistView.tsx:486` (a 2,000-track playlist
  starts 2,000 requests), `QueueView.tsx:254`, `SearchView.tsx:161`,
  `ArtistView.tsx:167/225`. LibraryView cards are windowed, so fine.
- No disk image cache behind a custom scheme yet (ARCHITECTURE "left on the
  table"); repeat cold starts refetch covers through WebKit's HTTP cache only.

### S3. Spinners and layout shift for data that is already known

`ArtistView.tsx:947-953`, `AlbumView.tsx:83-90`, `PlaylistView.tsx:247-253`
replace the page with a spinner while the detail fetch runs even though
title/cover/artist are already in the merged library; the hero then pops in.
`SearchView.tsx:28-35` swaps results for a spinner on each remote search
round. `DiscoverView` skeletons show 6 track rows but content shows 12
(193-203 vs 152). Render heroes immediately from the list data, keep old
results during refresh, size skeletons to content. This is the biggest
"feels like a web app" tell.

### S4. Per-item network fan-out

`ArtistView.tsx:215` runs `useAlbumInfo` (MusicBrainz → Discogs → Last.fm →
TheAudioDB → Wikidata chain, rate-limited ~1 s per source) for every album
card just to label release type, which `releaseSection()` already provides;
50 releases = 50+ chained requests that also delay the page's own bio/image
lookups. `hooks/useArtistImage.ts:57-79` never honours negative results, so
artists with no photo are looked up across 4 sources on every mount.
`useEnrichedAlbums` hits iTunes per year-less album on every library change
(`hooks/useAlbumYears.ts`). `hooks/useArtistBackground.ts` fetches per
hovered row. Fix: delete the per-card lookup, cache negatives with a TTL,
debounce the background, move year/info enrichment into the Rust snapshot.

### S5. Unvirtualised lists

Artist index rows (`ArtistView.tsx:736-769`, whole merged library, inline
non-memo rows re-rendered on every hover because `hoveredArtist` is parent
state), playlist tracks (`PlaylistView.tsx:456-552`), queue
(`QueueView.tsx:227-294`), FullScreenPlayer "Up Next" renders the entire queue
(412-435). `useVirtualRows` already exists; apply it.

### S6. Lyrics fetched twice per track

`FullScreenPlayer.tsx:110` depends on `duration`, which goes 0 → real after
load, so lyrics load twice and "Loading lyrics…" flashes. Read duration from a
ref.

### S7. Rust side: audio output threads

While playing a FLAC the `app` process sits at 30–37% CPU, nearly all in
three `cpal_alsa` threads (31/26/20%). Debug build, so decoding is slow, but
three busy output threads suggests the rodio sink/stream is created more than
once or the ALSA period is tiny. Check `engine.rs:226` (one
`OutputStream::try_default()` per audio thread), `audio_preload` paths, and
compare in a release build before touching it. Not UI, but on a laptop it
steals the cores the compositor needs.

## Visual polish

- **Player capsule overflows the window** below ~1180 px width: `left: calc(50% + (sidebar+24)/2)` with `max-w-4xl` (896 px) and `translateX(-50%)` (PlayerCapsule.tsx:295-296); window `minWidth` is 900, so at min size the heart/volume/expand buttons are clipped (see `gm-collection.png`). Constrain width to `calc(100% - sidebar - 2*gap)`.
- No `focus-visible` styles anywhere; keyboard users get no ring (only 4 `focus:` input styles in PlaylistView). Context menu has no Escape/arrow handling or focus management and pops in with no transition; its flip logic assumes 300 px height (ContextMenu.tsx:51-60).
- Transition systems fight: `.artist-detail-view img { transition: opacity .7s, transform .8s }` overrides Tailwind durations on covers; `.album-card-item:hover translateY(-2px)` and `group-hover:scale-[1.03]` run at once; `hover:scale-110` vs `button:active scale(.97)` (ArtistView.tsx:228/238, index.css:155-177).
- Dead/undefined animation classes: `album-view-enter`, `album-art-enter`, `album-info-enter`, `tracklist-enter` (AlbumView), `animate-in slide-in-from-bottom` (FullScreenPlayer.tsx:214, App.tsx:56/79, AlbumArt.tsx:94): nothing animates, and per-row `animationDelay` is set for nothing.
- Equalizer uses Tailwind `bounce` (translateY) in AlbumView/PlaylistView/QueueView, not the `eq-bar` scaleY keyframes defined in index.css:48.
- Typography tokens drift: `text-7xl font-medium tracking-tighter` headers vs `text-5xl` in Search, mono crumbs at `text-[9px]/[10px]/[11px]` with `tracking-wider`/`[0.2em]`/`[0.3em]`, section labels `text-xs font-bold tracking-widest` vs `text-[10px] font-mono tracking-[0.3em]`. Discover hero is sans, Artist/Album heroes serif. Define 3 header sizes and 1 label style.
- States with no feedback: Album like button never shows `album.liked` (AlbumView.tsx:196); Artist like is local-only (ArtistView.tsx:1052); Queue Shuffle/Repeat/Save only toast (QueueView.tsx:108, 201-206); Search album hover "play" navigates instead (SearchView.tsx:125-130); Playlist "All" button has `hover:scale-105` and does nothing (140).
- Toast text vanishes before the pill fades (Toast.tsx:12). Context menu items invert to `bg-white text-black` on hover: harsh. MiniPlayer thumbnails use `imageRendering: pixelated` (312).
- Queue drag indicator uses `border-t-2` (QueueView.tsx:239), shifting rows while dragging.
- `artist-preview-popup` overlaps the list text it was summoned from (see `gm-artist-hover.png`); anchor it to the right gutter above the fold or dim the list.
- Sidebar: double-click anywhere (including a nav item) collapses it (Sidebar.tsx:87); collapsed "New Playlist" lacks the hover transition the expanded one has.

## WebKitGTK-specific

- WebKitGTK 2.54.1, mesa 26.2; no `WEBKIT_*`/`GDK_*` overrides in the app's environment, so the default DMA-BUF renderer and GPU process are in use. Nothing to change there; the costs are in content.
- Backdrop filters: `PlayerCapsule` (always on screen, over scrolling content), `.artist-preview-card` blur(80px), `FullScreenPlayer` volume popup mounted at opacity 0 with `backdrop-blur-xl` (445-462), `NewPlaylistWizard` `backdrop-blur-xl`, `AlbumArt` popup. WebKit allocates a backing store for each and re-filters on every change beneath. Keep at most one, and only while visible.
- `mix-blend-difference` sticky headers (`LibraryView.tsx:452`, `ArtistView.tsx:813`, `PlaylistView.tsx:129`, `QueueView.tsx:91`, `SearchView.tsx:49`) force a blend group over everything that scrolls under them. Replace with a gradient scrim or a solid header.
- `App.tsx:616` `.bg-noise` is an SVG `feTurbulence` filter tiled over the whole main panel with `mix-blend-overlay`. WebKit rasterises the turbulence per tile; cache it as a small PNG and drop the blend if possible.
- Large `filter: blur()` layers (Discover hero, FullScreenPlayer orbs) and image `filter`s (artist wash, Discover tiles): WebKitGTK applies these on the CPU path for many cases; prefer pre-blurred bitmaps and gradients.
- `mask-image` gradients on the scrolling lyrics and the Up Next row (FullScreenPlayer.tsx:348, 404) recomposite on every scroll.
- The 1.17 GB webview RSS is consistent with many large decoded images (640 px Spotify covers, fanart backgrounds, 2048² logo) kept alive by the full-library `new Image()` warm-up plus the blurred layers above. Expect a big drop from S2 and J6.
- Verify on the real webview after J1/J3 by watching `WebKitWebProcess` CPU while playing with the window hidden (today 20–26%, target ≤3%).

## What would make it obviously better than Spotify's client

1. **Zero spinners for anything cached.** The snapshot already has every title, cover and count; the only acceptable loading state is a track list filling in under an already-rendered hero. Spotify shows skeletons for its own library; this app should never.
2. **Silent playback.** Playing music must cost the UI nothing: no re-render per tick, no blur repaint, webview at ~0% CPU when hidden. Spotify's Electron client idles at 5–10%.
3. **60 fps scroll on every list**, including 2,000-track playlists and the queue (windowed), with covers sized to their boxes.
4. **Instant navigation** with scroll restoration that does not flash (keep the view-enter animation but only on forward navigation).
5. **Keyboard-first**: focus rings, `/` to search, `j/k` in lists, Enter to play, Escape everywhere; a context menu that works without a mouse.
6. **Small**: <300 MB webview RSS, a 5 MB bundle, native-size icons.
7. **One design system**: three header sizes, one label style, one serif loaded locally, one transition curve, one surface material (no stacked blurs).

## Recommended order of work (first five)

1. **Split the audio context / stop App re-rendering per tick** (J1). Removes the 4 Hz hitch everywhere and most background CPU. Half a day.
2. **Progress bar via transform; capsule without `transition-all`/backdrop blur** (J3). 1 h.
3. **Artist index: transform-based row hover, debounced wash, opaque preview card, memo `sortedLetters`** (J4). 2 h.
4. **Render heroes from cached list data; keep old search results while refreshing** (S3). 2 h. This is what makes it feel faster than Spotify.
5. **Cover sizes per slot + remove the full-library image warm-up + `loading="lazy"` on row thumbnails** (S2). 2 h.

Then: stable `cardRef` and callbacks so card memo holds (J2 remainder), `mix-blend-difference` headers → scrim, per-card `useAlbumInfo` removal and negative caches (S4), virtualise artist/playlist/queue (S5), self-host Playfair and ship a small logo (S1), focus-visible pass.

## Landed in this pass

- `views/LibraryView.tsx`: scroll handler no longer commits an unchanged
  `visibleYears` set every frame (136 → 23 commits per 3 s scroll, frames over
  20 ms 40 → 8). Gates: `vitest` 184/184, `tsc` clean, `vite build` ok.

## Open questions for Max

- Where exactly do you see the jitter: while music is playing (any page), while
  scrolling the Collection, or when hovering the artist list? J1, J2 and J4
  respectively; all three were reproduced, J1 is the one that is always on.
- Is the Collection header's `mix-blend-difference` look a keeper? It is the
  only reason the sticky header costs anything.
- Window size you normally run at: below ~1180 px the player capsule is
  clipped on the right.
