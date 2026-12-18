<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Kinetika — project conventions

- **Language**: code, comments, identifiers, test descriptions, commit
  messages and documentation are written in **English** (open source
  audience). The UI is multilingual via `src/i18n/` (English source +
  Italian; no hardcoded UI strings — every string is a dictionary key).
  Conversation with the maintainer is Italian, the repository is English.
- **Scope**: Kinetika is a general sports motion-analysis app for any
  sport (like Kinovea), never volleyball-only. Calibration is a generic
  ground plane with editable size and sport presets; core naming stays
  sport-agnostic (plane/field, not court).
- **Direction** (maintainer, 2026-12-18): Kinovea parity first — cover
  all of Kinovea's functions before automatic player/ball detection —
  with an innovative interface and excellent UX (video-first stage,
  tool rail, modes, contextual inspector, timeline lanes; see
  `docs/ROADMAP.md`). Parity of functions, not of Kinovea's layout.
- **Errors from the Rust core** are stable English codes (e.g.
  `ffmpeg_not_found`), mapped to i18n keys in
  `src/platform/ffmpegEngine.ts`.
- **CPU-first**: hardware acceleration/GPU is never a requirement. Every
  feature must work with software decode and CPU compute; "Auto" mode may
  try hardware first but must fall back to software on any failure.
- **Multiplatform**: Linux, Windows and macOS from one codebase
  (Tauri 2 + React + TypeScript). No platform-specific behavior without a
  fallback.
- **Architecture**: `src/core/` stays pure (no React/DOM/Tauri) and tested;
  platform access lives in `src/platform/`; playback behind the
  `VideoPlayer` interface in `src/player/`.
- **Local-first**: no accounts, no uploads; analysis happens on the user's
  machine. Caches are bounded and safe to delete.
- **Licenses**: code AGPL-3.0-or-later, docs CC-BY-4.0, SPDX headers on
  source files. Kinovea is functional inspiration only; never copy its code.
