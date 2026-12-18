<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Kinetika roadmap: Kinovea parity first, detection later

Direction set by the maintainer on 2026-12-18: before any automatic
player/ball detection, Kinetika must grow to cover **all the functions
of Kinovea**, with an interface that is innovative in its own right and
still gives an excellent user experience. Detection comes afterwards,
on top of a complete manual analysis tool.

Kinovea is functional inspiration only; no Kinovea code is copied
(AGPL-3.0-or-later for code, CC-BY-4.0 for docs).

## Principles (unchanged)

- **General-purpose**: any sport, any movement. Volleyball is the
  maintainer's first use case, never a limitation.
- **CPU-first**: hardware acceleration is an optional bonus, never a
  requirement. Everything must work with software decode and CPU
  compute.
- **Multiplatform, local-first**: Linux, Windows, macOS from one
  codebase; no accounts, no uploads, bounded caches.
- **Honest limits**: when a tool is an aid rather than autopilot
  (template matching today, detection tomorrow), the UI says so and
  keeps the human in control.

## Where we are (phases 1-9, done)

| Area | Kinovea | Kinetika today |
| --- | --- | --- |
| Playback | slow motion, frame step, loop, deinterlace | slow motion, frame step, A-B loop, frame-accurate FFmpeg stills, 720p proxy; per-pane yadif deinterlace in stills/proxy/export (7b, desktop) |
| Observation | zoom, pan, mirror, rotate, image adjust | done in phase 6a |
| Drawings | line, arrow, cross, angle, circle, rectangle, polygon, pencil, text, grid, stopwatch, counter, custom tools | all (custom tools in 9b) except grid-as-drawing (calibration grid exists) |
| Keyframes | key images with comments, thumbnails, slideshow | key images with comments + thumbnails (6b); contact sheet + PDF report (7a); slideshow video + pause-on-keyframe captions (7b) |
| Calibration | line calibration, plane calibration, perspective grid | none/line/plane modes, homography + sport presets, projected grid, regulation court/field internal markings with known anchor points, top-down view, per-point residuals and quality warnings (8b) |
| Tracking | manual and semi-automatic point tracking, trajectories | manual + template-matching tracking, trajectories, speed chart |
| Kinematics | linear and angular kinematics, graphs | linear + angular (8a), segment/stick-figure model with CoM estimate (8b), multi-series charts, angle-angle diagram |
| Comparison | dual screen, synchronization, overlay | two videos, anchor sync, rate ratio, overlay/difference layouts |
| Export | annotated video, images, image sequences, spreadsheets, project file | frame/keyframe/sequence images, contact sheet, PDF report, XLSX, project JSON, CSV (7a); annotated MP4/WebM with baked speed and keyframe pauses (7b); compare composite deferred |
| Library | file explorer, recent files, workspaces | library home with recents + thumbnails, favorite folders, workspace restore (9a); style presets, custom tools, KVA import (9b) |
| Capture | camera capture, delayed replay | webcam/USB capture, recording, 0-30 s delayed replay (phase 10); driver-based cameras out of scope |

## Interface direction

The current long sidebar does not scale to full parity. The shell
evolves to a video-first workspace:

- **Stage first**: the video is the protagonist, always fully visible
  in the window; panels never push it below the fold.
- **Tool rail** on the left: slim, icon-based, grouped by mode.
- **Modes, not panel walls**: Observe, Annotate, Measure, Compare,
  Export. Each mode shows only its tools.
- **Contextual inspector** on the right: properties of the current
  selection (annotation, track, calibration, pane), nothing else.
- **Timeline as the spine**: lanes for keyframes, tracks and events
  under the transport controls, so scrubbing time shows everything
  that was marked.
- **Keyboard-first and direct manipulation**: every frequent action
  has a shortcut; a command palette (searchable) covers the rest.
- **Progressive disclosure**: sensible defaults, advanced options one
  level down; the dark/orange identity stays, calmer and denser where
  it helps.

## Phases

Each phase ships closed and verified (tests, typecheck, build,
screenshots, CI on the three platforms), like phases 1-5.

### Phase 6 — new shell, observation, keyframes, missing tools

- **6a (done)**: UX shell — tool rail, modes (Observe, Annotate,
  Measure, Compare, Export), contextual inspector, timeline lanes
  (annotations, tracks), command palette (Ctrl/Cmd+K), focus mode.
- **6a (done)**: observation per pane — zoom 1x-8x at the cursor,
  pan (hand tool / Alt+drag / middle mouse), minimap, mirror, rotate
  in 90-degree steps, brightness/contrast, exact inverse pointer
  mapping for drawing/tracking/calibration.
- **6b (done, v0.6.0)**: keyframes — mark key images (`K`) with
  editable comment and bounded thumbnail, inspector strip, `[` / `]`
  navigation, timeline lane, project JSON + CSV. Keyframes live on
  the pane A timeline.
- **6b (done)**: drawing tools — arrow, cross, circle/ellipse,
  rectangle (measured dimensions), polygon, stopwatch (live elapsed,
  start/stop from playhead), counter (+/- shortcuts); per-annotation
  style (color, width, opacity, label) in the inspector, applied to
  the selection and as defaults.
- **Deinterlace** shipped in phase 7b as an FFmpeg-engine option
  (see below), not as a display-only toggle.

### Phase 7 — export

- **7a (done)**: frame PNG/JPEG export at native resolution with the
  overlay composited by the same drawing code as the stage;
  keyframe images ZIP, contact sheet PNG and printable PDF report
  (UI language); image sequence ZIP over the A-B loop or full video
  with progress/cancel and a 600-frame bound; XLSX spreadsheet
  alongside CSV. Hand-rolled ZIP/PDF/XLSX writers in `src/core/`,
  no new dependencies. View transform and brightness/contrast are
  deliberately not baked in.
- **7b (done, v0.7.0)**: annotated video export — A-B loop / full
  range / keyframe slideshow, speed 0.25x-2x baked in, optional
  1.5 s keyframe freezes with comment captions, max 1080p/720p,
  source fps capped at 60, 36,000-frame bound, progress/cancel.
  Desktop streams composited JPEG frames from the frontend into a
  Rust engine session piping to FFmpeg (CPU x264 MP4 in Downloads,
  temp file renamed on success); audio kept only for plain range
  exports (trimmed + atempo), dropped with pauses/slideshow. Web
  records real-time WebM via MediaRecorder, no audio, limits
  stated in the UI. Compare composite export deferred (active
  pane is exported). Deinterlace: per-pane yadif in stills, proxy
  and video export, field order from probe, cache keys include
  the flag, stored in the project JSON; playback unchanged, web
  toggle disabled honestly. Project file stays the single source
  of truth.

### Phase 8 — advanced measurement

- **8a (done)**: angular kinematics — tracked joint angles defined
  by three existing tracks (vertex + two arms by reference),
  plane or aspect-corrected image angles (labeled), reflex option,
  angular velocity/acceleration, overlay arc + degrees; multi-series
  charts (track speed/acceleration/x/y + angle/angular velocity,
  shared scale per unit, normalized when mixed, playhead synced
  both ways, hover readout, A-B zoom, chart CSV); angle-angle
  diagram; angles in project JSON, CSV and XLSX sheet.
- **8b (done)**: segment model — segments link two existing tracks
  (stick figure overlay with lengths, length/angle series in the
  chart picker, human side-view preset from joint names, labeled
  center-of-mass estimate from de Leva 1996 population mass
  fractions, normalized by included mass); none/line/plane
  calibration modes (line scale applies to measurements, track
  kinematics and segment lengths; switching keeps both datasets);
  calibration quality feedback (per-point residuals, mean/max/RMS,
  coverage, degenerate/near-collinear/tiny-coverage/high-residual
  warnings, calibration points in the top-down view, line
  px-per-metre + short-reference warning). Version 0.8.0.

### Phase 9 — library and templates

- **9a (done)**: library home on launch and from rail/topbar/palette
  — recent videos/projects with bounded thumbnails (24 entries per
  list, per-thumbnail and total storage caps, oldest thumbnails
  dropped first), search/sort, remove/clear; desktop reopen by path
  with moved-file reporting, web re-pick stated honestly. Favorite
  folders: bounded Rust scan (depth 2, 500 entries, hidden/symlinks
  skipped, user-chosen folders only) with lazy FFmpeg thumbnails;
  web folder browse is session-only. Workspace restore: session
  (paths A/B, mode, layout, playheads, loop, sync, views, rate)
  persisted separately from the project autosave, reopen/start-fresh
  choice in the library; web restores settings + pending playhead.
- **9b (done)**: style presets (tool + style + label pattern +
  visibility, one-click apply, local persistence, JSON export/import);
  custom drawing tools (named points/segments/angles, list editor
  with schematic preview, click-to-place, measurements in plane/line
  metres or pixels, movable as unit and per point, undo/redo,
  project JSON, CSV/XLSX; static placement, not tracked; three
  built-in examples as editable copies); Kinovea KVA import
  (read-only, best-effort: key images/comments, mapped drawings,
  chronometers/counters, tracks, calibration; import report lists
  skipped/approximated items honestly; merge or replace).
- **Playback/proxy (9b, from maintainer desktop tests)**: native
  desktop playback through a local range-streaming HTTP server in
  the Rust engine (loopback, ephemeral port, token URL, only
  user-opened paths, bounded connections; `asset:` fallback), after
  the `asset:` protocol failed on a ~10 GB H.264 file on WebKitGTK
  despite working system GStreamer codecs. Proxy creation is faster
  (x264 ultrafast/CRF 24, 30 fps cap, no upscale; ~2.8x measured on
  synthetic 720p60) with a quick first-10-minutes range proxy for
  long files, and the failure banner explains the situation with
  progress/elapsed/ETA/cancel; GStreamer packages are presented as
  one possible Linux cause, not the assumed one. Language detection
  consults `navigator.languages`. Version 0.9.0.

### Court/field markings (done, after phase 9, before packaging)

- Regulation internal markings per sport preset (volleyball center +
  3 m attack lines; basketball center/three-point/lane/free-throw/
  restricted arcs; futsal penalty areas/spots; tennis service lines;
  soccer boxes/spots/arcs), sampled polylines projected through the
  homography (circles become perspective ellipses), toggle + opacity,
  drawn on stage, top-down view and exports, live while dragging
  calibration corners for visual alignment against real lines.
- Edited plane dimensions keep regulation offsets anchored to centre
  or nearest edge; out-of-plane parts are clipped.
- Named anchor points with known plane coordinates addable as extra
  calibration points, included in fit and residuals.

### Packaging and releases (done, before phase 10)

- Installable builds in GitHub Releases: Windows (NSIS/MSI), macOS
  (app/DMG, Apple Silicon + Intel), Linux (deb, rpm, AppImage),
  following the maintainer's volleyreportxls pattern (tag-triggered
  workflow, pinned actions).
- Git tag aligned with the software version: the release workflow
  fails unless tag == package.json == tauri.conf.json == Cargo
  version (check-version script).
- Signed auto-update (Tauri updater, `latest.json` manifest in the
  release, same signing keypair as volleyreportxls); the app checks
  on startup and from the command palette. Linux note: the updater
  works from the AppImage; deb/rpm update through the package
  manager.
- Native playback out of the box: deb/rpm packages depend on the
  GStreamer codec packages and FFmpeg; the AppImage bundles the media
  framework (`bundleMediaFramework`), so H.264 plays without a proxy
  on a fresh install.
- Web build as a first-class target for anyone (not a demo): GitHub
  Pages deploy on push to main, relative base, installable PWA with
  offline shell and update prompt, IndexedDB persistence (library,
  autosave, presets; localStorage migration + fallback), File System
  Access reopen/save where the browser supports it, web limits stated
  in the UI. ffmpeg.wasm evaluated and not integrated (see
  docs/builds.md).
- Maintainer steps remain: commit the workflow files and icon/logo
  binaries, add the updater signing secrets, tag v0.9.0
  (docs/builds.md).

### Phase 10 — capture (done)

- Webcam/USB camera capture via standard getUserMedia (web and
  desktop webview): device/resolution choice, live preview,
  MediaRecorder recording with negotiated mime, open the clip
  straight in analysis for frame stepping.
- Delayed replay 0-30 s from a bounded ring buffer for training
  feedback.
- Maintainer decision (2026-12-18): no camera drivers or
  machine-vision SDKs (Basler, IDS, GenICam, IP cameras out of
  scope this pass).
- Parity completion pass: the 13 missing functions closed
  (composite export, dual capture, lens distortion, camera-motion
  compensation, metronome, GIF, named workspaces, shortcut
  customization, TRC/OpenPose import, audio waveform, capture
  triggers, circle tracker, bitmap/SVG overlays). Matrix now
  59 done / 7 partial / 0 missing / 2 out of scope:
  docs/PARITY.md.

### After parity — automatic detection (done, post-v0.9.0)

- ONNX detection on CPU (players + ball, YOLO11n one-click download,
  sampled frames), feeding the same track model as manual tracking,
  with confidence shown and manual correction always available.
  WebGPU in Auto mode with CPU fallback; NPU via a native runtime is
  future work. See docs/DETECTION.md.
- Heuristic event markers (ball direction change, jump apex) as
  editable keyframes; sport-specific event tagging (e.g. ball
  touches for volleyball, towards OpenVolleyScout) builds on top.
- Packaging polish: signed installers, bundled FFmpeg, auto-update.

## Out of scope, for now

- Cloud accounts, uploads, sharing platforms: local-first stays.
- Copying Kinovea's interface: parity of functions, not of layout.
- GPU-required features of any kind.
