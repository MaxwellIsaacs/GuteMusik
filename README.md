<p align="center">
  <img src="logo.png" alt="GuteMusik" width="120" />
</p>
<h1 align="center">GuteMusik</h1>

<p align="center">A fast, cross-platform desktop music player for Subsonic servers and Spotify.</p>

---

## About

GuteMusik merges your Navidrome (or any Subsonic server) library and your Spotify Premium library into one collection, and plays both natively: a Rust audio engine for your server, librespot for Spotify. React and TypeScript on the frontend, Tauri underneath (NO ELECTRON).

## Features

- One library across Navidrome and Spotify: albums, artists, liked songs, playlists and search, deduplicated, with mixed queues
- Browse by album, artist, playlist, or chronologically
- Native playback of FLAC, MP3, AAC, and more via Rust. You can also listen to local files
- Full-screen player with album art, and a mini player that pops out with queue and lyrics
- Search across your whole collection and view it in one doom scroll
- Queue management, favorites, starred albums, the works
- Easy playlist creation and editing, synced to your server
- Plugin system for custom components and rust extensions. In the screenshots, everything below the New Playlist button is a plugin

### Home

![Home](screenshots/home.png)

### Collection

![Collection](screenshots/library.png)

### Album

![Album](screenshots/album.png)

### Search across both sources

![Search](screenshots/search.png)

### Setup wizard

![Setup](screenshots/setup.png)

![Spotify setup](screenshots/setup-spotify.png)

## Install

GuteMusik is in alpha and is developed and tested on Linux. macOS builds are provided but lightly tested; Windows is untested.

You need a Subsonic-compatible server (Navidrome recommended), a Spotify Premium account, or both.

### Download

Prebuilt binaries are on the [Releases page](https://github.com/MaxwellIsaacs/GuteMusik/releases):

- **Linux:** `GuteMusik_<version>_amd64.AppImage` (any distro: `chmod +x` it and run) or `GuteMusik_<version>_amd64.deb` (Debian/Ubuntu: `sudo apt install ./GuteMusik_*.deb`)
- **macOS:** `GuteMusik_<version>_universal.dmg` (Apple Silicon and Intel). The app is unsigned: on first launch right-click it in Applications, choose **Open**, then confirm.
- **Windows:** a `-setup.exe` when the experimental build succeeds.

### From Source

Needs Node 20+, a Rust toolchain and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) (on Linux: webkit2gtk-4.1, libappindicator, librsvg, alsa).

```bash
git clone https://github.com/MaxwellIsaacs/GuteMusik.git
cd GuteMusik
npm install
npm run tauri:dev
```
On NixOS, `nix develop` with the included [flake.nix](flake.nix) gives you the toolchain.

### Production Build

```bash
npm run tauri:build
```

### Arch Linux (AUR)

```bash
yay -S gutemusik        # build from the release tag
yay -S gutemusik-bin    # prebuilt release .deb
yay -S gutemusik-git    # latest alpha branch
```

PKGBUILDs live in [packaging/aur](packaging/aur).

## Setup

On first launch a setup wizard walks you through it: pick your sources, connect your server, and create and connect your Spotify app. You can skip any step and do it later in Settings (which can also rerun the wizard).

## Sources

GuteMusik plays from two sources and shows them as one library: **Navidrome** (or any Subsonic server) and **Spotify** (Premium). It works with either one alone or both together.

- **What is merged.** Albums, artists, liked songs, saved albums, playlists and search results list both sources side by side. A small monochrome mark shows where an item comes from (a drive for Navidrome, the Spotify logo for Spotify, both marks when it is in both). Queues can mix tracks from both; playback routes each track to its own engine.
- **Duplicates.** When the same album, artist or track is in both sources (matched on artist and title, ignoring case, accents, "the", "&"/"and", featured artists and edition tags such as "Remastered" or "Deluxe"), the Navidrome copy is shown once and the Spotify copy is kept as an alternate. An artist page for a merged artist lists the albums of both sources, deduplicated the same way.
- **Spotify playlists are read-only.** They play and can be queued, but creating, renaming, deleting and editing playlists is Navidrome only. For Spotify playlists you do not own, Spotify does not return the tracks; GuteMusik says so instead of showing an empty list.
- **Likes go to the item's own source.** Starring a Navidrome track stars it on your server; liking a Spotify track saves it to your Spotify library.

### Connecting Spotify

Spotify only lets an app sign in accounts it knows, so GuteMusik uses a free Spotify app of your own (the wizard walks you through this):

1. Go to the [Spotify developer dashboard](https://developer.spotify.com/dashboard) and press **Create app**.
2. Any name and description. Redirect URI: `http://127.0.0.1:8898/login`. Tick **Web API**, save.
3. Copy the **Client ID** from the app's Settings into GuteMusik (Settings → Spotify, or the wizard). No client secret is needed.

Your own account works right away; to share the app with someone else, add their Spotify email under User Management. Playback needs Premium. `GUTEMUSIK_SPOTIFY_CLIENT_ID` overrides the saved ID.

Settings has a Spotify section: **Connect** opens Spotify's consent page in your browser; after that it shows the account you are signed in as and a **Disconnect** button. If you connected Spotify with an older GuteMusik, Settings (and the sidebar) asks you to **Reconnect** once: the library now needs extra permissions (saving to your library, reading your playlists and followed artists), and Spotify only grants new permissions through a fresh consent.

### Out of scope

- Spotify Connect (controlling playback on other devices).
- Recommendations: Spotify blocked recommendations, related artists and featured playlists for new apps in November 2024. The Discover page is built from what is still open instead: your recently played, top artists and tracks, new releases from your top and followed artists, Spotify's new releases, and your server's recent, most played, newest and random albums.
- Artist top tracks: the endpoint was removed in February 2026.
- Tracks of Spotify playlists you do not own or collaborate on: Spotify returns 403 for them since February 2026.
- The iOS build (it needs macOS to build).

## Now playing on your desktop

- **MPRIS**: GuteMusik registers as `org.mpris.MediaPlayer2.gutemusik`, so media keys, `playerctl`, waybar's `mpris` module, KDE Connect and GNOME/KDE media widgets show and control it.
- **Notifications**: on track change it sends a standard freedesktop notification (mako, dunst, swaync, GNOME, KDE) with the cover. Each one replaces the last. Settings → Now playing: when unfocused (default), always, or off. Style it by app name, e.g. mako:

  ```ini
  [app-name=GuteMusik]
  format=<b>%s</b>\n%b
  max-icon-size=64
  default-timeout=4000
  ```

  Category is `x-gutemusik.now-playing` for daemons that match on that.
- **Hook**: Settings → Now playing → Track change command (saving asks you to allow it in a system dialog) runs `sh -c '<cmd>'` on every track change with `GUTEMUSIK_TITLE`, `GUTEMUSIK_ARTIST`, `GUTEMUSIK_ALBUM`, `GUTEMUSIK_SOURCE` (`spotify`/`navidrome`), `GUTEMUSIK_DURATION` (s), `GUTEMUSIK_COVER` (local file) and `GUTEMUSIK_COVER_URL`. Use it for anything else (scrobblers, status bars, OBS, lights).

## Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 19, TypeScript, TailwindCSS, Vite |
| Backend | Rust, Tauri 2.x |
| Audio | rodio, symphonia |
| API | Subsonic API v1.16.1, Spotify Web API |
| Spotify playback | librespot |

## Plugins

Plugins are React components that talk to the app through `usePluginAPI()`.
`npm run plugin:new <id>` scaffolds one, `npm run plugin:build <dir>` bundles and
checks it, Settings → Plugins installs it. Guide: [PLUGINS.md](PLUGINS.md).
Rust-side features are built-ins behind Cargo features (see `plugins/downloader`).
Imported plugins run in the app's page and are not sandboxed yet, but cannot start programs on your machine; see [What a plugin can do](PLUGINS.md#permissions). Install plugins you trust.

## Contributing

Contributions welcome. Open an issue first for anything beyond bug fixes.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
