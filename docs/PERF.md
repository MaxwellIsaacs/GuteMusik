# Performance: the "fast" pass (grenade/fast)

Follow-up to `UI_AUDIT.md`. Goal: kill jitter and jank, every interaction
instant. Same harness as the audit (Firefox, Tauri IPC mocked from the cached
snapshots in `~/.local/share/app.gutemusik.player/library`, 200 albums / 91
artists / 418 liked tracks, `audio:state` at 4 Hz). Component renders are
counted per commit by comparing each fiber's hook list against the previous
commit (the audit's `alternate` comparison over-counts: a fiber that rendered
twice in its life compares unequal forever).

## What caused "glitch on and off for a second" (proven)

Measured on the base commit with a `library:updated` emitted into the mounted
Collection view (what a background sync does ~3 s after launch, twice: once
per source):

1. **Every `library_get` handed React fresh object identities** for all 200
   albums / 91 artists / 418 tracks (IPC deserialization), so every memoized
   card re-rendered: 5 commits, 406 component renders per sync.
2. **Year enrichment reset on each sync.** `useEnrichedAlbums` re-seeded its
   state from the raw list, so albums whose year came from iTunes dropped
   back to the "Unknown" bucket and jumped back when the (cached) lookup
   resolved: the card was unmounted from one year group and mounted in
   another, so its `<img>` was torn down and re-created (2 images removed, 2
   added, per sync in this snapshot; more with more year-less albums).
3. **`enabled` was a new object on connecting -> connected**, so the first
   seconds ran three `library_get`s plus two syncs, each replaying 1 and 2.
4. **The Collection mounted all 400 covers, then dropped 328 of them** 40 ms
   later when the virtualizer measured (initial `visibleYears` = all years).
   On the real webview that is 400 decodes competing with the visible ones,
   then a layout with most of the grid removed.
5. While anything played, **the whole tree re-rendered 4x/s** (App,
   Sidebar, every mounted card: 1,408 component renders per 2 s on
   Collection), so any of the above landed on top of a tree that was already
   busy, and the capsule's backdrop blur re-filtered on every tick.

Fixes: structural sharing of `library_get` results (`shareLibrary`: unchanged
items and unchanged lists keep identity, an identical sync commits nothing),
year enrichment derived synchronously from the iTunes cache (negatives
remembered), `enabled` keyed on its booleans, `visibleYears` measured in a
layout effect before first paint, and the audio split below.

## Album-hover jitter

Hover on an album card never touched React (it is CSS), so the jitter was
paint: the card flipped `z-index` on hover (`hover:z-10`), which in WebKit
re-layerizes the overlapping grid; the cover `scale(1.05)` ran on an image
that was not on its own layer (repainting the 180 px bitmap each frame of
the 500 ms transition); the sticky `mix-blend-difference` header forced a
blend group over the scrolling grid; and, while playing, all of that landed
on 4 Hz full-tree re-renders. Now: no z-index flip, cover on its own layer
(`will-change: transform`), `contain: strict` on the card, scrim header
instead of blend, right-sized cover URLs (300 px Navidrome / 300 px Spotify
variant for the 180 px slot instead of 640 px), and no React work per tick.

## Before / after (harness, Firefox)

| Scenario | Before (7587107) | After |
|---|---|---|
| Collection, playing, 2 s | 8 commits, **1,408** component renders (ChromeIcon 416, SourceDot/ArtistLink 296 each, App, Sidebar...), 7 frames > 20 ms | 8 commits, **16** renders (ProgressFill + TimeLabel only), 0-1 frames > 20 ms |
| `library:updated` into the Collection | 5 commits, 406 renders, 2 `<img>` removed + 2 added (card moved buckets) | **0 commits, 0 renders, 0 DOM mutations** |
| First Collection mount | 400 `<img>` created, 328 removed 40 ms later | 72 `<img>` created, none removed |
| Collection scroll, 24 px/frame, 3 s | 24 commits, 3,234 renders, 9 frames > 20 ms (max 83 ms) | 24 commits, 36 renders, 4 frames > 20 ms (max 49 ms) |
| Artist index, sweep 12 rows | 14 commits, 38 renders (whole list per row), 8 frames > 20 ms | 0 commits, 0 renders, 0 frames > 20 ms |
| Artist preview popup mount | 3 commits, 2 frames > 20 ms (max 50 ms) | 4 commits (crossfade wash), 1 frame > 20 ms (max 33 ms) |
| Bundle `public/` | 8.9 MB (7.3 MB 256/512 icons + 1.5 MB logo) | 1.5 MB |

## Real app (WebKitGTK 2.54, debug build, this worktree's binary with an isolated data dir, Navidrome only)

Driven by a temporary (uncommitted) effect that navigated to the Collection,
played the first album's first track (FLAC over Tailscale) and scrolled the
grid, sampled with `top` at 1 s.

| State | `WebKitWebProcess` | `app` |
|---|---|---|
| Idle, Collection visible | 0.0% | 7% |
| Playing, Collection visible, steady | **5.0%** | 42% |
| Playing + scrolling the Collection (24 px/frame) | 7.0% | 37% |
| Playing, window hidden (scratchpad) | **2.8%** (audit before: 20-26%) | 36% |
| RSS after the above | 366 MB (audit before: 1.17 GB; same snapshot minus Spotify, so not like-for-like) | |

`app` while playing is two `cpal_alsa` threads at ~34% each (see Rust below).

## Rust side (S7): not changed

`top -H` while playing shows two `cpal_alsa` threads at 33-34% each, nothing
else above 1%. One is the engine's rodio `OutputStream` (rodio 0.19 decodes
the symphonia FLAC source inside the output callback, so the whole decode
runs on that thread), the other is librespot's rodio backend
(`audio_backend::find(None)` in `spotify.rs`), which keeps its own stream
open once the session is warm. There is no busy loop: the engine thread
blocks in `recv_timeout(250 ms)`. In an unoptimized build a FLAC decode at
~34% of a core is expected; a release build (LTO, opt-level 3) should land
it under 5%. Not measured here (a release build of the full app did not fit
the time/disk budget); nothing in the engine looked like per-sample
allocation or a too-small period. If the release number is still high, the
cheap fix is to decode on a worker thread into a ring buffer and feed rodio
a plain sample source.

## Visual changes made for performance (for the "look good" phase)

- Player capsule: `bg-[#0a0a0a]/95`, no backdrop blur, shadow 20/40 instead
  of 30/60, `transition-colors` only.
- Sticky view headers (Collection, Artists, Playlists, Queue, Search): a
  `#060606` scrim fading to transparent instead of `mix-blend-difference`
  (text no longer inverts over covers scrolling beneath).
- Noise overlay: pre-rendered `public/noise.png` tile at 4% opacity, no
  `mix-blend-overlay` (was a live `feTurbulence` SVG filter).
- Artist index: row hover is a transform (line scales in, text translates
  28 px) with the same timing; the background wash follows the debounced
  preview id (300 ms) and crossfades (600 ms) instead of swapping per row;
  no `grayscale/contrast/brightness` filter on the wash (the dark overlays
  were bumped from 40% to 45% to compensate); preview card is
  `rgba(12,12,12,0.96)` with a 24 px shadow instead of 65% + blur(80px) +
  100 px shadow; enter animation no longer animates `filter: blur`.
- Fullscreen player: the four blurred orbs are one static layer of four
  radial gradients at the same colours/positions; volume popup is
  `bg-white/85` without backdrop blur.
- Discover: hero backdrop is the 64 px cover variant stretched (soft wash)
  instead of `blur-3xl scale-125`; artist tiles keep the 35% grayscale but
  un-grey instantly on hover (no filter transition); skeletons pulse as one
  container; track skeleton shows 12 rows like the content.
- Mini player: no `animate-pulse` on the art while playing. Toast dot pulses
  only while a toast is shown.
- Typography: Playfair Display is self-hosted (variable 300-600, latin +
  latin-ext) and exposed as `--font-serif` / `font-serif`; production builds
  now actually render it (the Google import was CSP-blocked).
- Detail pages (album, artist, playlist) render the hero from list data at
  once; the track list fills in below. Search keeps results while the remote
  round runs (small spinner in the header).

## Left

- Sidebar collapse still animates `width` (J5); the capsule follows with
  `left`. One-shot, only on toggle.
- `NewPlaylistWizard` and `AlbumArt` popup keep a backdrop blur (only while
  open).
- Rust: see below.

# Idle CPU: the "idlecpu" pass (grenade/idlecpu)

Goal: playing with the window hidden should cost what Spotify's Electron
client costs (2% of a core measured here). Release build of grenade/perf,
Spotify playing, window on another sway workspace: **37%** (Rust process 23%,
of which the GTK main thread 11-21%; WebKitWebProcess 11-14%).

## Root cause (proven)

One thing, seen from two processes: **a CSS animation that never stops, in a
webview that does not know it is hidden.**

- `document.visibilityState` is `"visible"` and `visibilitychange` never
  fires when sway moves the window to another workspace (WebKitGTK 2.54,
  Wayland; checked through the remote inspector on a hidden window). The
  compositor thread kept waking 63x/s and the UI-process main thread 250x/s.
- The "now playing" indicator in the album, playlist and queue views was
  three `animate-[bounce_..._infinite]` bars; `AlbumArt` pulsed an amber dot
  forever on every fallback cover; `ArtistView` pulsed a dot while playing.
  WebKitGTK composites a running animation at 60 fps and the UI process
  redraws the GTK widget for each frame, so one 16 px spinner on a hidden
  window measured **14.6% (app main thread) + 8.9% (WebKitWebProcess)**, and
  the three old bars **12.9% + 9.6%**. Same cost visible or hidden. That is
  the whole 37% minus audio.
- Not it: the 4 Hz `audio:state` ticks. Both engines only emit while their own
  `is_playing` is set and they stop each other (`audio_stop`/`spotify_stop`);
  the librespot tick loop exits when its session generation changes. Hidden
  and playing with no animation, the Rust main thread sat at 0.2%; the
  tick IPC + JSON + evaluate is in the noise. `perf_log` is dev-only. No
  listener leak: three `listen`s in `AudioProvider`, one in `LibraryProvider`.

Second-order, visible and playing: every progress notify is a style recalc +
full composite in the web process plus a GTK redraw in the UI process, about
10 ms + 3 ms on this Intel iGPU (hardware GL; Skia paints on CPU). At 4 Hz
that was ~5% of a core for a bar moving a few px per second.

## Fixes

- `hooks/windowHidden.ts`: focus is the only signal that fires, so "hidden"
  = unfocused (DOM `blur`/`focus`, `visibilitychange`, and Tauri
  `tauri://blur`/`focus`). Sets `<html data-hidden>`; `index.css` pauses every
  animation under it (`animation-play-state: paused !important`), which also
  covers plugin views (the Stats eq bars) and any future spinner.
- `ProgressStore` (AudioContext): notifies React once per media second or on a
  jump (seek, track change, duration learned) instead of every 250 ms tick,
  and not at all while hidden (replays the latest on focus). `.current`
  readers (mini-player bridge) still see every tick.
- `NowPlayingBars`: the indicator is now driven by the progress notify (a
  composited `scaleY` per bar, 1 Hz) instead of three infinite CSS animations.
  Used by `AlbumView`, `PlaylistView`, `QueueView`. The pulsing dots in
  `AlbumArt` and `ArtistView` are static.
- Engine (`erggoed-audio-engine`): the cpal/rodio output stream is opened on
  first play and dropped 2 s after the sink runs empty (and on `stop`). An
  open stream is ~1.5% of a core even when silent (its callback thread plus
  PipeWire's `data-loop`), and the Subsonic engine used to hold one for the
  life of the process while Spotify played. librespot's rodio backend still
  keeps its stream open once the session is warm (librespot design; not
  changed here).
- Rust `audio:state` emission is unchanged: same payload, same 4 Hz while
  playing, so plugins listening to `audio:*` see exactly what they saw.

## Harness (not shipped behaviour)

`cargo build --profile release-dev` (release codegen, no LTO, ~2 min) for
iteration; `--features dev-hooks` turns on webview devtools (so
`WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:9333` gives a scriptable
`Runtime.evaluate` over the inspector WebSocket, wrapped in
`Target.sendMessageToTarget`) and honours `GUTEMUSIK_AUTOPLAY=navidrome`
(play the longest Navidrome album at launch; `dev_autoplay` answers `None`
in normal builds). `XDG_DATA_HOME=/tmp/x` gives an isolated data dir (copy
`credentials.json` + `library/`; leave `spotify/` out so no second Spotify
session). Hide with `swaymsg '[pid=N] move to workspace 9'`; measure from
`/proc/<pid>/task/*/stat` deltas over 20 s. "Visible" below means the same
hidden window with the `data-hidden` gating switched off through the
inspector: WebKitGTK renders a hidden window exactly as a visible one (the
compositor and UI-process frame rates were identical), so the only thing
the proxy misses is scanout.

## Measured on Max's session (release build, 2026-11-26)

Release build of grenade/idlecpu, Navidrome playing, 20 s `/proc` deltas.

| State | app | WebKitWebProcess | Total | PSS (app + children) |
|---|---|---|---|---|
| Playing, hidden (other workspace), before | 23% | 14% | 37% | 481 MB |
| Playing, hidden, after | 3.4-4.1% | 0.7-0.8% | **~4-5%** | 516-568 MB |
| Playing, visible + focused, after | 18.2% | 34.4% | **52%** | 484 MB |
| Spotify Electron, playing | | | 2% | 1038 MB |

Hidden meets the ≤4-5% target. Visible does not (target ≤6-8%): something
still animates per frame while focused. Open, see below.

## Scroll cost (2026-11-26)

Visible + focused + playing but untouched is ~5-6%; the 50% Max saw was while
using the app. A 60 fps scroll costs ~30% even on an empty document
(WebKitGTK 4.1/GTK3 floor on this UHD 620). Painting is not it (Skia workers
<1%); images, hover, `:has()`, sticky, blur, noise, GPU painting
(`WEBKIT_SKIA_ENABLE_CPU_RENDERING=0`) and painting thread counts each moved
it ≤10%.

The big one: every grid cover had `will-change-transform`, a permanent
compositing layer per cover. Covers are now promoted only while hovered
(`group-hover:will-change-transform`; Library, Discover x2, Artist, Search).
The per-card clip rule (`translateZ` + mask) stays: removing it made scrolling
worse (a static layer per card scrolls cheaply).

Hidden bench (bench build on its own workspace, Library, 24 px every 16 ms,
10 s, 3 runs each): WebKitWebProcess **34% → 14.5%**, more steps delivered.

Harness: copy the binary as `gmbench` so its Wayland app_id differs, then
`swaymsg 'assign [app_id="^gmbench$"] workspace 99'` and
`no_focus [app_id="^gmbench$"]`. It opens hidden without stealing focus.
rAF stalls on hidden sway workspaces, so drive the scroll with timers.

## Volume and loudness across sources (2026-11-27)

Spotify sounded far quieter than Navidrome at the same slider: librespot's
soft mixer used a 60 dB log curve (50% = -30 dB), rodio a linear one
(50% = -6 dB). Both now use `loudness::perceptual` (cubic, 50% ≈ -18 dB);
librespot's mixer is Linear and fed that.

Loudness: librespot normalisation on (Spotify's per-track gain, ~-14 LUFS).
Subsonic tracks are measured once (EBU R128 integrated + sample peak, full
decode off-thread after the download finishes, ~0.3 s CPU) and gained to
-14 LUFS, peak-limited to 0.98, +6/-20 dB caps. Results are cached in
`<app cache>/loudness.json` by track id. Unmeasured tracks start at -5 dB
(typical master) and ease to the measured gain over ~1 s.
