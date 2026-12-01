# Architecture: data flow and performance

GuteMusik is a Tauri 2 app: a Rust backend (`src-tauri/`) and a React 19 webview.
Two sources, Spotify (Web API + librespot) and Navidrome (Subsonic), are shown as
one library. This document describes how data moves, what changed on
`grenade/perf`, and the measured effect.

## Before (grenade/integration, 3138a04)

```
webview                                   Rust
───────────────────────────────────────   ─────────────────────────────────
ServerContext ── fetch() ──► Navidrome    (nothing; only the password store)
  getAlbumList2 / getArtists /
  getPlaylists / getStarred2
LibraryContext
  spotifySource ── invoke('spotify_api') per page ──► reqwest::Client::new()
    /me/albums, /me/tracks x9 pages        (new TLS handshake per call)
    /me/following, /me/playlists x2        sequential `next` walk
  mergeAlbums/mergeArtists/mergeTracks (TS, every render that changes inputs)
  search: 300ms debounce ──► both sources remotely, nothing local
AudioContext ── invoke('audio_play_track') ──► engine: download WHOLE file,
                                               then decode, then play
                 invoke('spotify_play')  ──► librespot: connect session on
                                               first play, then load track
```

Every launch refetched everything (Spotify ~15 calls, Navidrome 4) before any
list appeared. Nothing was cached across launches. Navidrome tracks waited for
the full FLAC download before the first sample.

## After (grenade/perf)

```
webview                                   Rust (src-tauri/src/library, http.rs)
───────────────────────────────────────   ─────────────────────────────────
LibraryContext                             LibraryState
  invoke('library_get', enabled) ◄──────── merged view of cached snapshots
  listen('library:updated') ─► library_get   app_data/library/{spotify,navidrome}.json
  invoke('library_sync', enabled, scope) ─► fetch both sources concurrently:
                                             Subsonic: 4 calls in parallel, keep-alive
                                             Spotify: page 0 then offsets 4-wide,
                                               one shared reqwest client
                                           merge/normalize/dedupe (merge.rs, normalize.rs)
                                           persist snapshot (atomic rename), emit event
  searchLocal(q) every keystroke ─────────► SearchIndex over the merged library (<1 ms)
  search(q) debounced 300 ms ─────────────► remote on both sources + local hits
ServerContext: connection, queue, playlist writes, stars (lists moved out)
AudioContext
  invoke('audio_play_track') ─────────────► engine: progressive stream (stream.rs):
                                             decode starts on first bytes
  invoke('audio_preload', next) ──────────► download next Navidrome track early
  invoke('spotify_warm_up') after login ──► librespot session opened before 1st play
  invoke('spotify_preload', next) ────────► librespot prefetches next track
```

Detail fetches (one album / artist / playlist) and Spotify likes still go through
the TS `LibrarySource` objects; they are single round trips and were not the
bottleneck.

### Contracts kept

- Ids: `spotify:<kind>:<id>` vs bare Navidrome ids; `sourceOfId` is mirrored by
  `library::model::source_of_id`.
- Merge semantics: Navidrome primary, Spotify folded into `alternates` (albums,
  artists) or dropped (tracks). `normalize.rs` and `merge.rs` carry the TS test
  suites as Rust unit tests; the TS modules stay for the detail path.
- Spotify playlists read-only, `itemsHidden` on 403, `needs_relogin`, and the
  `audio:*` events are unchanged.
- A source's cached snapshot is shown while its connection is still being
  checked (`enabledSources`), and dropped as soon as the check says it is gone.
  Disconnecting Navidrome or logging out of Spotify deletes that snapshot.

### Behaviour changes worth knowing

- `library:updated` (payload: source id) is a new event; `library_*` commands
  are new. `ServerContext` no longer exposes lists/search; `useLibrary()` does.
- Spotify refresh-token rotation: if the in-memory refresh token fails, the
  on-disk one is tried before failing (two GuteMusik processes sharing the data
  dir used to log each other out).
- Release profile: `lto = "fat"`, `codegen-units = 1`, `strip = true`,
  `panic = "unwind"`. MSRV bumped to 1.80 (`LazyLock`).
- Tauri commands `perf_log` (dev timing mirror) and `audio_preload`,
  `spotify_warm_up`, `spotify_preload` were added. No new capabilities/permissions.

## Measurements

Debug builds on the desktop (Spotify over WAN, Navidrome on a home server over
Tailscale). Library: 42 saved albums, 417 liked songs, 16 followed artists, 89
playlists; Navidrome 141 albums, 68 artists.

| Metric | Before | After |
|---|---|---|
| Spotify library fetch, all lists | 3.0 s (liked songs alone 2.99 s: 9 sequential pages) measured from node; in-app each page also paid a fresh TLS handshake | 2.06 s for all four lists together (one `library_sync`), pages 4-wide on one pooled client |
| Navidrome library fetch, all lists | 4 sequential webview fetches, ~0.43 s summed | 4 parallel Rust calls, bounded by the slowest (~0.2 s) |
| Cold start to a visible Spotify library (debug build, vite dev server) | first lists after `spotify_status` (1.03 s) + full fetch (≥ 2.1 s): ≈ +5.9 s after launch | cached snapshot delivered at +3.3 s after launch (first `library_get` fires as soon as React mounts; the 2.5 s before it is webview + dev-server module load); the sync lands silently at +5.9 s |
| `library_get` IPC (42 albums, 418 tracks, 89 playlists, ~230 KB JSON) | n/a | 40–85 ms warm (merge cached); the very first call paid a 130 ms cold merge, now pre-merged on a thread at startup |
| Snapshot load from disk | n/a | 5.4 ms (226 KB JSON) |
| Local search keystroke → results | n/a (remote only, after 300 ms debounce, ~0.4 s) | SearchIndex over merged lists: sub-ms in Rust, one IPC hop |
| Merge/dedupe | TS on the render thread | Rust, cached per enabled-set; 42–65 ms debug for 418 tracks + 42 albums (regex normalization, unoptimized build) |
| Navidrome click-to-sound, 60 MB FLAC over Tailscale (`first_sample_latency` bench, engine only) | download 23.75 s, first decoded sample at 23.77 s | headers at 0.21 s, first decoded sample at 0.95 s (debug build); the rest streams in behind the decoder (full file at 27 s) |
| Spotify click-to-sound | first play paid the session connect (570–650 ms measured) + track load | session opened right after login (`spotify_warm_up`), so the first click only pays the track load; the next queued track is preloaded. The `spotify: click-to-sound` log line records load→Playing per track |
| Liked-songs list render | 417 rows mounted | ~20 rows mounted (`useVirtualRows`) |

Timing lines to read in the log (`~/.local/share/app.gutemusik.player/logs/GuteMusik.log`
in debug builds): `library: loaded N cached source(s)`, `library: get ... at +Nms
since launch`, `library: spotify All fetched in`, `click-to-sound`, `spotify:
session warm in`, and webview `[perf ...]` marks mirrored through `perf_log`.

Not measured here: a release build (LTO) would not fit on the ~1.5 GB of free
disk during this work; expect the Rust-side numbers (merge, IPC serialization,
decoder probe) to drop several-fold, the network-bound ones to stay.

## Left on the table

- Image cache: covers still load from the source URLs through WebKit's HTTP
  cache. A Rust disk cache behind a custom URI scheme would shave repeat
  cold-start image loads and hide the Navidrome password embedded in cover
  URLs; artist photos would flow through `Artist.cover` so `sourcePhoto()` picks
  them up. Expected gain: covers visible immediately on launch instead of after
  the first network round trips; moderate.
- Detail fetches (`getAlbum`, `getArtist`, `getPlaylist`) still run in TS. Moving
  them to Rust would reuse the pooled client; gain is one TLS handshake per view
  for Spotify, small.
- `useEnrichedAlbums` hits iTunes once per album without a year on every library
  change; caching the answers in the Rust snapshot would remove that traffic.
- Normalization keys could be cached per item in the snapshot to make the merge
  O(items) string compares instead of regex work; only matters in debug builds.
- Playlist and album track lists are not virtualized (they are tens to low
  hundreds of rows).
