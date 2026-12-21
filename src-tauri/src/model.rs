// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Native detection-model download for the desktop shell.
//!
//! The curated model lives on GitHub Releases, whose assets are
//! served without CORS headers, so a webview fetch is blocked
//! (verified 2026-12-18). Downloading from Rust avoids CORS
//! entirely. The file is checksum-verified and cached in the app
//! data directory; progress is emitted as `model-download-progress`
//! events. Errors are stable codes mapped to i18n in the frontend.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::Write;
use tauri::{AppHandle, Emitter, Manager};

/// Hard bound, mirrors MAX_MODEL_BYTES in src/core/detection.ts.
const MAX_MODEL_BYTES: u64 = 200 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedModel {
    pub name: String,
    pub size_bytes: u64,
    pub sha256: String,
    /// Base64 bytes for the webview (ONNX session + IndexedDB cache).
    pub base64: String,
    pub from_cache: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Only plain file names may land in the cache directory.
fn safe_model_name(name: &str) -> Result<String, String> {
    let base = std::path::Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "model_not-onnx".to_string())?;
    if !base.to_lowercase().ends_with(".onnx") {
        return Err("model_not-onnx".to_string());
    }
    Ok(base.to_string())
}

#[tauri::command]
pub async fn download_model(
    app: AppHandle,
    url: String,
    name: String,
    expected_sha256: String,
) -> Result<DownloadedModel, String> {
    let name = safe_model_name(&name)?;
    if !url.starts_with("https://") {
        return Err("download_http".to_string());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "download_unknown".to_string())?
        .join("models");
    std::fs::create_dir_all(&dir).map_err(|_| "download_unknown".to_string())?;
    let path = dir.join(&name);

    // Cache hit: verify before trusting, delete on mismatch.
    if let Ok(bytes) = std::fs::read(&path) {
        let actual = sha256_hex(&bytes);
        if actual == expected_sha256 {
            return Ok(DownloadedModel {
                name,
                size_bytes: bytes.len() as u64,
                sha256: actual,
                base64: base64_encode(&bytes),
                from_cache: true,
            });
        }
        let _ = std::fs::remove_file(&path);
    }

    let client = reqwest::Client::builder()
        .build()
        .map_err(|_| "download_unknown".to_string())?;
    let mut response = client
        .get(&url)
        .send()
        .await
        .map_err(|_| "download_cors_or_network".to_string())?;
    if !response.status().is_success() {
        return Err(format!("download_http:{}", response.status().as_u16()));
    }
    let total = response.content_length();
    if total.is_some_and(|t| t > MAX_MODEL_BYTES) {
        return Err("model_too-large".to_string());
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "download_cors_or_network".to_string())?
    {
        bytes.extend_from_slice(&chunk);
        if bytes.len() as u64 > MAX_MODEL_BYTES {
            return Err("model_too-large".to_string());
        }
        let _ = app.emit(
            "model-download-progress",
            DownloadProgress { received: bytes.len() as u64, total },
        );
    }
    let actual = sha256_hex(&bytes);
    if actual != expected_sha256 {
        return Err("model_checksum".to_string());
    }
    // Write via a temp file so an interrupted download never leaves
    // a truncated model in the cache.
    let tmp = dir.join(format!("{name}.part"));
    {
        let mut file = std::fs::File::create(&tmp).map_err(|_| "download_unknown".to_string())?;
        file.write_all(&bytes).map_err(|_| "download_unknown".to_string())?;
    }
    std::fs::rename(&tmp, &path).map_err(|_| "download_unknown".to_string())?;
    Ok(DownloadedModel {
        name,
        size_bytes: bytes.len() as u64,
        sha256: actual,
        base64: base64_encode(&bytes),
        from_cache: false,
    })
}

/// Startup probe: return the newest cached .onnx in app data, if
/// any, so a desktop relaunch never asks for the model again even
/// when the webview IndexedDB was cleared or origin-scoped away.
#[tauri::command]
pub async fn cached_model(app: AppHandle) -> Result<Option<DownloadedModel>, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "download_unknown".to_string())?
        .join("models");
    let mut best: Option<(std::time::SystemTime, std::path::PathBuf)> = None;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let is_onnx = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("onnx"));
            if !is_onnx {
                continue;
            }
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            if best.as_ref().is_none_or(|(t, _)| modified > *t) {
                best = Some((modified, path));
            }
        }
    }
    let Some((_, path)) = best else { return Ok(None) };
    let bytes = std::fs::read(&path).map_err(|_| "download_unknown".to_string())?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_MODEL_BYTES {
        return Ok(None);
    }
    Ok(Some(DownloadedModel {
        name: path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("model.onnx")
            .to_string(),
        size_bytes: bytes.len() as u64,
        sha256: sha256_hex(&bytes),
        base64: base64_encode(&bytes),
        from_cache: true,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn sha256_matches_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn model_name_is_sanitized() {
        assert_eq!(safe_model_name("yolo11n.onnx").unwrap(), "yolo11n.onnx");
        assert_eq!(safe_model_name("../../etc/yolo11n.onnx").unwrap(), "yolo11n.onnx");
        assert!(safe_model_name("evil.exe").is_err());
    }
}
