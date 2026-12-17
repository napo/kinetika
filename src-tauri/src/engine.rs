// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

//! FFmpeg engine (phase 2): probing, frame-accurate extraction and proxy
//! creation, driven through the `ffmpeg` / `ffprobe` command-line tools.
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
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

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

fn validate_video_path(path: &str) -> Result<PathBuf, String> {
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
    args.push(format!("scale=w='min({max_width},iw)':h=-2").into());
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
) -> Result<ExtractedFrame, String> {
    let ffmpeg = require_tool("ffmpeg")?;
    let max_width = max_width.clamp(160, 3840);
    let dir = cache_dir(app, "frames")?;
    let key = fnv1a64(&format!(
        "{}|frame|{}|{}",
        file_fingerprint(path)?,
        timestamp_ms,
        max_width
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
        match extract_frame_once(&ffmpeg, path, timestamp_ms, max_width, true) {
            Ok(bytes) => (bytes, true),
            Err(_) => (
                extract_frame_once(&ffmpeg, path, timestamp_ms, max_width, false)?,
                false,
            ),
        }
    } else {
        (
            extract_frame_once(&ffmpeg, path, timestamp_ms, max_width, false)?,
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
    // Downscale only, keep aspect, even dimensions for H.264.
    args.push("-vf".into());
    args.push(format!("scale=w=-2:h='min({target_height},ih)'").into());
    // CPU x264 always: encoding must work without any GPU.
    for arg in [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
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
                    if duration_sec > 0.0 {
                        if let Ok(out_ms) = value.trim().parse::<f64>() {
                            let percent =
                                (out_ms / 1_000_000.0 / duration_sec * 100.0).clamp(0.0, 100.0);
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
) -> Result<ProxyResult, String> {
    let ffmpeg = require_tool("ffmpeg")?;
    let target_height = target_height.clamp(240, 1080);
    let dir = cache_dir(app, "proxies")?;
    let key = fnv1a64(&format!(
        "{}|proxy|{}",
        file_fingerprint(path)?,
        target_height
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
    });
    let gop_frames = if probe.fps > 0.0 {
        probe.fps.round().clamp(1.0, 240.0) as u32
    } else {
        30
    };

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
        ) {
            Ok(()) => true,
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
) -> Result<ExtractedFrame, String> {
    let path = validate_video_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        extract_frame_blocking(&app, &path, timestamp_ms, max_width, &performance_mode)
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
) -> Result<ProxyResult, String> {
    let path = validate_video_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        make_proxy_blocking(&app, &path, target_height, &performance_mode)
    })
    .await
    .map_err(|e| format!("process_failed: {e}"))?
}
