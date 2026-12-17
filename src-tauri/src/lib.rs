// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Native "open video" dialog; the chosen path is played via the
        // asset protocol in phase 1 and will feed the FFmpeg engine later.
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("Kinetika could not start");
}
