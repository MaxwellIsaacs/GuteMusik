//! Audio engine implementation using Rodio.
//!
//! Architecture:
//! - `AudioEngineHandle`: host-agnostic handle (Tauri state on desktop, UniFFI on iOS) (Send + Sync) that sends commands to audio thread
//! - `AudioThread`: Dedicated thread that owns the audio output and processes commands
//! - Uses crossbeam channels for thread-safe command passing
//! - SharedState (Arc<RwLock<AudioState>>) for reading state from any thread

use std::collections::HashMap;
use std::io::BufReader;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crossbeam_channel::{bounded, Receiver, Sender};
use rodio::{Decoder, OutputStream, Sink};

use crate::events::{self, EngineHost};
use crate::loudness::{self, LoudnessCache};
use crate::source::TrackSource;
use crate::stream::StreamBuffer;
use crate::state::{create_shared_state, AudioState, SharedState, TrackInfo};

/// Interval for position updates and track-end checks
const TICK_INTERVAL: Duration = Duration::from_millis(250);
/// How long the output stream stays open with nothing loaded. An open cpal/ALSA
/// stream costs ~1.5% of a core (its callback thread plus PipeWire's data loop)
/// even while silent; a grace period keeps queue auto-advance from reopening it.
const OUTPUT_IDLE_RELEASE: Duration = Duration::from_secs(2);
// policy: prefetched tracks kept in memory besides the one playing (the queue's
// next track). One is enough for gapless-feeling advances; more just costs RAM.
const PREFETCH_KEEP: usize = 1;

/// Commands sent to the audio thread
#[derive(Debug)]
pub enum AudioCommand {
    PlayTrack {
        track: TrackInfo,
        source_url: String,
    },
    Preload {
        source_url: String,
    },
    Pause,
    Resume,
    Stop,
    Seek(f64),
    SetVolume(f32),
    SetMuted(bool),
    ToggleShuffle,
    CycleRepeat,
    /// A background analysis finished (EBU R128 integrated loudness + sample peak).
    Loudness {
        track_id: String,
        lufs: f64,
        peak: f64,
    },
}

/// Handle for accessing the audio engine from Tauri commands.
///
/// This struct is Send + Sync and safe to manage with Tauri's state system.
/// It communicates with the audio thread via a command channel.
pub struct AudioEngineHandle {
    cmd_tx: Sender<AudioCommand>,
    state: SharedState,
}

impl AudioEngineHandle {
    /// Create a new audio engine and spawn the audio thread.
    #[cfg(feature = "tauri")]
    pub fn new(app_handle: tauri::AppHandle, thread_name: &str) -> Result<Self, String> {
        Self::with_host(Arc::new(events::TauriHost(app_handle)), thread_name)
    }

    /// Create the engine for any host (the iOS app uses this through UniFFI).
    pub fn with_host(host: Arc<dyn EngineHost>, thread_name: &str) -> Result<Self, String> {
        let (cmd_tx, cmd_rx) = bounded::<AudioCommand>(32);
        let state = create_shared_state();

        // Spawn the audio thread
        let state_clone = state.clone();
        let loopback = cmd_tx.clone();
        let thread_name_owned = thread_name.to_string();
        thread::Builder::new()
            .name(thread_name_owned.into())
            .spawn(move || {
                AudioThread::run(cmd_rx, loopback, state_clone, host);
            })
            .map_err(|e| format!("Failed to spawn audio thread: {}", e))?;

        log::info!("Audio engine initialized");
        Ok(Self { cmd_tx, state })
    }

    /// Play a track from the given source URL.
    pub fn play_track(&self, track: TrackInfo, source_url: &str) -> Result<(), String> {
        log::info!("Playing track: {} - {}", track.artist, track.title);
        self.cmd_tx
            .send(AudioCommand::PlayTrack {
                track,
                source_url: source_url.to_string(),
            })
            .map_err(|e| format!("Audio thread not responding: {}", e))
    }

    pub fn preload(&self, source_url: &str) {
        let _ = self.cmd_tx.send(AudioCommand::Preload { source_url: source_url.to_string() });
    }

    pub fn pause(&self) {
        let _ = self.cmd_tx.send(AudioCommand::Pause);
    }

    pub fn resume(&self) {
        let _ = self.cmd_tx.send(AudioCommand::Resume);
    }

    pub fn toggle_play(&self) {
        if self.state.read().is_playing {
            self.pause();
        } else {
            self.resume();
        }
    }

    pub fn stop(&self) {
        let _ = self.cmd_tx.send(AudioCommand::Stop);
    }

    pub fn seek(&self, position_secs: f64) {
        let _ = self.cmd_tx.send(AudioCommand::Seek(position_secs));
    }

    pub fn set_volume(&self, volume: f32) {
        let _ = self.cmd_tx.send(AudioCommand::SetVolume(volume));
    }

    pub fn toggle_mute(&self) {
        let is_muted = self.state.read().is_muted;
        let _ = self.cmd_tx.send(AudioCommand::SetMuted(!is_muted));
    }

    pub fn toggle_shuffle(&self) {
        let _ = self.cmd_tx.send(AudioCommand::ToggleShuffle);
    }

    pub fn cycle_repeat(&self) {
        let _ = self.cmd_tx.send(AudioCommand::CycleRepeat);
    }

    pub fn get_state(&self) -> AudioState {
        self.state.read().clone()
    }
}

/// Tracks playback position using wall-clock time.
///
/// Since Rodio doesn't expose the current playback position, we track it
/// by measuring elapsed time while playing.
struct PositionTracker {
    /// When playback started (or resumed)
    play_start: Option<Instant>,
    /// Accumulated position from previous play segments
    accumulated_secs: f64,
}

impl PositionTracker {
    fn new() -> Self {
        Self {
            play_start: None,
            accumulated_secs: 0.0,
        }
    }

    /// Start or resume tracking
    fn start(&mut self) {
        if self.play_start.is_none() {
            self.play_start = Some(Instant::now());
        }
    }

    /// Pause tracking, accumulating elapsed time
    fn pause(&mut self) {
        if let Some(start) = self.play_start.take() {
            self.accumulated_secs += start.elapsed().as_secs_f64();
        }
    }

    /// Reset to zero
    fn reset(&mut self) {
        self.play_start = None;
        self.accumulated_secs = 0.0;
    }

    /// Seek to a specific position
    fn seek(&mut self, position_secs: f64) {
        self.accumulated_secs = position_secs;
        // Reset the start time if currently playing
        if self.play_start.is_some() {
            self.play_start = Some(Instant::now());
        }
    }

    /// Get current position in seconds
    fn position(&self) -> f64 {
        let current_segment = self
            .play_start
            .map(|t| t.elapsed().as_secs_f64())
            .unwrap_or(0.0);
        self.accumulated_secs + current_segment
    }

    /// Check if currently tracking (playing)
    fn is_playing(&self) -> bool {
        self.play_start.is_some()
    }
}

/// The device stream and the sink feeding it. Opened on first play, dropped
/// after `OUTPUT_IDLE_RELEASE` with nothing loaded (and on `stop`), so an idle
/// engine (Spotify playing, or finished with the queue) owns no stream.
struct Output {
    _stream: OutputStream,
    sink: Sink,
}

/// The audio processing thread.
///
/// This thread owns the Rodio OutputStream and Sink, which are not Send.
/// It processes commands from the channel and emits events to the frontend.
struct AudioThread {
    output: Option<Output>,
    /// Since when the output has had nothing loaded (for the idle release).
    idle_since: Option<Instant>,
    state: SharedState,
    host: Arc<dyn EngineHost>,
    position: PositionTracker,
    /// Track ID of currently playing track (for track-end events)
    current_track_id: Option<String>,
    /// Last time we emitted a state update
    last_state_emit: Instant,
    /// In-flight / finished downloads by URL: the playing track plus prefetched ones.
    buffers: HashMap<String, Arc<StreamBuffer>>,
    /// URL of the track currently loaded into the sink.
    current_url: Option<String>,
    /// Loudness-normalisation gain applied on top of the volume (see `loudness`),
    /// eased toward `target_gain` when a measurement arrives mid-track.
    track_gain: f32,
    target_gain: f32,
    loudness: LoudnessCache,
    /// Our own command channel, for background analysis results.
    loopback: Sender<AudioCommand>,
}

impl AudioThread {
    /// Main loop for the audio thread.
    fn run(
        cmd_rx: Receiver<AudioCommand>,
        loopback: Sender<AudioCommand>,
        state: SharedState,
        host: Arc<dyn EngineHost>,
    ) {
        log::info!("Audio thread started");
        let cache_path = host.cache_dir().map(|d| d.join("loudness.json"));

        let mut thread = Self {
            output: None,
            idle_since: None,
            state,
            host,
            position: PositionTracker::new(),
            current_track_id: None,
            last_state_emit: Instant::now(),
            buffers: HashMap::new(),
            current_url: None,
            track_gain: 1.0,
            target_gain: 1.0,
            loudness: LoudnessCache::load(cache_path),
            loopback,
        };

        // Main loop: process commands with timeout for periodic tasks
        loop {
            match cmd_rx.recv_timeout(TICK_INTERVAL) {
                Ok(cmd) => thread.handle_command(cmd),
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                    // Periodic tick - update position and check track end
                    thread.tick();
                }
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                    log::info!("Audio thread shutting down");
                    break;
                }
            }
        }
    }

    /// Periodic tick for position updates and track-end detection
    fn tick(&mut self) {
        let Some(output) = &self.output else { return };
        let empty = output.sink.empty();

        // Check if track ended
        if empty && self.position.is_playing() {
            self.on_track_ended();
            return;
        }

        // Nothing loaded: release the device after the grace period.
        if empty && !self.position.is_playing() {
            let since = *self.idle_since.get_or_insert_with(Instant::now);
            if since.elapsed() >= OUTPUT_IDLE_RELEASE {
                self.release_output();
            }
            return;
        }
        self.idle_since = None;

        // Ease toward a newly measured gain (~1 s) instead of jumping.
        if (self.track_gain - self.target_gain).abs() > 0.002 {
            self.track_gain += (self.target_gain - self.track_gain) * 0.3;
            if (self.track_gain - self.target_gain).abs() <= 0.002 {
                self.track_gain = self.target_gain;
            }
            self.apply_volume();
        }

        // Update position in state and emit events (~4Hz when playing)
        if self.position.is_playing() && self.last_state_emit.elapsed() >= Duration::from_millis(250)
        {
            let position = self.position.position();
            {
                let mut state = self.state.write();
                state.position_secs = position;
            }
            self.emit_state();
            self.last_state_emit = Instant::now();
        }
    }

    /// Handle track ending naturally
    fn on_track_ended(&mut self) {
        log::debug!("Track ended");

        // Emit track ended event
        if let Some(track_id) = self.current_track_id.take() {
            self.host.track_ended(track_id);
        }

        // Reset state
        self.position.reset();
        {
            let mut state = self.state.write();
            state.is_playing = false;
            state.position_secs = 0.0;
            // Don't clear current_track - frontend may want to show what just finished
        }
        self.emit_state();
    }

    fn handle_command(&mut self, cmd: AudioCommand) {
        match cmd {
            AudioCommand::PlayTrack { track, source_url } => {
                self.play_track(track, &source_url);
            }
            AudioCommand::Preload { source_url } => self.preload(&source_url),
            AudioCommand::Pause => self.pause(),
            AudioCommand::Resume => self.resume(),
            AudioCommand::Stop => self.stop(),
            AudioCommand::Seek(pos) => self.seek(pos),
            AudioCommand::SetVolume(vol) => self.set_volume(vol),
            AudioCommand::SetMuted(muted) => self.set_muted(muted),
            AudioCommand::ToggleShuffle => self.toggle_shuffle(),
            AudioCommand::CycleRepeat => self.cycle_repeat(),
            AudioCommand::Loudness { track_id, lufs, peak } => {
                log::info!("loudness {track_id}: {lufs:.1} LUFS, peak {peak:.3}");
                self.loudness.insert(track_id.clone(), lufs, peak);
                if self.current_track_id.as_deref() == Some(track_id.as_str()) {
                    self.target_gain = loudness::gain_for(lufs, peak);
                }
            }
        }
    }

    /// Buffer for `url`, starting the download if none exists yet.
    fn buffer_for(&mut self, url: &str) -> Arc<StreamBuffer> {
        if let Some(b) = self.buffers.get(url) {
            return b.clone();
        }
        let b = StreamBuffer::fetch(url);
        self.buffers.insert(url.to_string(), b.clone());
        b
    }

    /// Drop buffers that are neither playing nor among the newest prefetches.
    fn trim_buffers(&mut self) {
        let keep_current = self.current_url.clone();
        let mut others: Vec<(String, Instant)> = self
            .buffers
            .iter()
            .filter(|(u, _)| Some(*u) != keep_current.as_ref())
            .map(|(u, b)| (u.clone(), b.started))
            .collect();
        others.sort_by(|a, b| b.1.cmp(&a.1));
        for (u, _) in others.into_iter().skip(PREFETCH_KEEP) {
            self.buffers.remove(&u);
        }
    }

    fn preload(&mut self, source_url: &str) {
        if let TrackSource::HttpStream { url } = TrackSource::from_url(source_url) {
            if !self.buffers.contains_key(&url) {
                log::debug!("Prefetching {}", url);
                self.buffer_for(&url);
                self.trim_buffers();
            }
        }
    }

    fn play_track(&mut self, track: TrackInfo, source_url: &str) {
        let t0 = Instant::now();
        let source = TrackSource::from_url(source_url);

        // Update state to loading
        {
            let mut state = self.state.write();
            state.is_loading = true;
            state.error = None;
            state.current_track = Some(track.clone());
            state.duration_secs = track.duration_secs;
        }
        self.emit_state();

        // Store track ID for end detection
        self.current_track_id = Some(track.id.clone());

        // Loudness: known → exact gain from the start; unknown → a typical
        // guess now, measured in the background, eased in when ready.
        match self.loudness.get(&track.id) {
            Some((lufs, peak)) => {
                self.target_gain = loudness::gain_for(lufs, peak);
                self.track_gain = self.target_gain;
            }
            None => {
                self.track_gain = loudness::UNKNOWN_GAIN;
                self.target_gain = loudness::UNKNOWN_GAIN;
                self.analyze_in_background(&track.id, &source);
            }
        }

        // Load and play
        let result = match source {
            TrackSource::LocalFile { path } => self.load_local_file(&path),
            TrackSource::HttpStream { url } => self.load_http_stream(&url),
        };

        match result {
            Ok(()) => {
                log::info!("click-to-sound: {} - {} in {:?}", track.artist, track.title, t0.elapsed());
                self.position.reset();
                self.position.start();

                self.apply_volume();

                {
                    let mut state = self.state.write();
                    state.is_loading = false;
                    state.is_playing = true;
                    state.position_secs = 0.0;
                }
                self.emit_state();
                self.host.track_changed(track.clone());
                log::debug!("Playback started");
            }
            Err(e) => {
                log::error!("Failed to play track: {}", e);
                self.current_track_id = None;
                {
                    let mut state = self.state.write();
                    state.is_loading = false;
                    state.is_playing = false;
                    state.error = Some(e);
                }
                self.emit_state();
            }
        }
    }

    fn load_local_file(&mut self, path: &std::path::Path) -> Result<(), String> {
        log::debug!("Loading local file: {}", path.display());

        let file = std::fs::File::open(path)
            .map_err(|e| format!("Cannot open file: {}", e))?;

        let decoder = Decoder::new(BufReader::new(file))
            .map_err(|e| format!("Unsupported audio format: {}", e))?;

        let sink = self.open_output()?;
        sink.stop();
        sink.append(decoder);
        sink.play();
        Ok(())
    }

    /// Progressive: decode starts as soon as the headers and first bytes are
    /// in; the rest streams in behind the decoder. A prefetched buffer for the
    /// same URL is reused.
    fn load_http_stream(&mut self, url: &str) -> Result<(), String> {
        log::debug!("Loading HTTP stream: {}", url);
        let buf = self.buffer_for(url);
        let was_prefetched = buf.len() > 0;
        buf.wait_for_headers()?;
        log::debug!(
            "stream headers after {:?} (prefetched: {}, {} bytes buffered)",
            buf.started.elapsed(),
            was_prefetched,
            buf.len()
        );

        let decoder = Decoder::new(buf.reader())
            .map_err(|e| format!("Unsupported audio format: {}", e))?;

        let sink = self.open_output()?;
        sink.stop();
        sink.append(decoder);
        sink.play();
        self.current_url = Some(url.to_string());
        self.trim_buffers();
        Ok(())
    }

    fn pause(&mut self) {
        if !self.state.read().is_playing {
            return; // Already paused
        }

        if let Some(sink) = self.sink() {
            sink.pause();
        }
        self.position.pause();

        {
            let mut state = self.state.write();
            state.is_playing = false;
            state.position_secs = self.position.position();
        }
        self.emit_state();
        log::debug!("Paused at {:.1}s", self.position.position());
    }

    fn resume(&mut self) {
        // Can't resume if nothing is loaded
        let Some(sink) = self.sink() else { return };
        if sink.empty() {
            return;
        }

        if self.state.read().is_playing {
            return; // Already playing
        }

        sink.play();
        self.position.start();

        {
            let mut state = self.state.write();
            state.is_playing = true;
        }
        self.emit_state();
        log::debug!("Resumed");
    }

    fn stop(&mut self) {
        self.release_output();
        self.position.reset();
        self.current_track_id = None;

        {
            let mut state = self.state.write();
            state.is_playing = false;
            state.position_secs = 0.0;
            state.current_track = None;
        }
        self.emit_state();
        log::debug!("Stopped");
    }

    fn seek(&mut self, position_secs: f64) {
        let duration = self.state.read().duration_secs;
        let clamped = position_secs.clamp(0.0, duration);

        match self.sink().map(|s| s.try_seek(Duration::from_secs_f64(clamped))) {
            Some(Ok(())) => log::debug!("Seeked to {:.1}s", clamped),
            Some(Err(e)) => log::warn!("Seek failed: {}", e),
            None => {}
        }

        self.position.seek(clamped);

        {
            let mut state = self.state.write();
            state.position_secs = clamped;
        }
        self.emit_state();
    }

    fn set_volume(&mut self, volume: f32) {
        let volume = volume.clamp(0.0, 1.0);

        {
            let mut state = self.state.write();
            state.volume = volume;
        }
        self.apply_volume();
        self.emit_state();
    }

    fn set_muted(&mut self, muted: bool) {
        {
            let mut state = self.state.write();
            state.is_muted = muted;
        }
        self.apply_volume();
        self.emit_state();
    }

    fn toggle_shuffle(&mut self) {
        {
            let mut state = self.state.write();
            state.is_shuffled = !state.is_shuffled;
        }
        self.emit_state();
    }

    fn cycle_repeat(&mut self) {
        {
            let mut state = self.state.write();
            state.repeat_mode = state.repeat_mode.cycle();
        }
        self.emit_state();
    }

    /// Sink volume = perceptual(slider) × loudness gain (0 when muted).
    fn apply_volume(&self) {
        let (volume, muted) = {
            let st = self.state.read();
            (st.volume, st.is_muted)
        };
        if let Some(sink) = self.sink() {
            sink.set_volume(if muted { 0.0 } else { loudness::perceptual(volume) * self.track_gain });
        }
    }

    /// Measure the track's loudness off-thread once its bytes are all in, and
    /// report back through the command channel. Low priority: it decodes the
    /// whole file (~0.3 s of CPU for a 4-minute FLAC in release).
    fn analyze_in_background(&mut self, track_id: &str, source: &TrackSource) {
        let id = track_id.to_string();
        let tx = self.loopback.clone();
        let input: Box<dyn FnOnce() -> Option<Vec<u8>> + Send> = match source {
            TrackSource::LocalFile { path } => {
                let path = path.clone();
                Box::new(move || std::fs::read(path).ok())
            }
            TrackSource::HttpStream { url } => {
                let buf = self.buffer_for(url);
                Box::new(move || {
                    buf.wait_for(usize::MAX).ok()?;
                    let mut bytes = Vec::with_capacity(buf.len());
                    std::io::Read::read_to_end(&mut buf.reader(), &mut bytes).ok()?;
                    Some(bytes)
                })
            }
        };
        let _ = thread::Builder::new().name("gm-loudness".into()).spawn(move || {
            let Some(bytes) = input() else { return };
            if let Some((lufs, peak)) = loudness::analyze(bytes) {
                let _ = tx.send(AudioCommand::Loudness { track_id: id, lufs, peak });
            }
        });
    }

    fn sink(&self) -> Option<&Sink> {
        self.output.as_ref().map(|o| &o.sink)
    }

    /// The sink, opening the device stream if it is not open.
    fn open_output(&mut self) -> Result<&Sink, String> {
        self.idle_since = None;
        if self.output.is_none() {
            let t0 = Instant::now();
            let (stream, handle) = OutputStream::try_default().map_err(|e| {
                log::error!("Failed to open audio output: {}", e);
                format!("Audio output unavailable: {}", e)
            })?;
            let sink = Sink::try_new(&handle).map_err(|e| {
                log::error!("Failed to create audio sink: {}", e);
                format!("Failed to initialize audio: {}", e)
            })?;
            log::info!("audio output opened in {:?}", t0.elapsed());
            self.output = Some(Output { _stream: stream, sink });
        }
        Ok(&self.output.as_ref().expect("just opened").sink)
    }

    /// Drop the sink and the device stream (stops any playback).
    fn release_output(&mut self) {
        if self.output.take().is_some() {
            log::info!("audio output released (idle)");
        }
        self.idle_since = None;
    }

    /// Emit current state to frontend
    fn emit_state(&self) {
        let event: events::AudioStateEvent = (&*self.state.read()).into();
        self.host.state_changed(event);
    }
}
