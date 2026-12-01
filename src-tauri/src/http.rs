//! One process-wide HTTP client: connection pooling + TLS session reuse for
//! every Spotify / Subsonic call instead of a fresh handshake per request.

use std::sync::OnceLock;
use std::time::Duration;

static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

// policy: whole-request ceiling so one hung call cannot pin a library sync.
const TIMEOUT: Duration = Duration::from_secs(30);
// policy: keep idle connections long enough to span a user's browsing pauses.
const POOL_IDLE: Duration = Duration::from_secs(90);

pub fn client() -> &'static reqwest::Client {
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(TIMEOUT)
            .pool_idle_timeout(POOL_IDLE)
            .user_agent("GuteMusik")
            .build()
            .expect("reqwest client")
    })
}
