// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

mod engine;
mod model;
mod remote;
mod stream;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Native "open video" dialog; the chosen path feeds the FFmpeg
        // engine (probe / frame extraction / proxy) and the asset protocol.
        .plugin(tauri_plugin_dialog::init())
        // Signed auto-update (GitHub Releases latest.json) + relaunch.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // One annotated video export session at a time (phase 7b).
        .manage(engine::ExportState::default())
        // Local range-streaming server for native playback (phase 9b).
        .manage(stream::StreamState::default())
        .invoke_handler(tauri::generate_handler![
            engine::engine_status,
            engine::probe_video,
            engine::extract_frame,
            engine::make_proxy,
            engine::cancel_proxy,
            engine::export_video_begin,
            engine::export_video_write_frame,
            engine::export_video_finish,
            engine::export_video_cancel,
            engine::scan_folder,
            stream::register_video_url,
            model::download_model,
            model::cached_model,
            remote::download_video_url
        ])
        .run(tauri::generate_context!())
        .expect("Kinetika could not start");
}
