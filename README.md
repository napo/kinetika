<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Kinetika

Multiplatform (Linux, Windows, macOS), local-first sports video analysis:
no account, no uploads. Inspired by Kinovea, which runs only on Windows
(WinForms / .NET Framework 4.8, roughly 189,000 lines of C#): this code is
new, written from scratch with Tauri 2 + React 19 + TypeScript + Vite, the
same stack as MatchUp. End goal: extract players and ball touches from a
volleyball match video, with court calibration.

The name comes from the Greek κινητική, the science of movement.

## CPU-first principle

Hardware acceleration / GPU is **not always available** and must never be a
requirement: it is an optional bonus.

- Software decode always works; hardware acceleration (VAAPI on Linux,
  VideoToolbox on macOS, DXVA on Windows) only when present.
- **Performance: Auto / CPU only** setting in the top bar. "Auto" tries
  hardware decode first and falls back to software on any failure; "CPU
  only" forces the software path.
- Heavy files (above 1080p, over 2 GiB, codecs the webview rejects, very
  long HD clips): **proxy** workflow — a light 720p copy for analysis, the
  original kept for export.
- Overlay rendering with Canvas 2D / SVG: no WebGL dependency.
- Future detection (ONNX) designed for CPU: small model, downscaled input,
  frame stride to stay near 10 inferences per second of video; a GPU, when
  present, only speeds things up.

### CPU performance budget (design targets)

| Activity | Target on a common 4-core CPU |
| --- | --- |
| 1080p H.264 software playback | smooth, slow motion included |
| Frame step on 720p/1080p proxy | instant (frame cache) |
| Proxy creation from 4K | background, with progress; analysis on the proxy once ready |
| Player/ball detection | ~10 inferences/s of video (automatic stride), small model |
| Memory | bounded frame/proxy caches, never load the whole file |

## What works

### Phase 1 — player

- Open video: drag-and-drop, "Apri video" button (native dialog on Tauri
  desktop, file picker on the web).
- Play/pause (space), frame-by-frame stepping (arrows, Shift = 10 frames),
  slow motion 0.1x / 0.25x / 0.5x / 1x / 2x.
- Timeline with scrubbing, `HH:MM:SS.mmm` timecode, current/total frame.
- A-B loop: points via buttons or I/O keys, region highlighted on timeline.
- Synthetic test video in `fixtures/test-pallavolo.mp4` (1280x720, 30 fps,
  5 s, moving ball on a stylized court).

### Phase 2 — FFmpeg/Rust engine (this)

Desktop builds use the system `ffmpeg`/`ffprobe` through Rust Tauri
commands (`src-tauri/src/engine.rs`); the web build keeps working through
the HTML5 player alone.

- **Real metadata** (`probe_video`): duration, resolution, codec, fps parsed
  from the `avg_frame_rate` rational (e.g. `30000/1001` → 29.97, still
  user-overridable), total frames, file size, rotation, audio presence.
- **Frame-accurate stills** (`extract_frame`): when paused or stepping, the
  displayed frame comes from FFmpeg (input seeking: fast keyframe seek plus
  decode-and-discard to the exact timestamp), so stepping does not depend
  on webview seek precision. JPEG frames are cached on disk (bounded:
  200 files / 64 MiB, oldest evicted).
- **Proxy creation** (`make_proxy`): 720p H.264, CPU x264 `veryfast`/CRF 23,
  one keyframe per second for snappy scrubbing, faststart. Progress is
  streamed to the UI (`proxy-progress` events). Proxies are cached by file
  fingerprint (path + size + mtime), so repeat requests reuse them
  (bounded: 4 files / 4 GiB, oldest evicted). Playback switches to the
  proxy; the original path is kept for analysis/export.
- **Auto-suggestion**: a proxy is offered when the probe shows resolution
  above 1080p, size over 2 GiB, a webview-unfriendly codec (HEVC, ProRes,
  ...), or a very long HD clip.
- **Safety**: paths validated (existing file, known video extension),
  processes spawned with argument arrays (never a shell), timeouts on every
  invocation, stable English error codes mapped to Italian UI messages.

Honest limits: playback still uses the webview HTML5 player (codec support
varies by platform: WebKitGTK on Linux, WebView2 on Windows, WKWebView on
macOS; H.264 MP4 is the safe choice — the proxy exists exactly for the
rest). FFmpeg is not bundled yet and must be installed (below). The Rust
side is compiled by the desktop build; the web build does not need it.

## FFmpeg requirement (desktop)

Kinetika looks for `ffmpeg`/`ffprobe` on `PATH` plus common install
locations. If missing, the player still works and the UI explains how to
install:

- **Linux** (Debian/Ubuntu): `sudo apt install ffmpeg`
  (Fedora: `sudo dnf install ffmpeg`, Arch: `sudo pacman -S ffmpeg`)
- **macOS**: `brew install ffmpeg`
- **Windows**: `winget install Gyan.FFmpeg` (or unpack a build from
  ffmpeg.org and add its `bin` folder to `PATH`)

Cache locations (Tauri app cache dir): `frames/` and `proxies/` under
`~/.cache/org.napo.kinetika/` (Linux), `~/Library/Caches/org.napo.kinetika/`
(macOS), `%LOCALAPPDATA%\org.napo.kinetika\` (Windows). Deleting them is
always safe.

## Architecture

- `src/core/` — pure TypeScript logic (timecode, frame math, A-B loop,
  CPU-first policy, frame-rate parsing, proxy decision, cache keys): no
  React, DOM or Tauri. Tested with Vitest (`*.test.ts` next to the code).
- `src/player/` — `VideoPlayer` interface and the HTML5 adapter used for
  playback.
- `src/platform/` — file opening (web File/blob vs Tauri native dialog) and
  the typed FFmpeg engine client (`ffmpegEngine.ts`), which resolves to
  `null` on the web so the HTML5 path always works.
- `src/App.tsx` — Italian UI, dark video-tool theme. (UI strings are
  Italian for now; code, comments and docs are English — see `AGENTS.md`.)
- `src-tauri/` — Tauri 2 desktop shell (versions aligned with
  volleymatchup) plus the FFmpeg engine commands.

## Running it

Prerequisites: Node.js 20+ and npm. For desktop also Rust (rustup), the
Tauri system libraries, and FFmpeg (above):

- **Linux** (Debian/Ubuntu): `libwebkit2gtk-4.1-dev build-essential curl
  wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`
- **Windows**: Microsoft C++ Build Tools + WebView2 (already on Windows 11)
- **macOS**: Xcode Command Line Tools (`xcode-select --install`)

```bash
npm install
npm run dev          # web, http://localhost:5173
npm test             # core unit tests
npm run typecheck    # type checking
npm run build        # production build in dist/
npm run desktop:dev  # Tauri desktop app (requires Rust + FFmpeg)
npm run desktop:build
```

Note: icons in `src-tauri/icons/` are provisional PNGs; for Windows/macOS
packages generate `.ico`/`.icns` with `npm run tauri icon` from a final
1024x1024 PNG.

## Roadmap

1. **Phase 1 (done)**: multiplatform scaffold, player, frame stepping,
   slow motion, timeline, A-B loop, CPU-first policy.
2. **Phase 2 (done)**: FFmpeg/Rust engine — real metadata, frame-accurate
   stills with bounded cache, 720p proxy with progress, CPU-first with
   optional hardware decode.
3. **Phase 3**: annotations (drawings, keyframes, measurements) and court
   calibration with homography (real 18x9 m coordinates), Canvas 2D overlay.
4. **Phase 4**: ONNX detection on CPU (players + ball, small model, stride)
   and tracking, trajectories on a 2D court plan.
5. **Phase 5**: ball-touch events, CSV/JSON export (towards OpenVolleyScout),
   Linux/Windows/macOS packaging (including bundled FFmpeg).

## License

New code: AGPL-3.0-or-later. Documentation: CC-BY-4.0.
Kinovea (GPL-2.0) is only the functional inspiration: **no code copied**
from Kinovea.
