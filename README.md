<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Kinetika

Multiplatform (Linux, Windows, macOS), local-first sports motion analysis
for **any sport** — volleyball, basketball, soccer, tennis, athletics,
rehab, technique work: if it moves on video, Kinetika measures it. No
account, no uploads. Inspired by Kinovea, which runs only on Windows
(WinForms / .NET Framework 4.8, roughly 189,000 lines of C#): this code is
new, written from scratch with Tauri 2 + React 19 + TypeScript + Vite.
Direction (2026-12-18): cover all of Kinovea's functions first, with an
innovative interface and excellent UX; automatic player/ball detection
and event extraction come afterwards, on top of the complete manual
analysis tool (volleyball is the maintainer's first use case, not a
limitation). See [docs/ROADMAP.md](docs/ROADMAP.md).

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
- Synthetic test video in `fixtures/test-pallavolo.mp4` (volleyball example) (1280x720, 30 fps,
  5 s, moving ball on a stylized court).

### Phase 2 — FFmpeg/Rust engine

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

### Phase 3 — annotations, plane calibration, i18n

- **Annotations** on a Canvas 2D overlay (letterboxed to the video rect,
  devicePixelRatio-aware, works paused, stepping and playing): marker,
  measured line, angle, freehand, text label; color choice, visibility
  window per annotation (keyframe time + duration, or persistent),
  select/move (whole annotation or single points), eraser, undo/redo
  (Ctrl+Z / Ctrl+Shift+Z), annotation list with jump-to-time.
- **Generic plane calibration**: pick a surface preset (volleyball
  18x9, basketball 28x15, futsal 40x20, tennis doubles 23.77x10.97,
  soccer 105x68) or enter custom length/depth in meters. Click the 4
  corners in guided order, optionally add edge points; a DLT homography
  (least squares beyond 4 points) maps image <-> plane meters, with
  reprojection error shown. Draggable handles fine-tune positions.
- **Measurements in meters** when calibrated (line/freehand length,
  angle in degrees on the plane), pixels otherwise. Projected plane
  grid overlay (1 m on small surfaces, coarser on big fields), live
  cursor readout in plane meters, top-down mini plane view with
  projected markers.
- **Project file** (JSON: video name/path, annotations, calibration,
  plane) save/load, autosave to localStorage, CSV export of markers and
  measurements (time, type, image x/y, plane x/y in meters). Save/load
  uses browser download + file picker on both web and desktop for now
  (no extra Tauri fs plugin yet).
- **Multilingual UI**: English and Italian dictionaries covering every
  UI string, language switcher in the top bar, default from the system
  language (Italian systems get Italian, everything else English),
  choice persisted. English is the source/fallback; adding a language
  means adding one typed dictionary file.

### Phase 4 — point tracking and trajectories

- **Manual tracking**: create a track, click the point on the frame, the
  sample is recorded and the video auto-advances (1/2/5 frames). Arrow
  keys nudge the last point (Shift = fine), Backspace deletes it.
  Multiple tracks with name, color, visibility; jump to last sample.
- **Semi-automatic tracking**: seed from the last manual sample, then
  frame-by-frame normalized-cross-correlation template matching in pure
  TypeScript on a downscaled grayscale frame (max 640 px wide, CPU only),
  searching around a velocity-predicted position. Template size and
  similarity threshold are configurable; when similarity drops below the
  threshold the target is flagged lost and tracking stops for manual
  correction. Cancellable, with progress; frames come from the FFmpeg
  stills on desktop and from the video element on the web.
- **Trajectories**: polyline with sample dots (past solid, future faint),
  optional trail length, optional speed-colored segments, interpolated
  position marker at the playhead, track paths in the top-down plane
  view, and a speed-over-time chart synced with playback.
- **Kinematics**: Savitzky-Golay smoothing (window 3-9 or off), velocity
  and acceleration by central differences — in plane meters when
  calibrated, normalized image units otherwise. Path length and max
  speed per track.
- **Data**: tracks are stored in the project JSON (older files still
  load) and autosaved; CSV export per sample (time, frame, source,
  confidence, image x/y, plane x/y in meters, velocity, speed,
  acceleration).

Honest limits: template matching is fragile — occlusion, scale change,
rotation, motion blur or a similar-looking background will make it drift
or lose the target. It is an aid, not autopilot: watch the confidence,
correct manually, re-seed. Manual tracking remains the reference.

### Phase 5 — two-video comparison and synchronization (this)

- **Second video slot**: open video B (button or drop onto its pane),
  with its own metadata, fps, proxy and frame-accurate stills through
  the same FFmpeg engine. Layouts: side by side, stacked, or overlay
  with opacity slider and optional difference blend. Swap A/B, or
  close B and return to single mode with A's state untouched.
- **Synchronization**: pause both videos on the same event and press
  "Sync here" to anchor them; fine offset adjust by single B frames;
  a rate ratio (B-seconds per A-second) covers slow-motion captures
  (e.g. a 240 fps clip stored 8x slower). The pure sync model maps
  times and frames between the two timelines without drift: stepping
  always recomputes B from A's absolute frame.
- **Linked transport**: master play/pause/step/slow-motion drives both
  videos (B plays at rate x ratio, with drift correction beyond ~1.5
  B frames); A-B loop in common time; the timeline shows the anchor
  marker and B's playhead. Unlink to scrub B independently, re-link
  to snap back.
- **Per-pane analysis**: annotations, tracks and plane calibration are
  separate sets for A and B; tools act on the active pane (click a
  pane to activate it). In overlay layout both annotation sets stay
  visible, optionally tinted by pane.
- **Data**: project JSON extended with the second video reference,
  sync anchors/rate, layout and per-pane data; phase 4 projects still
  load. Autosave covers the comparison too.

Honest limits: synchronization precision is bounded by each video's
frame rate and by player seek accuracy — the anchor is only as exact
as the frames you picked. Overlay alignment is manual (opacity and
blend help the eye); there is no automatic registration between the
two views yet.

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
  CPU-first policy, frame-rate parsing, proxy decision, cache keys,
  homography/DLT, generic plane model with sport presets, annotation
  model/measurements, track model/kinematics, template matcher,
  project JSON + CSV): no React, DOM or Tauri.
  Tested with Vitest (`*.test.ts` next to the code).
- `src/i18n/` — typed translation dictionaries (`en.ts` source, `it.ts`),
  language detection/persistence, translator with interpolation.
- `src/ui/` — Canvas 2D overlays (annotations, calibration, mini plane).
- `src/player/` — `VideoPlayer` interface and the HTML5 adapter used for
  playback.
- `src/platform/` — file opening (web File/blob vs Tauri native dialog) and
  the typed FFmpeg engine client (`ffmpegEngine.ts`), which resolves to
  `null` on the web so the HTML5 path always works.
- `src/App.tsx` — UI composition, dark video-tool theme. All UI strings
  go through `src/i18n/` (English + Italian); code, comments and docs
  are English — see `AGENTS.md`.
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
3. **Phase 3 (done)**: annotations (drawings, keyframes, measurements),
   generic plane calibration with homography and sport presets, Canvas 2D
   overlay, project JSON/CSV, English + Italian UI.
4. **Phase 4 (done)**: manual + semi-automatic template-matching point
   tracking, trajectories, kinematics, speed chart, track CSV export.
5. **Phase 5 (done)**: two-video comparison and synchronization
   (anchor sync, rate ratio, layouts, per-pane analysis).
6. **Phase 6**: new UX shell (tool rail, modes, contextual inspector,
   timeline lanes, command palette), observation tools (zoom/pan,
   mirror, rotate), keyframes with comments, missing drawing tools
   (arrow, circle, rectangle, stopwatch, counter, ...).
7. **Phase 7**: export — annotated video, frame/sequence images,
   keyframe slideshow and PDF report, spreadsheet export.
8. **Phase 8**: advanced measurement — angular kinematics, segment
   (stick figure) model, multi-series graphs, line calibration.
9. **Phase 9**: library (recent files, video browser, workspace
   restore), style templates and custom tools, KVA import.
10. **Phase 10**: camera capture and delayed replay.
11. **After parity**: ONNX detection on CPU (players + ball, small
    model, stride) feeding the same track model, sport-specific event
    tagging (e.g. ball touches for volleyball, towards
    OpenVolleyScout), packaging polish (signed installers, bundled
    FFmpeg, auto-update).

Full rationale, parity matrix and interface direction:
[docs/ROADMAP.md](docs/ROADMAP.md).

## License

New code: AGPL-3.0-or-later. Documentation: CC-BY-4.0.
Kinovea (GPL-2.0) is only the functional inspiration: **no code copied**
from Kinovea.
