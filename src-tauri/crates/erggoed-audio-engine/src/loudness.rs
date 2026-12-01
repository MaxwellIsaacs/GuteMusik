//! One volume curve and one loudness target for every source, so switching
//! between Spotify and Navidrome keeps the level.
//!
//! - `perceptual`: slider (0..1) → amplitude. Both engines use it (librespot's
//!   mixer is set to Linear and fed this), so 50% sounds the same everywhere.
//!   Before, librespot used a 60 dB log curve (50% = -30 dB) and rodio a linear
//!   one (50% = -6 dB).
//! - `TARGET_LUFS`: librespot's normalisation (Spotify's per-track gain, pregain
//!   0) lands around -14 LUFS; Subsonic tracks are measured (EBU R128) and gained
//!   to the same target, peak-limited so they never clip.

use std::collections::HashMap;
use std::io::Cursor;
use std::path::PathBuf;

pub const TARGET_LUFS: f64 = -14.0;
/// Gain before a track's loudness is known (first play of an unmeasured track).
/// Most commercial masters sit around -9 LUFS, so -5 dB is the least jump on average.
pub const UNKNOWN_GAIN: f32 = 0.56;
// policy: never boost quiet tracks by more than this, never cut by more than MAX_CUT_DB.
const MAX_BOOST_DB: f64 = 6.0;
const MAX_CUT_DB: f64 = 20.0;
// policy: peak ceiling after gain (sample peak), a hair under full scale.
const PEAK_CEILING: f64 = 0.98;

/// Slider position → amplitude factor (cubic: ~-18 dB at 50%, the usual feel
/// of desktop players; 0 stays silent, 1 stays unity).
pub fn perceptual(v: f32) -> f32 {
    let v = v.clamp(0.0, 1.0);
    v * v * v
}

/// Amplitude gain that brings `lufs` to the target without pushing `peak` over the ceiling.
pub fn gain_for(lufs: f64, peak: f64) -> f32 {
    if !lufs.is_finite() {
        return 1.0;
    }
    let db = (TARGET_LUFS - lufs).clamp(-MAX_CUT_DB, MAX_BOOST_DB);
    let mut g = 10f64.powf(db / 20.0);
    if peak > 0.0 && peak.is_finite() {
        g = g.min(PEAK_CEILING / peak);
    }
    g as f32
}

/// Integrated loudness (LUFS) and sample peak of a whole encoded file.
pub fn analyze(bytes: Vec<u8>) -> Option<(f64, f64)> {
    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::codecs::DecoderOptions;
    use symphonia::core::errors::Error;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    let mss = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let probed = symphonia::default::get_probe()
        .format(&Hint::new(), mss, &FormatOptions::default(), &MetadataOptions::default())
        .ok()?;
    let mut format = probed.format;
    let track = format.default_track()?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .ok()?;

    let mut meter: Option<ebur128::EbuR128> = None;
    let mut channels = 0u32;
    let mut buf: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(_) => break, // end of stream (or a broken tail: use what we have)
        };
        if packet.track_id() != track_id {
            continue;
        }
        let audio = match decoder.decode(&packet) {
            Ok(a) => a,
            Err(Error::DecodeError(_)) => continue,
            Err(_) => break,
        };
        let spec = *audio.spec();
        if meter.is_none() {
            channels = spec.channels.count() as u32;
            meter = ebur128::EbuR128::new(
                channels,
                spec.rate,
                ebur128::Mode::I | ebur128::Mode::SAMPLE_PEAK,
            )
            .ok();
        }
        let needs_new = buf.as_ref().map_or(true, |b| b.capacity() < audio.capacity());
        if needs_new {
            buf = Some(SampleBuffer::new(audio.capacity() as u64, spec));
        }
        let b = buf.as_mut()?;
        b.copy_interleaved_ref(audio);
        meter.as_mut()?.add_frames_f32(b.samples()).ok()?;
    }

    let meter = meter?;
    let lufs = meter.loudness_global().ok()?;
    if !lufs.is_finite() {
        return None;
    }
    let peak = (0..channels)
        .filter_map(|c| meter.sample_peak(c).ok())
        .fold(0.0f64, f64::max);
    Some((lufs, peak))
}

/// Measured loudness per track id, persisted as JSON so a track is analysed once.
pub struct LoudnessCache {
    path: Option<PathBuf>,
    map: HashMap<String, (f64, f64)>,
}

impl LoudnessCache {
    pub fn load(path: Option<PathBuf>) -> Self {
        let map = path
            .as_ref()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self { path, map }
    }

    pub fn get(&self, id: &str) -> Option<(f64, f64)> {
        self.map.get(id).copied()
    }

    pub fn insert(&mut self, id: String, lufs: f64, peak: f64) {
        self.map.insert(id, (lufs, peak));
        if let Some(p) = &self.path {
            if let Some(dir) = p.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            if let Ok(json) = serde_json::to_vec(&self.map) {
                let tmp = p.with_extension("tmp");
                if std::fs::write(&tmp, json).is_ok() {
                    let _ = std::fs::rename(&tmp, p);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curve_endpoints_and_midpoint() {
        assert_eq!(perceptual(0.0), 0.0);
        assert_eq!(perceptual(1.0), 1.0);
        let db = 20.0 * (perceptual(0.5) as f64).log10();
        assert!((db + 18.06).abs() < 0.1, "{db}");
    }

    #[test]
    fn gain_hits_target_and_respects_limits() {
        // -9 LUFS master → -5 dB.
        let g = gain_for(-9.0, 0.5) as f64;
        assert!((20.0 * g.log10() + 5.0).abs() < 0.01);
        // Quiet track: boost capped at +6 dB, then by peak.
        assert!((gain_for(-30.0, 0.1) as f64 - 10f64.powf(6.0 / 20.0)).abs() < 1e-3);
        assert!((gain_for(-30.0, 0.9) as f64 - PEAK_CEILING / 0.9).abs() < 1e-3);
        assert_eq!(gain_for(f64::NEG_INFINITY, 1.0), 1.0);
    }

    #[test]
    fn analyzes_a_generated_wav() {
        // 2 s of a -20 dBFS 1 kHz sine, stereo 48 kHz 16-bit.
        let rate = 48_000u32;
        let n = rate as usize * 2;
        let amp = 10f64.powf(-20.0 / 20.0);
        let mut data = Vec::with_capacity(n * 4);
        for i in 0..n {
            let s = (amp * (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / rate as f64).sin() * 32767.0) as i16;
            data.extend_from_slice(&s.to_le_bytes());
            data.extend_from_slice(&s.to_le_bytes());
        }
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&rate.to_le_bytes());
        wav.extend_from_slice(&(rate * 4).to_le_bytes());
        wav.extend_from_slice(&4u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        let (lufs, peak) = analyze(wav).expect("analysis");
        // A full-scale-referenced 1 kHz stereo sine at -20 dBFS reads about -20 LUFS (+3 for 2 ch - 3.01 K-weight offset).
        assert!((-21.0..=-16.0).contains(&lufs), "lufs {lufs}");
        assert!((peak - amp).abs() < 0.01, "peak {peak}");
    }
}
