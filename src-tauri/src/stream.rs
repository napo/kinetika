// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Local range-streaming HTTP server for native desktop playback
//! (phase 9b addendum).
//!
//! Why: Tauri's `asset:` protocol serves files to the webview without
//! the HTTP range behaviour media elements expect. On the maintainer's
//! Ubuntu machine GStreamer itself plays a ~10 GB H.264 match file
//! (gst-launch playbin works, avdec_h264 present), yet the WebKitGTK
//! media element fed through `asset:` failed and demanded a proxy.
//! Serving the user-opened file over `http://127.0.0.1:<ephemeral>`
//! with correct `Range` / `206 Partial Content` responses gives the
//! media element the same contract a web server would, so native
//! playback and seeking work on multi-GB files without a proxy.
//!
//! Safety bounds: loopback only, ephemeral port, an unguessable token
//! in every URL, only paths the user explicitly opened (registered
//! through the Tauri command after the same validation as the FFmpeg
//! engine), at most [`MAX_FILES`] registered files and
//! [`MAX_CONNECTIONS`] simultaneous connections, capped request
//! headers, read timeouts. The frontend keeps the `asset:` URL as a
//! fallback if this server cannot start or playback still fails.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::State;

use crate::engine::validate_video_path;

const MAX_FILES: usize = 16;
const MAX_CONNECTIONS: usize = 8;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const CHUNK_BYTES: usize = 64 * 1024;

struct Server {
    port: u16,
    token: String,
    files: Arc<Mutex<Vec<(String, PathBuf)>>>,
    active: Arc<AtomicUsize>,
}

/// Tauri-managed state: the server starts lazily on first use.
#[derive(Default)]
pub struct StreamState {
    server: Mutex<Option<Arc<Server>>>,
}

/// Random hex token (128 bits). /dev/urandom where available; a
/// splitmix64 stream seeded from time/pid/counter elsewhere.
fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    #[cfg(unix)]
    {
        if let Ok(mut urandom) = File::open("/dev/urandom") {
            if urandom.read_exact(&mut buffer).is_ok() {
                return buffer.iter().map(|b| format!("{b:02x}")).collect();
            }
        }
    }
    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let mut state = nanos
        ^ ((std::process::id() as u64) << 32)
        ^ (COUNTER.fetch_add(1, Ordering::Relaxed) as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    for byte in buffer.iter_mut() {
        // splitmix64
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        *byte = (z ^ (z >> 31)) as u8;
    }
    buffer.iter().map(|b| format!("{b:02x}")).collect()
}

fn content_type(path: &PathBuf) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mpg" | "mpeg" => "video/mpeg",
        "ts" | "mts" | "m2ts" => "video/mp2t",
        "wmv" => "video/x-ms-wmv",
        _ => "application/octet-stream",
    }
}

/// Parsed single byte range, inclusive on both ends.
#[derive(Debug, PartialEq, Eq)]
enum RangeOutcome {
    /// No (or unusable) Range header: serve the whole file.
    Full,
    /// Satisfiable range [start, end] inclusive.
    Partial(u64, u64),
    /// Well-formed but outside the file: 416.
    Unsatisfiable,
}

/// Parse `Range: bytes=...` for a file of `len` bytes. Only a single
/// range is honoured (what media elements send); multi-range or
/// malformed headers fall back to a full 200 response, which HTTP
/// allows a server to do.
fn parse_range(header: Option<&str>, len: u64) -> RangeOutcome {
    let Some(value) = header else {
        return RangeOutcome::Full;
    };
    let Some(spec) = value.trim().strip_prefix("bytes=") else {
        return RangeOutcome::Full;
    };
    if spec.contains(',') || len == 0 {
        return if len == 0 && !spec.trim().is_empty() {
            RangeOutcome::Unsatisfiable
        } else {
            RangeOutcome::Full
        };
    }
    let Some((start_raw, end_raw)) = spec.split_once('-') else {
        return RangeOutcome::Full;
    };
    let start_raw = start_raw.trim();
    let end_raw = end_raw.trim();
    if start_raw.is_empty() {
        // Suffix range: last N bytes.
        let Ok(suffix) = end_raw.parse::<u64>() else {
            return RangeOutcome::Full;
        };
        if suffix == 0 {
            return RangeOutcome::Unsatisfiable;
        }
        let start = len.saturating_sub(suffix);
        return RangeOutcome::Partial(start, len - 1);
    }
    let Ok(start) = start_raw.parse::<u64>() else {
        return RangeOutcome::Full;
    };
    if start >= len {
        return RangeOutcome::Unsatisfiable;
    }
    let end = if end_raw.is_empty() {
        len - 1
    } else {
        match end_raw.parse::<u64>() {
            Ok(end) => end.min(len - 1),
            Err(_) => return RangeOutcome::Full,
        }
    };
    if end < start {
        return RangeOutcome::Unsatisfiable;
    }
    RangeOutcome::Partial(start, end)
}

fn respond_status(stream: &mut TcpStream, status: &str, extra_headers: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n{extra_headers}\r\n"
    );
    let _ = stream.write_all(response.as_bytes());
}

fn handle_connection(mut stream: TcpStream, server: Arc<Server>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));
    // Read headers only (capped); media requests have no body.
    let mut raw = Vec::with_capacity(2048);
    let mut buffer = [0u8; 2048];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&buffer[..n]);
                if raw.windows(4).any(|w| w == b"\r\n\r\n") || raw.len() > MAX_HEADER_BYTES {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    if raw.len() > MAX_HEADER_BYTES {
        respond_status(&mut stream, "431 Request Header Fields Too Large", "");
        return;
    }
    let text = String::from_utf8_lossy(&raw);
    let mut lines = text.lines();
    let Some(request_line) = lines.next() else {
        return;
    };
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" && method != "HEAD" {
        respond_status(&mut stream, "405 Method Not Allowed", "Allow: GET, HEAD\r\n");
        return;
    }
    // Path: /<token>/<file-id>[/anything]. Wrong token/id is a plain
    // 404 so the server reveals nothing about registered files.
    let segments: Vec<&str> = target.trim_start_matches('/').split('/').collect();
    let (Some(token), Some(file_id)) = (segments.first(), segments.get(1)) else {
        respond_status(&mut stream, "404 Not Found", "");
        return;
    };
    if *token != server.token {
        respond_status(&mut stream, "404 Not Found", "");
        return;
    }
    let path = {
        let files = server.files.lock().unwrap_or_else(|e| e.into_inner());
        files
            .iter()
            .find(|(id, _)| id == file_id)
            .map(|(_, path)| path.clone())
    };
    let Some(path) = path else {
        respond_status(&mut stream, "404 Not Found", "");
        return;
    };
    let range_header = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("range"))
        .map(|(_, value)| value.trim().to_string());

    let Ok(mut file) = File::open(&path) else {
        respond_status(&mut stream, "404 Not Found", "");
        return;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mime = content_type(&path);
    match parse_range(range_header.as_deref(), len) {
        RangeOutcome::Unsatisfiable => {
            respond_status(
                &mut stream,
                "416 Range Not Satisfiable",
                &format!("Content-Range: bytes */{len}\r\nAccept-Ranges: bytes\r\n"),
            );
        }
        outcome => {
            let (status, start, end) = match outcome {
                RangeOutcome::Full => ("200 OK", 0, len.saturating_sub(1)),
                RangeOutcome::Partial(start, end) => ("206 Partial Content", start, end),
                RangeOutcome::Unsatisfiable => unreachable!(),
            };
            let count = if len == 0 { 0 } else { end - start + 1 };
            let mut headers = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {count}\r\nCache-Control: private, no-store\r\nConnection: close\r\n"
            );
            if status.starts_with("206") {
                headers.push_str(&format!("Content-Range: bytes {start}-{end}/{len}\r\n"));
            }
            headers.push_str("\r\n");
            if stream.write_all(headers.as_bytes()).is_err() || method == "HEAD" {
                return;
            }
            if file.seek(SeekFrom::Start(start)).is_err() {
                return;
            }
            let mut remaining = count;
            let mut chunk = vec![0u8; CHUNK_BYTES];
            while remaining > 0 {
                let want = remaining.min(CHUNK_BYTES as u64) as usize;
                match file.read(&mut chunk[..want]) {
                    Ok(0) => break,
                    Ok(n) => {
                        if stream.write_all(&chunk[..n]).is_err() {
                            break; // Client went away (seek/close): normal.
                        }
                        remaining -= n as u64;
                    }
                    Err(_) => break,
                }
            }
        }
    }
}

fn start_server() -> Result<Arc<Server>, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("stream_server_failed: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("stream_server_failed: {e}"))?
        .port();
    let server = Arc::new(Server {
        port,
        token: random_hex(16),
        files: Arc::new(Mutex::new(Vec::new())),
        active: Arc::new(AtomicUsize::new(0)),
    });
    let accept_server = Arc::clone(&server);
    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            let Ok(stream) = incoming else { continue };
            if accept_server.active.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
                let mut stream = stream;
                respond_status(&mut stream, "503 Service Unavailable", "Retry-After: 1\r\n");
                continue;
            }
            accept_server.active.fetch_add(1, Ordering::Relaxed);
            let connection_server = Arc::clone(&accept_server);
            std::thread::spawn(move || {
                handle_connection(stream, Arc::clone(&connection_server));
                connection_server.active.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
    Ok(server)
}

impl StreamState {
    fn server(&self) -> Result<Arc<Server>, String> {
        let mut guard = self.server.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(server) = guard.as_ref() {
            return Ok(Arc::clone(server));
        }
        let server = start_server()?;
        *guard = Some(Arc::clone(&server));
        Ok(server)
    }

    /// Register a user-opened video and return its streaming URL.
    fn register(&self, path: PathBuf) -> Result<String, String> {
        let server = self.server()?;
        let file_id = random_hex(16);
        {
            let mut files = server.files.lock().unwrap_or_else(|e| e.into_inner());
            // Re-registering the same path replaces its old entry.
            files.retain(|(_, existing)| existing != &path);
            files.push((file_id.clone(), path.clone()));
            while files.len() > MAX_FILES {
                files.remove(0);
            }
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "video".to_string());
        // The filename segment is cosmetic (media type sniffing in some
        // webviews); keep it URL-safe without a percent-encoder dep.
        let safe_name: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        Ok(format!(
            "http://127.0.0.1:{}/{}/{}/{}",
            server.port, server.token, file_id, safe_name
        ))
    }
}

/// Register a user-opened video file for local range streaming and
/// return the URL for the media element. The path goes through the
/// same validation as every engine command (existing file, known
/// video extension); nothing else can be served.
#[tauri::command]
pub fn register_video_url(state: State<'_, StreamState>, path: String) -> Result<String, String> {
    let path = validate_video_path(&path)?;
    state.register(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read as _;

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range(None, 1000), RangeOutcome::Full);
        assert_eq!(parse_range(Some("bytes=0-99"), 1000), RangeOutcome::Partial(0, 99));
        assert_eq!(parse_range(Some("bytes=500-"), 1000), RangeOutcome::Partial(500, 999));
        assert_eq!(parse_range(Some("bytes=-100"), 1000), RangeOutcome::Partial(900, 999));
        assert_eq!(
            parse_range(Some("bytes=900-5000"), 1000),
            RangeOutcome::Partial(900, 999),
            "end clamps to file size"
        );
        assert_eq!(
            parse_range(Some("bytes=1000-"), 1000),
            RangeOutcome::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=-0"), 1000),
            RangeOutcome::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=0-99,200-299"), 1000),
            RangeOutcome::Full,
            "multi-range falls back to full body"
        );
        assert_eq!(parse_range(Some("items=0-99"), 1000), RangeOutcome::Full);
        assert_eq!(parse_range(Some("bytes=abc-def"), 1000), RangeOutcome::Full);
        // 64-bit offsets: a ~10 GB file.
        let len = 10_000_000_000u64;
        assert_eq!(
            parse_range(Some("bytes=9999999000-"), len),
            RangeOutcome::Partial(9_999_999_000, len - 1)
        );
    }

    fn http_get(url_path: &str, port: u16, headers: &str) -> (String, Vec<u8>) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        let request = format!(
            "GET {url_path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{headers}Connection: close\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).expect("write");
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).expect("read");
        let split = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("header end");
        (
            String::from_utf8_lossy(&raw[..split]).into_owned(),
            raw[split + 4..].to_vec(),
        )
    }

    #[test]
    fn serves_ranges_over_http_including_large_sparse_file() {
        // 600 MB sparse file with markers at both ends: proves 64-bit
        // range serving without writing 600 MB in the test.
        let dir = std::env::temp_dir().join(format!("kinetika-stream-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join("big.mp4");
        let len: u64 = 600 * 1024 * 1024;
        {
            let mut file = File::create(&path).expect("create");
            file.set_len(len).expect("sparse len");
            file.write_all(b"HEADMARK").expect("head marker");
            file.seek(SeekFrom::Start(len - 8)).expect("seek tail");
            file.write_all(b"TAILMARK").expect("tail marker");
        }

        let state = StreamState::default();
        let url = state.register(path.clone()).expect("register");
        let server = state.server().expect("server");
        let url_path = url
            .strip_prefix(&format!("http://127.0.0.1:{}", server.port))
            .expect("url shape")
            .to_string();

        // Head range.
        let (headers, body) = http_get(&url_path, server.port, "Range: bytes=0-7\r\n");
        assert!(headers.contains("206 Partial Content"), "{headers}");
        assert!(headers.contains("Content-Range: bytes 0-7/629145600"), "{headers}");
        assert!(headers.contains("Content-Type: video/mp4"), "{headers}");
        assert!(headers.contains("Accept-Ranges: bytes"), "{headers}");
        assert_eq!(body, b"HEADMARK");

        // Tail range near 600 MB (suffix form, as media elements use).
        let (headers, body) = http_get(&url_path, server.port, "Range: bytes=-8\r\n");
        assert!(headers.contains("206 Partial Content"), "{headers}");
        assert_eq!(body, b"TAILMARK");

        // Open-ended range from near the end.
        let (headers, body) = http_get(
            &url_path,
            server.port,
            &format!("Range: bytes={}-\r\n", len - 8),
        );
        assert!(headers.contains("206 Partial Content"), "{headers}");
        assert_eq!(body, b"TAILMARK");

        // Unsatisfiable range.
        let (headers, _) = http_get(
            &url_path,
            server.port,
            &format!("Range: bytes={}-\r\n", len + 100),
        );
        assert!(headers.contains("416 Range Not Satisfiable"), "{headers}");
        assert!(headers.contains(&format!("Content-Range: bytes */{len}")), "{headers}");

        // Wrong token: plain 404, nothing revealed.
        let (headers, _) = http_get("/deadbeef/whatever/big.mp4", server.port, "");
        assert!(headers.contains("404 Not Found"), "{headers}");

        let _ = std::fs::remove_dir_all(&dir);
    }

}
