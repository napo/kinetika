// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

//! FFmpeg engine (phase 2, extended in 7b): probing, frame-accurate
//! extraction, proxy creation, deinterlacing and annotated video export,
//! driven through the `ffmpeg` / `ffprobe` command-line tools.
//!
//! CPU-first by design: software decode is the default path that must always
//! work. In "auto" performance mode we first try `-hwaccel auto` and fall
//! back to software on any failure, so missing hardware acceleration can
//! never break a feature. Proxy encoding is always CPU x264.
//!
//! Security: paths are validated (existing regular file, known video
//! extension), processes are spawned with argument arrays (never a shell),
//! and every invocation has a timeout.
//!
//! Errors are stable English codes (`ffmpeg_not_found`, `probe_failed`, ...)
//! optionally followed by `: detail`; the UI maps codes to Italian text.

use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "mkv", "webm", "avi", "mpg", "mpeg", "ts", "mts", "m2ts", "wmv",
];
const FRAME_CACHE_MAX_FILES: usize = 200;
const FRAME_CACHE_MAX_BYTES: u64 = 64 * 1024 * 1024;
const PROXY_CACHE_MAX_FILES: usize = 4;
const PROXY_CACHE_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const FRAME_TIMEOUT: Duration = Duration::from_secs(60);
const PROXY_TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);
/// Proxy encode settings (phase 9b, mirrored in src/core/engine.ts):
/// ultrafast + CRF 24 + 30 fps cap measured ~2.8x faster than the old
/// veryfast/CRF 23/full-fps proxy on a synthetic 720p60 clip, at the
/// cost of a larger proxy file. Analysis rarely needs 60 fps playback;
/// frame-accurate stills still come from the original.
const PROXY_X264_PRESET: &str = "ultrafast";
const PROXY_CRF: &str = "24";
const PROXY_MAX_FPS: f64 = 30.0;
/// Set by the cancel_proxy command; checked by the proxy loop.
static PROXY_CANCELLED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
const EXPORT_FINISH_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Largest single composited frame accepted from the frontend.
const EXPORT_FRAME_MAX_BYTES: usize = 16 * 1024 * 1024;
/// Deinterlace filter (phase 7b), mirrored in src/core/videoExport.ts:
/// yadif send_frame keeps one progressive frame per input frame (timing
/// preserved), parity from stream metadata, applied to every frame
/// because the user explicitly enabled it. CPU-only.
const DEINTERLACE_FILTER: &str = "yadif=mode=send_frame:parity=auto:deint=all";

fn video_filter(deinterlace: bool, scale: String) -> String {
    if deinterlace {
        format!("{DEINTERLACE_FILTER},{scale}")
    } else {
        scale
    }
}

// ---------------------------------------------------------------------------
// Types returned to the frontend (camelCase JSON)
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub ffmpeg: bool,
    pub ffprobe: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VideoProbe {
    pub path: String,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub codec: String,
    /// Frames per second parsed from avg_frame_rate (fallback r_frame_rate).
    pub fps: f64,
    /// avg_frame_rate as reported by ffprobe, e.g. "30000/1001".
    pub fps_rational: String,
    pub total_frames: u64,
    pub file_size_bytes: u64,
    /// Display rotation in degrees (0, 90, 180, 270) when present.
    pub rotation_deg: i64,
    pub has_audio: bool,
    /// ffprobe field_order: "progressive", "tt", "bb", "tb", "bt", ...
    pub field_order: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedFrame {
    pub timestamp_ms: u64,
    pub mime_type: String,
    /// Base64-encoded JPEG, ready for a data: URL in the UI.
    pub jpeg_base64: String,
    pub byte_len: usize,
    pub cached: bool,
    /// True when hardware decode produced the frame (auto mode only).
    pub hardware_decode: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProxyResult {
    pub proxy_path: String,
    pub cached: bool,
    pub file_size_bytes: u64,
    pub target_height: u32,
    pub hardware_decode: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ProxyProgress {
    path: String,
    /// 0..=100, or -1 when duration is unknown.
    percent: f64,
    stage: String,
}

// ---------------------------------------------------------------------------
// Tool discovery
// ---------------------------------------------------------------------------

fn tool_candidates(name: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            out.push(dir.join(&exe));
        }
    }
    // Common install locations that may not be on PATH (GUI launches on
    // macOS often miss Homebrew paths).
    for dir in [
        "/usr/bin",
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/opt/local/bin",
        "C:\\ffmpeg\\bin",
        "C:\\Program Files\\ffmpeg\\bin",
    ] {
        out.push(PathBuf::from(dir).join(&exe));
    }
    out
}

fn find_tool(name: &str) -> Option<PathBuf> {
    tool_candidates(name).into_iter().find(|p| p.is_file())
}

fn require_tool(name: &str) -> Result<PathBuf, String> {
    find_tool(name).ok_or_else(|| format!("{name}_not_found"))
}

// ---------------------------------------------------------------------------
// Validation and hashing
// ---------------------------------------------------------------------------

pub(crate) fn validate_video_path(path: &str) -> Result<PathBuf, String> {
    let raw = PathBuf::from(path);
    let canonical = raw
        .canonicalize()
        .map_err(|_| "file_not_found".to_string())?;
    if !canonical.is_file() {
        return Err("not_a_file".to_string());
    }
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        return Err("unsupported_extension".to_string());
    }
    Ok(canonical)
}

/// FNV-1a 64-bit, stable across runs and mirrored in src/core/engine.ts.
fn fnv1a64(input: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn file_fingerprint(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("file_not_found: {e}"))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| format!("{}.{:09}", d.as_secs(), d.subsec_nanos()))
        .unwrap_or_default();
    Ok(format!(
        "{}|{}|{}",
        path.to_string_lossy(),
        meta.len(),
        mtime
    ))
}

fn cache_dir(app: &AppHandle, kind: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("cache_unavailable: {e}"))?;
    let dir = base.join(kind);
    fs::create_dir_all(&dir).map_err(|e| format!("cache_unavailable: {e}"))?;
    Ok(dir)
}

/// Evict oldest files until the directory is within bounds. `keep` (the file
/// just produced) is never evicted.
fn evict_cache(dir: &Path, max_files: usize, max_bytes: u64, keep: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(SystemTime, u64, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            Some((meta.modified().ok()?, meta.len(), e.path()))
        })
        .collect();
    files.sort_by_key(|(mtime, _, _)| *mtime);
    let mut total: u64 = files.iter().map(|(_, len, _)| *len).sum();
    let mut count = files.len();
    for (_, len, path) in files {
        if count <= max_files && total <= max_bytes {
            break;
        }
        if path == keep {
            continue;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
            count -= 1;
        }
    }
}

// ---------------------------------------------------------------------------
// Process helpers (argument arrays only, with timeouts)
// ---------------------------------------------------------------------------

struct Captured {
    success: bool,
    stdout: Vec<u8>,
    stderr: String,
}

fn base_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn spawn_reader<R: Read + Send + 'static>(mut reader: R) -> mpsc::Receiver<Vec<u8>> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = reader.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    rx
}

fn wait_with_timeout(child: &mut Child, timeout: Duration) -> Result<bool, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.success()),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("timeout".to_string());
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("process_failed: {e}")),
        }
    }
}

fn run_capture(program: &Path, args: &[OsString], timeout: Duration) -> Result<Captured, String> {
    let mut child = base_command(program)
        .args(args)
        .spawn()
        .map_err(|e| format!("process_failed: {e}"))?;
    let stdout_rx = child.stdout.take().map(spawn_reader);
    let stderr_rx = child.stderr.take().map(spawn_reader);
    let success = wait_with_timeout(&mut child, timeout)?;
    let stdout = stdout_rx
        .and_then(|rx| rx.recv_timeout(Duration::from_secs(5)).ok())
        .unwrap_or_default();
    let stderr = stderr_rx
        .and_then(|rx| rx.recv_timeout(Duration::from_secs(5)).ok())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    Ok(Captured {
        success,
        stdout,
        stderr,
    })
}

fn stderr_tail(stderr: &str) -> String {
    let tail: Vec<&str> = stderr.lines().rev().take(3).collect();
    tail.into_iter().rev().collect::<Vec<_>>().join(" | ")
}

fn parse_rational(value: &str) -> f64 {
    let mut parts = value.split('/');
    let num: f64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let den: f64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1.0);
    if den == 0.0 {
        0.0
    } else {
        num / den
    }
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        out.push(TABLE[(b[0] >> 2) as usize] as char);
        out.push(TABLE[(((b[0] & 0x03) << 4) | (b[1] >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(((b[1] & 0x0f) << 2) | (b[2] >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(b[2] & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn is_auto(mode: &str) -> bool {
    mode == "auto"
}

// ---------------------------------------------------------------------------
// Probe
// ---------------------------------------------------------------------------

fn probe_blocking(path: &Path) -> Result<VideoProbe, String> {
    let ffprobe = require_tool("ffprobe")?;
    let args: Vec<OsString> = [
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
    ]
    .iter()
    .map(OsString::from)
    .chain([path.as_os_str().to_os_string()])
    .collect();
    let captured = run_capture(&ffprobe, &args, PROBE_TIMEOUT)?;
    if !captured.success {
        return Err(format!("probe_failed: {}", stderr_tail(&captured.stderr)));
    }
    let json: serde_json::Value = serde_json::from_slice(&captured.stdout)
        .map_err(|e| format!("probe_failed: {e}"))?;
    let streams = json
        .get("streams")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    let video = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("video"))
        .ok_or_else(|| "no_video_stream".to_string())?;
    let has_audio = streams
        .iter()
        .any(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"));

    let get_f64 = |v: Option<&serde_json::Value>| -> f64 {
        v.and_then(|x| x.as_str().and_then(|s| s.parse().ok()).or_else(|| x.as_f64()))
            .unwrap_or(0.0)
    };
    let get_u64 = |v: Option<&serde_json::Value>| -> u64 {
        v.and_then(|x| x.as_str().and_then(|s| s.parse().ok()).or_else(|| x.as_u64()))
            .unwrap_or(0)
    };

    let format = json.get("format");
    let duration_sec = {
        let from_format = get_f64(format.and_then(|f| f.get("duration")));
        if from_format > 0.0 {
            from_format
        } else {
            get_f64(video.get("duration"))
        }
    };
    let fps_rational = video
        .get("avg_frame_rate")
        .and_then(|v| v.as_str())
        .filter(|s| parse_rational(s) > 0.0)
        .or_else(|| video.get("r_frame_rate").and_then(|v| v.as_str()))
        .unwrap_or("0/1")
        .to_string();
    let fps = parse_rational(&fps_rational);
    let total_frames = {
        let declared = get_u64(video.get("nb_frames"));
        if declared > 0 {
            declared
        } else if duration_sec > 0.0 && fps > 0.0 {
            (duration_sec * fps).round() as u64
        } else {
            0
        }
    };
    let rotation_deg = video
        .get("side_data_list")
        .and_then(|v| v.as_array())
        .and_then(|list| {
            list.iter()
                .find_map(|item| item.get("rotation").and_then(|r| r.as_i64()))
        })
        .or_else(|| {
            video
                .get("tags")
                .and_then(|t| t.get("rotate"))
                .and_then(|r| r.as_str())
                .and_then(|s| s.parse().ok())
        })
        .unwrap_or(0);

    Ok(VideoProbe {
        path: path.to_string_lossy().into_owned(),
        duration_sec,
        width: get_u64(video.get("width")) as u32,
        height: get_u64(video.get("height")) as u32,
        codec: video
            .get("codec_name")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        fps,
        fps_rational,
        total_frames,
        file_size_bytes: fs::metadata(path).map(|m| m.len()).unwrap_or(0),
        rotation_deg,
        has_audio,
        field_order: video
            .get("field_order")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
    })
}

// ---------------------------------------------------------------------------
// Frame extraction
// ---------------------------------------------------------------------------

fn extract_frame_once(
    ffmpeg: &Path,
    path: &Path,
    timestamp_ms: u64,
    max_width: u32,
    hardware: bool,
    deinterlace: bool,
) -> Result<Vec<u8>, String> {
    // Input seeking (-ss before -i): ffmpeg seeks to the nearest keyframe and
    // decodes/discards up to the exact timestamp, so the single output frame
    // is frame-accurate while staying fast on long GOPs and huge files.
    let mut args: Vec<OsString> = vec!["-v".into(), "error".into()];
    if hardware {
        args.push("-hwaccel".into());
        args.push("auto".into());
    }
    args.push("-ss".into());
    args.push(format!("{:.3}", timestamp_ms as f64 / 1000.0).into());
    args.push("-i".into());
    args.push(path.as_os_str().to_os_string());
    args.push("-frames:v".into());
    args.push("1".into());
    args.push("-vf".into());
    args.push(
        video_filter(
            deinterlace,
            format!("scale=w='min({max_width},iw)':h=-2"),
        )
        .into(),
    );
    args.push("-q:v".into());
    args.push("3".into());
    args.push("-f".into());
    args.push("image2pipe".into());
    args.push("-vcodec".into());
    args.push("mjpeg".into());
    args.push("pipe:1".into());

    let captured = run_capture(ffmpeg, &args, FRAME_TIMEOUT)?;
    if !captured.success || captured.stdout.len() < 4 {
        return Err(format!(
            "frame_extract_failed: {}",
            stderr_tail(&captured.stderr)
        ));
    }
    Ok(captured.stdout)
}

fn extract_frame_blocking(
    app: &AppHandle,
    path: &Path,
    timestamp_ms: u64,
    max_width: u32,
    mode: &str,
    deinterlace: bool,
) -> Result<ExtractedFrame, String> {
    let ffmpeg = require_tool("ffmpeg")?;
    let max_width = max_width.clamp(160, 3840);
    let dir = cache_dir(app, "frames")?;
    let key = fnv1a64(&format!(
        "{}|frame|{}|{}|{}",
        file_fingerprint(path)?,
        timestamp_ms,
        max_width,
        deinterlace
    ));
    let cache_file = dir.join(format!("{key}.jpg"));

    if let Ok(bytes) = fs::read(&cache_file) {
        if bytes.len() >= 4 {
            return Ok(ExtractedFrame {
                timestamp_ms,
                mime_type: "image/jpeg".to_string(),
                byte_len: bytes.len(),
                jpeg_base64: base64_encode(&bytes),
                cached: true,
                hardware_decode: false,
            });
        }
    }

    // Auto mode: hardware decode is a bonus; any failure retries in software.
    let (bytes, hardware_decode) = if is_auto(mode) {
        match extract_frame_once(&ffmpeg, path, timestamp_ms, max_width, true, deinterlace) {
            Ok(bytes) => (bytes, true),
            Err(_) => (
                extract_frame_once(&ffmpeg, path, timestamp_ms, max_width, false, deinterlace)?,
                false,
            ),
        }
    } else {
        (
            extract_frame_once(&ffmpeg, path, timestamp_ms, max_width, false, deinterlace)?,
            false,
        )
    };

    let _ = fs::write(&cache_file, &bytes);
    evict_cache(&dir, FRAME_CACHE_MAX_FILES, FRAME_CACHE_MAX_BYTES, &cache_file);

    Ok(ExtractedFrame {
        timestamp_ms,
        mime_type: "image/jpeg".to_string(),
        byte_len: bytes.len(),
        jpeg_base64: base64_encode(&bytes),
        cached: false,
        hardware_decode,
    })
}

// ---------------------------------------------------------------------------
// Proxy creation
// ---------------------------------------------------------------------------

fn run_proxy_once(
    app: &AppHandle,
    ffmpeg: &Path,
    path: &Path,
    tmp_file: &Path,
    target_height: u32,
    gop_frames: u32,
    hardware: bool,
    duration_sec: f64,
    deinterlace: bool,
    source_fps: f64,
    range_sec: Option<f64>,
) -> Result<(), String> {
    let mut args: Vec<OsString> = vec![
        "-v".into(),
        "error".into(),
        "-nostats".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-y".into(),
    ];
    if hardware {
        args.push("-hwaccel".into());
        args.push("auto".into());
    }
    args.push("-i".into());
    args.push(path.as_os_str().to_os_string());
    if let Some(range) = range_sec {
        // Quick range proxy: first N seconds only (output-side -t keeps
        // timestamps starting at zero, so analysis time is unchanged).
        args.push("-t".into());
        args.push(format!("{range:.3}").into());
    }
    // Cap fps, downscale only, keep aspect, even dimensions for H.264.
    let scale = format!("scale=w=-2:h='min({target_height},ih)'");
    let chain = if source_fps > PROXY_MAX_FPS + 0.5 {
        format!("fps={},{}", PROXY_MAX_FPS as u32, scale)
    } else {
        scale
    };
    args.push("-vf".into());
    args.push(video_filter(deinterlace, chain).into());
    // CPU x264 always: encoding must work without any GPU.
    for arg in [
        "-c:v",
        "libx264",
        "-preset",
        PROXY_X264_PRESET,
        "-crf",
        PROXY_CRF,
        "-pix_fmt",
        "yuv420p",
        "-sc_threshold",
        "0",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
    ] {
        args.push(arg.into());
    }
    // One keyframe per second: scrubbing and frame stepping stay snappy.
    args.push("-g".into());
    args.push(gop_frames.to_string().into());
    args.push("-keyint_min".into());
    args.push(gop_frames.to_string().into());
    args.push(tmp_file.as_os_str().to_os_string());

    let mut child = base_command(ffmpeg)
        .args(&args)
        .spawn()
        .map_err(|e| format!("process_failed: {e}"))?;
    let stderr_rx = child.stderr.take().map(spawn_reader);

    // Stream -progress lines from stdout and forward percent to the UI.
    let (line_tx, line_rx) = mpsc::channel::<String>();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        if line_tx.send(line).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }

    let deadline = Instant::now() + PROXY_TIMEOUT;
    let mut last_percent = -1.0_f64;
    loop {
        match line_rx.recv_timeout(Duration::from_millis(250)) {
            Ok(line) => {
                if let Some(value) = line.strip_prefix("out_time_ms=") {
                    let total = range_sec.unwrap_or(duration_sec);
                    if total > 0.0 {
                        if let Ok(out_ms) = value.trim().parse::<f64>() {
                            let percent =
                                (out_ms / 1_000_000.0 / total * 100.0).clamp(0.0, 100.0);
                            if (percent - last_percent).abs() >= 1.0 {
                                last_percent = percent;
                                let _ = app.emit(
                                    "proxy-progress",
                                    ProxyProgress {
                                        path: path.to_string_lossy().into_owned(),
                                        percent,
                                        stage: "encoding".to_string(),
                                    },
                                );
                            }
                        }
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if PROXY_CANCELLED.load(std::sync::atomic::Ordering::Relaxed) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("cancelled".to_string());
                }
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("timeout".to_string());
                }
            }
            Err(e) => return Err(format!("process_failed: {e}")),
        }
    }
    let success = wait_with_timeout(&mut child, Duration::from_secs(30))?;
    let stderr = stderr_rx
        .and_then(|rx| rx.recv_timeout(Duration::from_secs(5)).ok())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    if !success {
        return Err(format!("proxy_failed: {}", stderr_tail(&stderr)));
    }
    Ok(())
}

fn make_proxy_blocking(
    app: &AppHandle,
    path: &Path,
    target_height: u32,
    mode: &str,
    deinterlace: bool,
    range_sec: Option<f64>,
) -> Result<ProxyResult, String> {
    PROXY_CANCELLED.store(false, std::sync::atomic::Ordering::Relaxed);
    let ffmpeg = require_tool("ffmpeg")?;
    let target_height = target_height.clamp(240, 1080);
    let dir = cache_dir(app, "proxies")?;
    let range_key = range_sec.map(|r| format!("{r:.0}")).unwrap_or_default();
    let key = fnv1a64(&format!(
        "{}|proxy|{}|{}|{}|{}|{}",
        file_fingerprint(path)?,
        target_height,
        deinterlace,
        PROXY_X264_PRESET,
        PROXY_CRF,
        range_key
    ));
    let proxy_file = dir.join(format!("{key}.mp4"));

    if let Ok(meta) = fs::metadata(&proxy_file) {
        if meta.len() > 0 {
            return Ok(ProxyResult {
                proxy_path: proxy_file.to_string_lossy().into_owned(),
                cached: true,
                file_size_bytes: meta.len(),
                target_height,
                hardware_decode: false,
            });
        }
    }

    // Probe first: duration drives progress percent, fps drives GOP size.
    let probe = probe_blocking(path).unwrap_or(VideoProbe {
        path: path.to_string_lossy().into_owned(),
        duration_sec: 0.0,
        width: 0,
        height: 0,
        codec: String::new(),
        fps: 30.0,
        fps_rational: String::new(),
        total_frames: 0,
        file_size_bytes: 0,
        rotation_deg: 0,
        has_audio: false,
        field_order: "unknown".to_string(),
    });
    // GOP follows the capped output fps (one keyframe per second).
    let output_fps = if probe.fps > 0.0 {
        probe.fps.min(PROXY_MAX_FPS)
    } else {
        PROXY_MAX_FPS
    };
    let gop_frames = output_fps.round().clamp(1.0, 240.0) as u32;

    let tmp_file = dir.join(format!("{key}.tmp.mp4"));
    let _ = fs::remove_file(&tmp_file);

    let hardware_decode = if is_auto(mode) {
        match run_proxy_once(
            app,
            &ffmpeg,
            path,
            &tmp_file,
            target_height,
            gop_frames,
            true,
            probe.duration_sec,
            deinterlace,
            probe.fps,
            range_sec,
        ) {
            Ok(()) => true,
            Err(error) if error == "cancelled" => return Err(error),
            Err(_) => {
                // Hardware decode is optional: retry fully in software.
                let _ = fs::remove_file(&tmp_file);
                run_proxy_once(
                    app,
                    &ffmpeg,
                    path,
                    &tmp_file,
                    target_height,
                    gop_frames,
                    false,
                    probe.duration_sec,
                    deinterlace,
                    probe.fps,
                    range_sec,
                )?;
                false
            }
        }
    } else {
        run_proxy_once(
            app,
            &ffmpeg,
            path,
            &tmp_file,
            target_height,
            gop_frames,
            false,
            probe.duration_sec,
            deinterlace,
            probe.fps,
            range_sec,
        )?;
        false
    };

    fs::rename(&tmp_file, &proxy_file)
        .map_err(|e| format!("proxy_failed: cannot store proxy: {e}"))?;
    evict_cache(&dir, PROXY_CACHE_MAX_FILES, PROXY_CACHE_MAX_BYTES, &proxy_file);
    let _ = app.emit(
        "proxy-progress",
        ProxyProgress {
            path: path.to_string_lossy().into_owned(),
            percent: 100.0,
            stage: "done".to_string(),
        },
    );

    Ok(ProxyResult {
        file_size_bytes: fs::metadata(&proxy_file).map(|m| m.len()).unwrap_or(0),
        proxy_path: proxy_file.to_string_lossy().into_owned(),
        cached: false,
        target_height,
        hardware_decode,
    })
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn engine_status() -> EngineStatus {
    let ffmpeg = find_tool("ffmpeg");
    let ffprobe = find_tool("ffprobe");
    EngineStatus {
        ffmpeg: ffmpeg.is_some(),
        ffprobe: ffprobe.is_some(),
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().into_owned()),
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().into_owned()),
    }
}

#[tauri::command]
pub async fn probe_video(path: String) -> Result<VideoProbe, String> {
    let path = validate_video_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || probe_blocking(&path))
        .await
        .map_err(|e| format!("process_failed: {e}"))?
}

#[tauri::command]
pub async fn extract_frame(
    app: AppHandle,
    path: String,
    timestamp_ms: u64,
    max_width: u32,
    performance_mode: String,
    deinterlace: bool,
) -> Result<ExtractedFrame, String> {
    let path = validate_video_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        extract_frame_blocking(
            &app,
            &path,
            timestamp_ms,
            max_width,
            &performance_mode,
            deinterlace,
        )
    })
    .await
    .map_err(|e| format!("process_failed: {e}"))?
}

#[tauri::command]
pub async fn make_proxy(
    app: AppHandle,
    path: String,
    target_height: u32,
    performance_mode: String,
    deinterlace: bool,
    range_sec: Option<f64>,
) -> Result<ProxyResult, String> {
    let path = validate_video_path(&path)?;
    let range_sec = range_sec.filter(|r| *r > 0.0 && *r <= 24.0 * 3600.0);
    tauri::async_runtime::spawn_blocking(move || {
        make_proxy_blocking(
            &app,
            &path,
            target_height,
            &performance_mode,
            deinterlace,
            range_sec,
        )
    })
    .await
    .map_err(|e| format!("process_failed: {e}"))?
}

/// Cancel the running proxy creation, if any (phase 9b).
#[tauri::command]
pub fn cancel_proxy() {
    PROXY_CANCELLED.store(true, std::sync::atomic::Ordering::Relaxed);
}

// ---------------------------------------------------------------------------
// Annotated video export (phase 7b)
//
// The frontend composites each output frame (video + overlay, same
// drawing code as the stage) and streams JPEG frames here; this
// session pipes them into FFmpeg (image2pipe -> CPU x264 MP4).
// Audio, when requested, comes from the original file trimmed to the
// exported range and tempo-adjusted; the frontend drops audio for
// keyframe-pause/slideshow exports, where it could not stay in sync.
// One session at a time; frames are written through, never buffered
// whole, so memory stays bounded. Output lands in the user's
// Downloads folder via a temp file renamed on success.
// ---------------------------------------------------------------------------

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportAudioSpec {
    pub source_path: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub speed: f64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoResult {
    pub output_path: String,
    pub file_size_bytes: u64,
    pub frames_written: u64,
}

struct ExportSession {
    child: Child,
    stdin: std::process::ChildStdin,
    tmp_file: PathBuf,
    final_file: PathBuf,
    frames_written: u64,
    stderr_tail: Arc<Mutex<String>>,
}

/// Tauri-managed state: at most one annotated export at a time.
#[derive(Default)]
pub struct ExportState(Mutex<Option<ExportSession>>);

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    fn value(byte: u8) -> Result<u32, String> {
        match byte {
            b'A'..=b'Z' => Ok(u32::from(byte - b'A')),
            b'a'..=b'z' => Ok(u32::from(byte - b'a' + 26)),
            b'0'..=b'9' => Ok(u32::from(byte - b'0' + 52)),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("invalid_frame_data".to_string()),
        }
    }
    let bytes: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if bytes.len() % 4 != 0 {
        return Err("invalid_frame_data".to_string());
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        let pad = chunk.iter().filter(|&&b| b == b'=').count();
        if pad > 2 {
            return Err("invalid_frame_data".to_string());
        }
        let mut acc: u32 = 0;
        for (i, &byte) in chunk.iter().enumerate() {
            let v = if byte == b'=' { 0 } else { value(byte)? };
            acc |= v << (18 - 6 * i);
        }
        out.push((acc >> 16) as u8);
        if pad < 2 {
            out.push((acc >> 8) as u8);
        }
        if pad < 1 {
            out.push(acc as u8);
        }
    }
    Ok(out)
}

/// atempo chain mirrored from src/core/videoExport.ts.
fn atempo_chain(speed: f64) -> String {
    if !(speed > 0.0) || speed == 1.0 {
        return "atempo=1.0".to_string();
    }
    let mut parts: Vec<String> = Vec::new();
    let mut remaining = speed;
    while remaining < 0.5 {
        parts.push("atempo=0.5".to_string());
        remaining /= 0.5;
    }
    while remaining > 2.0 {
        parts.push("atempo=2.0".to_string());
        remaining /= 2.0;
    }
    let tail = format!("{remaining:.4}");
    let tail = tail.trim_end_matches('0').trim_end_matches('.');
    parts.push(format!("atempo={}", if tail.is_empty() { "1.0" } else { tail }));
    parts.join(",")
}

fn format_fps(fps: f64) -> String {
    if fps.fract() == 0.0 {
        format!("{}", fps as i64)
    } else {
        format!("{fps:.3}")
    }
}

/// FFmpeg arguments mirrored from annotatedVideoFfmpegArgs in
/// src/core/videoExport.ts; keep the two in sync.
fn annotated_video_args(
    fps: f64,
    duration_sec: f64,
    audio: Option<(&Path, &ExportAudioSpec)>,
    output: &Path,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec![
        "-v".into(),
        "error".into(),
        "-y".into(),
        "-f".into(),
        "image2pipe".into(),
        "-framerate".into(),
        format_fps(fps).into(),
        "-i".into(),
        "pipe:0".into(),
    ];
    if let Some((source, spec)) = audio {
        args.push("-ss".into());
        args.push(format!("{:.3}", spec.start_sec).into());
        args.push("-to".into());
        args.push(format!("{:.3}", spec.end_sec).into());
        args.push("-i".into());
        args.push(source.as_os_str().to_os_string());
    }
    args.push("-map".into());
    args.push("0:v:0".into());
    if let Some((_, spec)) = audio {
        args.push("-map".into());
        args.push("1:a:0".into());
        args.push("-af".into());
        args.push(format!("{},apad", atempo_chain(spec.speed)).into());
        args.push("-c:a".into());
        args.push("aac".into());
        args.push("-b:a".into());
        args.push("160k".into());
    }
    for arg in [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv420p",
    ] {
        args.push(arg.into());
    }
    args.push("-r".into());
    args.push(format_fps(fps).into());
    args.push("-t".into());
    args.push(format!("{duration_sec:.3}").into());
    args.push("-movflags".into());
    args.push("+faststart".into());
    args.push("-f".into());
    args.push("mp4".into());
    args.push(output.as_os_str().to_os_string());
    args
}

/// A plain MP4 basename: no separators, no traversal, bounded length.
fn validate_export_filename(filename: &str) -> Result<String, String> {
    let name = filename.trim();
    if name.is_empty()
        || name.len() > 180
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || !name.to_ascii_lowercase().ends_with(".mp4")
    {
        return Err("invalid_filename".to_string());
    }
    Ok(name.to_string())
}

fn uniquify(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "kinetika".to_string());
    for n in 1..1000 {
        let candidate = path.with_file_name(format!("{stem}-{n}.mp4"));
        if !candidate.exists() {
            return candidate;
        }
    }
    path
}

fn export_begin_blocking(
    app: &AppHandle,
    state: &ExportState,
    filename: &str,
    fps: f64,
    duration_sec: f64,
    audio: Option<ExportAudioSpec>,
) -> Result<String, String> {
    let ffmpeg = require_tool("ffmpeg")?;
    let filename = validate_export_filename(filename)?;
    if !(fps > 0.0 && fps <= 120.0) || !(duration_sec > 0.0 && duration_sec <= 4.0 * 3600.0) {
        return Err("invalid_export_plan".to_string());
    }
    let audio_path = match &audio {
        Some(spec) => {
            if !(spec.end_sec > spec.start_sec && spec.start_sec >= 0.0 && spec.speed > 0.0) {
                return Err("invalid_export_plan".to_string());
            }
            Some(validate_video_path(&spec.source_path)?)
        }
        None => None,
    };
    let downloads = app
        .path()
        .download_dir()
        .map_err(|e| format!("cache_unavailable: {e}"))?;
    fs::create_dir_all(&downloads).map_err(|e| format!("cache_unavailable: {e}"))?;
    let final_file = uniquify(downloads.join(&filename));
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_file = downloads.join(format!(".kinetika-export-{stamp}.tmp.mp4"));

    let mut guard = state.0.lock().map_err(|_| "export_failed".to_string())?;
    if guard.is_some() {
        return Err("export_in_progress".to_string());
    }

    let args = annotated_video_args(
        fps,
        duration_sec,
        audio_path
            .as_deref()
            .zip(audio.as_ref())
            .map(|(path, spec)| (path, spec)),
        &tmp_file,
    );
    let mut command = base_command(&ffmpeg);
    command.stdin(Stdio::piped());
    let mut child = command
        .args(&args)
        .spawn()
        .map_err(|e| format!("process_failed: {e}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "export_failed".to_string())?;
    // Drain stdout (progress/errors go to stderr; stdout unused) and
    // keep the last stderr lines for honest error reporting.
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut sink = stdout;
            let mut buf = [0u8; 4096];
            while sink.read(&mut buf).map(|n| n > 0).unwrap_or(false) {}
        });
    }
    let stderr_tail = Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let tail = Arc::clone(&stderr_tail);
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                if let Ok(line) = line {
                    if let Ok(mut guard) = tail.lock() {
                        guard.push_str(&line);
                        guard.push('\n');
                        if guard.len() > 4096 {
                            let cut = guard.len() - 4096;
                            guard.drain(..cut);
                        }
                    }
                }
            }
        });
    }

    *guard = Some(ExportSession {
        child,
        stdin,
        tmp_file,
        final_file: final_file.clone(),
        frames_written: 0,
        stderr_tail,
    });
    Ok(final_file.to_string_lossy().into_owned())
}

fn take_session(state: &ExportState) -> Result<ExportSession, String> {
    let mut guard = state.0.lock().map_err(|_| "export_failed".to_string())?;
    guard.take().ok_or_else(|| "export_not_started".to_string())
}

#[tauri::command]
pub async fn export_video_begin(
    app: AppHandle,
    state: State<'_, ExportState>,
    filename: String,
    fps: f64,
    duration_sec: f64,
    audio: Option<ExportAudioSpec>,
) -> Result<String, String> {
    // State is not 'static; run inline (spawning is fast) instead of
    // spawn_blocking. The heavy work is the frame streaming itself.
    export_begin_blocking(&app, &state, &filename, fps, duration_sec, audio)
}

#[tauri::command]
pub async fn export_video_write_frame(
    state: State<'_, ExportState>,
    jpeg_base64: String,
) -> Result<u64, String> {
    let bytes = base64_decode(&jpeg_base64)?;
    if bytes.len() < 4 || bytes.len() > EXPORT_FRAME_MAX_BYTES {
        return Err("invalid_frame_data".to_string());
    }
    let mut guard = state.0.lock().map_err(|_| "export_failed".to_string())?;
    let session = guard
        .as_mut()
        .ok_or_else(|| "export_not_started".to_string())?;
    session
        .stdin
        .write_all(&bytes)
        .map_err(|e| format!("export_failed: {e}"))?;
    session.frames_written += 1;
    Ok(session.frames_written)
}

#[tauri::command]
pub async fn export_video_finish(
    state: State<'_, ExportState>,
) -> Result<ExportVideoResult, String> {
    let mut session = take_session(&state)?;
    // Closing stdin signals end of the image stream to FFmpeg.
    drop(session.stdin);
    let success = wait_with_timeout(&mut session.child, EXPORT_FINISH_TIMEOUT)?;
    if !success || session.frames_written == 0 {
        let tail = session
            .stderr_tail
            .lock()
            .map(|guard| stderr_tail(&guard))
            .unwrap_or_default();
        let _ = fs::remove_file(&session.tmp_file);
        return Err(format!("export_failed: {tail}"));
    }
    fs::rename(&session.tmp_file, &session.final_file)
        .map_err(|e| format!("export_failed: cannot store export: {e}"))?;
    Ok(ExportVideoResult {
        file_size_bytes: fs::metadata(&session.final_file)
            .map(|m| m.len())
            .unwrap_or(0),
        output_path: session.final_file.to_string_lossy().into_owned(),
        frames_written: session.frames_written,
    })
}

#[tauri::command]
pub async fn export_video_cancel(state: State<'_, ExportState>) -> Result<(), String> {
    if let Ok(mut session) = take_session(&state) {
        let _ = session.child.kill();
        let _ = session.child.wait();
        let _ = fs::remove_file(&session.tmp_file);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Favorite folder scan (phase 9a)
// ---------------------------------------------------------------------------
//
// Bounded recursive listing of video files inside a folder the user
// explicitly chose in the native dialog. Depth and entry count are
// capped (mirrored in src/core/library.ts), hidden entries and
// symlinks are skipped (no escaping the chosen tree), and no process
// is spawned. Errors are stable codes: folder_not_found/not_a_folder.

const FOLDER_SCAN_MAX_ENTRIES: usize = 500;
const FOLDER_SCAN_MAX_DEPTH: usize = 2;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FolderScanEntry {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub size_bytes: u64,
    pub modified_at_ms: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FolderScanResult {
    pub folder: String,
    pub entries: Vec<FolderScanEntry>,
    /// True when the entry bound cut the listing short.
    pub truncated: bool,
}

fn is_video_file_name(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    name.contains('.') && VIDEO_EXTENSIONS.contains(&ext.as_str())
}

fn scan_dir(
    root: &Path,
    dir: &Path,
    depth: usize,
    entries: &mut Vec<FolderScanEntry>,
    truncated: &mut bool,
) {
    if entries.len() >= FOLDER_SCAN_MAX_ENTRIES {
        *truncated = true;
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    let mut children: Vec<PathBuf> = read.flatten().map(|e| e.path()).collect();
    children.sort();
    for child in children {
        if entries.len() >= FOLDER_SCAN_MAX_ENTRIES {
            *truncated = true;
            return;
        }
        let name = child
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = child.symlink_metadata().map(|m| m.file_type()) else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if depth < FOLDER_SCAN_MAX_DEPTH {
                scan_dir(root, &child, depth + 1, entries, truncated);
            }
            continue;
        }
        if !file_type.is_file() || !is_video_file_name(&name) {
            continue;
        }
        let meta = fs::metadata(&child).ok();
        let modified_at_ms = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        entries.push(FolderScanEntry {
            name,
            path: child.to_string_lossy().into_owned(),
            relative_path: child
                .strip_prefix(root)
                .unwrap_or(&child)
                .to_string_lossy()
                .into_owned(),
            size_bytes: meta.map(|m| m.len()).unwrap_or(0),
            modified_at_ms,
        });
    }
}

fn scan_folder_impl(path: &str) -> Result<FolderScanResult, String> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "folder_not_found".to_string())?;
    if !canonical.is_dir() {
        return Err("not_a_folder".to_string());
    }
    let mut entries = Vec::new();
    let mut truncated = false;
    scan_dir(&canonical, &canonical, 0, &mut entries, &mut truncated);
    entries.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(FolderScanResult {
        folder: canonical.to_string_lossy().into_owned(),
        entries,
        truncated,
    })
}

#[tauri::command]
pub async fn scan_folder(path: String) -> Result<FolderScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || scan_folder_impl(&path))
        .await
        .map_err(|e| format!("folder_not_found: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_names_match_extensions_only() {
        assert!(is_video_file_name("match.mp4"));
        assert!(is_video_file_name("clip.MOV"));
        assert!(!is_video_file_name("notes.txt"));
        assert!(!is_video_file_name("mp4"));
    }

    #[test]
    fn scan_is_bounded_and_skips_hidden_and_non_video() {
        let root = std::env::temp_dir().join(format!(
            "kinetika-scan-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub/deep/deeper")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        for rel in [
            "a.mp4",
            "notes.txt",
            "sub/b.mkv",
            "sub/deep/c.webm",
            "sub/deep/deeper/d.mp4",
            ".hidden/e.mp4",
            ".dot.mp4",
        ] {
            fs::write(root.join(rel), b"x").unwrap();
        }
        let result = scan_folder_impl(root.to_str().unwrap()).unwrap();
        let names: Vec<&str> = result
            .entries
            .iter()
            .map(|e| e.relative_path.as_str())
            .collect();
        // Depth 2 from the root: sub/deep is listed, deeper is not.
        assert_eq!(names, vec!["a.mp4", "sub/b.mkv", "sub/deep/c.webm"]);
        assert!(!result.truncated);
        assert!(scan_folder_impl("/definitely/not/here").is_err());
        assert!(scan_folder_impl(root.join("a.mp4").to_str().unwrap()).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
