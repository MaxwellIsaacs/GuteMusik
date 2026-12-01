//! Progressive HTTP download that the decoder can read while bytes still
//! arrive. Before this, a track was downloaded in full (tens of MB of FLAC
//! over Tailscale) before the first sample played.
//!
//! `StreamBuffer` is the shared growing byte buffer filled by a download
//! thread; `StreamReader` is a `Read + Seek` view that blocks until the bytes
//! it needs have landed. Prefetching the next track is just starting a
//! download early and keeping the buffer around.

use std::io::{self, Read, Seek, SeekFrom};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

struct State {
    bytes: Vec<u8>,
    /// Content-Length when the server sent one.
    total: Option<u64>,
    done: bool,
    error: Option<String>,
}

pub struct StreamBuffer {
    state: Mutex<State>,
    cv: Condvar,
    pub url: String,
    pub started: Instant,
}

// policy: read chunk size for the download loop; large enough that syscalls
// are not the bottleneck, small enough that the first chunk lands fast.
const CHUNK: usize = 64 * 1024;
// policy: whole-request ceiling for one track download.
const TIMEOUT: Duration = Duration::from_secs(120);

static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();

fn client() -> &'static reqwest::blocking::Client {
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .timeout(TIMEOUT)
            .user_agent("GuteMusik")
            .build()
            .expect("blocking reqwest client")
    })
}

impl StreamBuffer {
    fn new(url: &str) -> Arc<Self> {
        Arc::new(StreamBuffer {
            state: Mutex::new(State { bytes: Vec::new(), total: None, done: false, error: None }),
            cv: Condvar::new(),
            url: url.to_string(),
            started: Instant::now(),
        })
    }

    /// Starts downloading `url` on a background thread.
    pub fn fetch(url: &str) -> Arc<Self> {
        let buf = StreamBuffer::new(url);
        let b = buf.clone();
        let u = url.to_string();
        std::thread::Builder::new()
            .name("gm-stream".into())
            .spawn(move || b.download(&u))
            .ok();
        buf
    }

    fn download(&self, url: &str) {
        let result = (|| -> Result<(), String> {
            let mut resp = client().get(url).send().map_err(|e| format!("Network error: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Server error: {}", resp.status()));
            }
            self.set_total(resp.content_length());
            let mut chunk = vec![0u8; CHUNK];
            loop {
                let n = resp.read(&mut chunk).map_err(|e| format!("Failed to download: {e}"))?;
                if n == 0 {
                    break;
                }
                self.push(&chunk[..n]);
            }
            Ok(())
        })();
        self.finish(result.err());
    }

    fn set_total(&self, total: Option<u64>) {
        let mut st = self.state.lock().unwrap();
        st.total = total;
        self.cv.notify_all();
    }

    pub fn push(&self, data: &[u8]) {
        let mut st = self.state.lock().unwrap();
        st.bytes.extend_from_slice(data);
        self.cv.notify_all();
    }

    pub fn finish(&self, error: Option<String>) {
        let mut st = self.state.lock().unwrap();
        st.done = true;
        if error.is_none() && st.total.is_none() {
            st.total = Some(st.bytes.len() as u64);
        }
        st.error = error;
        self.cv.notify_all();
    }

    pub fn is_complete(&self) -> bool {
        let st = self.state.lock().unwrap();
        st.done && st.error.is_none()
    }

    pub fn len(&self) -> usize {
        self.state.lock().unwrap().bytes.len()
    }

    /// Blocks until at least `want` bytes exist, the download ended, or the
    /// headers (first bytes or an error) arrived. Returns the error, if any.
    pub fn wait_for(&self, want: usize) -> Result<(), String> {
        let mut st = self.state.lock().unwrap();
        while st.bytes.len() < want && !st.done {
            st = self.cv.wait(st).unwrap();
        }
        match &st.error {
            Some(e) => Err(e.clone()),
            None => Ok(()),
        }
    }

    /// Blocks until the response headers have been seen (first bytes, total, or end).
    pub fn wait_for_headers(&self) -> Result<(), String> {
        let mut st = self.state.lock().unwrap();
        while st.total.is_none() && st.bytes.is_empty() && !st.done {
            st = self.cv.wait(st).unwrap();
        }
        match &st.error {
            Some(e) => Err(e.clone()),
            None => Ok(()),
        }
    }

    pub fn reader(self: &Arc<Self>) -> StreamReader {
        StreamReader { buf: self.clone(), pos: 0 }
    }
}

pub struct StreamReader {
    buf: Arc<StreamBuffer>,
    pos: u64,
}

impl Read for StreamReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        let want = self.pos as usize + 1;
        let mut st = self.buf.state.lock().unwrap();
        while st.bytes.len() < want && !st.done {
            st = self.buf.cv.wait(st).unwrap();
        }
        if let Some(e) = &st.error {
            if st.bytes.len() < want {
                return Err(io::Error::other(e.clone()));
            }
        }
        let start = (self.pos as usize).min(st.bytes.len());
        let n = (st.bytes.len() - start).min(out.len());
        out[..n].copy_from_slice(&st.bytes[start..start + n]);
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for StreamReader {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        let target: i128 = match pos {
            SeekFrom::Start(p) => p as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
            SeekFrom::End(d) => {
                // Need the total: wait for headers (Content-Length) or the end.
                let mut st = self.buf.state.lock().unwrap();
                while st.total.is_none() && !st.done {
                    st = self.buf.cv.wait(st).unwrap();
                }
                let total = st.total.unwrap_or(st.bytes.len() as u64);
                total as i128 + d as i128
            }
        };
        if target < 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "seek before start"));
        }
        self.pos = target as u64;
        Ok(self.pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    #[test]
    fn reader_blocks_until_bytes_arrive_then_reads_in_order() {
        let buf = StreamBuffer::new("x");
        let b = buf.clone();
        let t = thread::spawn(move || {
            let mut r = b.reader();
            let mut out = Vec::new();
            r.read_to_end(&mut out).unwrap();
            out
        });
        thread::sleep(Duration::from_millis(20));
        buf.push(b"hello ");
        thread::sleep(Duration::from_millis(5));
        buf.push(b"world");
        buf.finish(None);
        assert_eq!(t.join().unwrap(), b"hello world");
        assert!(buf.is_complete());
        assert_eq!(buf.len(), 11);
    }

    #[test]
    fn seek_from_end_waits_for_total() {
        let buf = StreamBuffer::new("x");
        let b = buf.clone();
        let t = thread::spawn(move || {
            let mut r = b.reader();
            let p = r.seek(SeekFrom::End(-2)).unwrap();
            let mut two = [0u8; 2];
            r.read_exact(&mut two).unwrap();
            (p, two)
        });
        thread::sleep(Duration::from_millis(20));
        buf.set_total(Some(6));
        buf.push(b"abc");
        thread::sleep(Duration::from_millis(5));
        buf.push(b"def");
        buf.finish(None);
        assert_eq!(t.join().unwrap(), (4, *b"ef"));
    }

    #[test]
    fn error_surfaces_to_reader_and_wait() {
        let buf = StreamBuffer::new("x");
        buf.push(b"ab");
        buf.finish(Some("Server error: 500".into()));
        let mut r = buf.reader();
        let mut out = [0u8; 4];
        assert_eq!(r.read(&mut out).unwrap(), 2);
        assert!(r.read(&mut out).is_err());
        assert_eq!(buf.wait_for(10), Err("Server error: 500".into()));
        assert!(!buf.is_complete());
    }

    #[test]
    fn seek_variants() {
        let buf = StreamBuffer::new("x");
        buf.push(b"0123456789");
        buf.finish(None);
        let mut r = buf.reader();
        assert_eq!(r.seek(SeekFrom::Start(4)).unwrap(), 4);
        assert_eq!(r.seek(SeekFrom::Current(2)).unwrap(), 6);
        assert_eq!(r.seek(SeekFrom::End(0)).unwrap(), 10);
        assert!(r.seek(SeekFrom::Current(-20)).is_err());
        let mut rest = Vec::new();
        r.seek(SeekFrom::Start(8)).unwrap();
        r.read_to_end(&mut rest).unwrap();
        assert_eq!(rest, b"89");
    }
}

/// Manual benchmark against a real Subsonic server (needs network + creds):
/// `GM_STREAM_URL=<full /rest/stream url> cargo test -- --ignored --nocapture first_sample_latency`
/// Prints time-to-first-decoded-sample for progressive vs. download-then-decode.
#[cfg(test)]
mod bench {
    use super::*;
    use rodio::Source;

    #[test]
    #[ignore]
    fn first_sample_latency() {
        let Ok(url) = std::env::var("GM_STREAM_URL") else {
            eprintln!("GM_STREAM_URL not set, skipping");
            return;
        };
        // Progressive: decode starts on the first bytes.
        let t0 = Instant::now();
        let buf = StreamBuffer::fetch(&url);
        buf.wait_for_headers().unwrap();
        let headers_at = t0.elapsed();
        let mut dec = rodio::Decoder::new(buf.reader()).unwrap();
        let first = dec.next();
        let first_at = t0.elapsed();
        assert!(first.is_some());
        // Drain to learn the full size / time.
        while !buf.is_complete() {
            std::thread::sleep(Duration::from_millis(10));
        }
        let full_at = t0.elapsed();
        eprintln!(
            "progressive: headers {headers_at:?}, first sample {first_at:?}, full download {full_at:?} ({} bytes)",
            buf.len()
        );

        // Baseline: what the engine did before (download everything, then decode).
        let t1 = Instant::now();
        let bytes = client().get(&url).send().unwrap().bytes().unwrap();
        let downloaded_at = t1.elapsed();
        let mut dec = rodio::Decoder::new(std::io::Cursor::new(bytes.to_vec())).unwrap();
        assert!(dec.next().is_some());
        eprintln!("baseline: download {downloaded_at:?}, first sample {:?}", t1.elapsed());
    }
}
