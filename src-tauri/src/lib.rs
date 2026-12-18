// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

mod engine;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Native "open video" dialog; the chosen path feeds the FFmpeg
        // engine (probe / frame extraction / proxy) and the asset protocol.
        .plugin(tauri_plugin_dialog::init())
        // One annotated video export session at a time (phase 7b).
        .manage(engine::ExportState::default())
        .invoke_handler(tauri::generate_handler![
            engine::engine_status,
            engine::probe_video,
            engine::extract_frame,
            engine::make_proxy,
            engine::export_video_begin,
            engine::export_video_write_frame,
            engine::export_video_finish,
            engine::export_video_cancel
        ])
        .run(tauri::generate_context!())
        .expect("Kinetika could not start");
}
