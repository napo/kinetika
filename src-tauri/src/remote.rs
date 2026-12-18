// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Download a remote video URL into the app-data cache (desktop).
//!
//! Streaming a remote URL in the webview works for playback, but
//! frame capture needs CORS on the server and the FFmpeg engine
//! needs a local path. Downloading from Rust avoids CORS entirely
//! and gives the engine a file, exactly like a local open. The
//! cache is keyed by the URL hash, bounded, and safe to delete.
//! Errors are stable codes mapped to i18n in the frontend.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::Write;
use tauri::{AppHandle, Emitter, Manager};

/// Hard bound for a cached remote video (4 GiB).
const MAX_VIDEO_BYTES: u64 = 4 * 1024 * 1024 * 1024;

const VIDEO_EXTENSIONS: [&str; 12] = [
    "mp4", "m4v", "mov", "mkv", "webm", "avi", "mpg", "mpeg", "ts", "mts", "m2ts", "wmv",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedVideo {
    pub path: String,
    pub size_bytes: u64,
    pub from_cache: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

/// Cache file name: URL hash + sanitized display name, so the same
/// URL always lands on the same file and different URLs never
/// collide on a shared file name.
fn cache_file_name(url: &str, name: &str) -> Result<String, String> {
    let base = std::path::Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "url_not_video".to_string())?;
    let ext = base
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase();
    if !VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        return Err("url_not_video".to_string());
    }
    let safe: String = base
        .chars()
        .map(|c| if c.is_alphanumeric() || "._-".contains(c) { c } else { '_' })
        .collect();
    let digest = Sha256::digest(url.as_bytes());
    let hash: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    Ok(format!("{hash}-{safe}"))
}

#[tauri::command]
pub async fn download_video_url(
    app: AppHandle,
    url: String,
    name: String,
) -> Result<DownloadedVideo, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("url_scheme".to_string());
    }
    let file_name = cache_file_name(&url, &name)?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "download_unknown".to_string())?
        .join("remote-videos");
    std::fs::create_dir_all(&dir).map_err(|_| "download_unknown".to_string())?;
    let path = dir.join(&file_name);

    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 0 {
            return Ok(DownloadedVideo {
                path: path.to_string_lossy().into_owned(),
                size_bytes: meta.len(),
                from_cache: true,
            });
        }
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
    if let Some(content_type) = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        if content_type.contains("text/html") {
            return Err("url_not_video".to_string());
        }
    }
    let total = response.content_length();
    if total.is_some_and(|t| t > MAX_VIDEO_BYTES) {
        return Err("url_too_large".to_string());
    }
    // Stream to a .part file: an interrupted download never leaves
    // a truncated video in the cache, and memory stays flat.
    let tmp = dir.join(format!("{file_name}.part"));
    let mut received: u64 = 0;
    {
        let mut file = std::fs::File::create(&tmp).map_err(|_| "download_unknown".to_string())?;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "download_cors_or_network".to_string())?
        {
            received += chunk.len() as u64;
            if received > MAX_VIDEO_BYTES {
                let _ = std::fs::remove_file(&tmp);
                return Err("url_too_large".to_string());
            }
            file.write_all(&chunk)
                .map_err(|_| "download_unknown".to_string())?;
            let _ = app.emit(
                "video-download-progress",
                DownloadProgress { received, total },
            );
        }
    }
    if received == 0 {
        let _ = std::fs::remove_file(&tmp);
        return Err("url_not_video".to_string());
    }
    std::fs::rename(&tmp, &path).map_err(|_| "download_unknown".to_string())?;
    Ok(DownloadedVideo {
        path: path.to_string_lossy().into_owned(),
        size_bytes: received,
        from_cache: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_name_is_stable_and_sanitized() {
        let a = cache_file_name("https://x.test/rallies1.mp4", "rallies1.mp4").unwrap();
        let b = cache_file_name("https://x.test/rallies1.mp4", "rallies1.mp4").unwrap();
        let c = cache_file_name("https://y.test/rallies1.mp4", "rallies1.mp4").unwrap();
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.ends_with("-rallies1.mp4"));
        assert!(cache_file_name("https://x.test/page", "page.html").is_err());
        assert!(cache_file_name("https://x.test/v.mp4", "../../etc/v.mp4")
            .unwrap()
            .ends_with("-v.mp4"));
    }
}
