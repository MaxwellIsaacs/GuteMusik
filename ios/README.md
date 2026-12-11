# GuteMusik for iOS

A native SwiftUI client that plays through GuteMusik's own Rust audio engine.

- `App/` is [Minidisc](https://github.com/Loriage/Minidisc) (MPL-2.0, itself a fork of
  [Cassette](https://github.com/CassetteLab/cassette)), imported unchanged except for the
  engine hook. Its NOTICE and COPYRIGHT files stay with it.
- `GuteMusikEngine/` is a small Rust crate that wraps `erggoed-audio-engine` with
  [UniFFI](https://mozilla.github.io/uniffi-rs/), plus a local Swift package around it.
- `App/Minidisc/Services/Audio/RustAudioEngine.swift` implements Minidisc's `AudioEngine`
  protocol on top of that package.

## Build

Needs macOS with Xcode 26 and [rustup](https://rustup.rs).

1. Build the engine (rerun after any change under `src-tauri/crates/erggoed-audio-engine`):

   ```bash
   ios/GuteMusikEngine/build-xcframework.sh
   ```

2. Open `ios/App/Minidisc.xcodeproj`. The project already links `ios/GuteMusikEngine` as a
   local package, so step 1 has to have run first.
3. Pick your team under Signing & Capabilities and run.

The Rust engine is the default; set `MINIDISC_AUDIO_ENGINE=streaming` (or
`avplayer`) in the scheme's environment to compare.

## Without a Mac

The `iOS` GitHub Actions workflow builds an unsigned `GuteMusik-unsigned.ipa` on every push
to the `ios` branch (or on demand). Download it from the run's artifacts and install it with
[Impactor](https://github.com/khcrysalis/impactor) over the phone's cable; with a free Apple ID
the install lasts 7 days.

## What the Rust engine does and doesn't do on iOS yet

- Plays Navidrome streams and downloaded files, preloads the next track, and applies its
  own loudness normalisation (server ReplayGain is skipped so it isn't applied twice).
- No crossfade: tracks change back to back.
- Custom request headers (for servers behind Cloudflare Access or similar) aren't sent yet.
- Spotify isn't wired in. librespot lives in the desktop app crate, not the engine, and an
  App Store build that ships it would likely be rejected. Sideloaded builds could use it.
