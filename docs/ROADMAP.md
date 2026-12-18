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

## Where we are (phases 1-7, done)

| Area | Kinovea | Kinetika today |
| --- | --- | --- |
| Playback | slow motion, frame step, loop, deinterlace | slow motion, frame step, A-B loop, frame-accurate FFmpeg stills, 720p proxy; per-pane yadif deinterlace in stills/proxy/export (7b, desktop) |
| Observation | zoom, pan, mirror, rotate, image adjust | done in phase 6a |
| Drawings | line, arrow, cross, angle, circle, rectangle, polygon, pencil, text, grid, stopwatch, counter, custom tools | all but custom tools (phase 9) and grid-as-drawing (calibration grid exists) |
| Keyframes | key images with comments, thumbnails, slideshow | key images with comments + thumbnails (6b); contact sheet + PDF report (7a); slideshow video + pause-on-keyframe captions (7b) |
| Calibration | line calibration, plane calibration, perspective grid | plane calibration (homography, sport presets), projected grid, top-down view |
| Tracking | manual and semi-automatic point tracking, trajectories | manual + template-matching tracking, trajectories, speed chart |
| Kinematics | linear and angular kinematics, graphs | linear velocity/acceleration, speed chart |
| Comparison | dual screen, synchronization, overlay | two videos, anchor sync, rate ratio, overlay/difference layouts |
| Export | annotated video, images, image sequences, spreadsheets, project file | frame/keyframe/sequence images, contact sheet, PDF report, XLSX, project JSON, CSV (7a); annotated MP4/WebM with baked speed and keyframe pauses (7b); compare composite deferred |
| Library | file explorer, recent files, workspaces | missing |
| Capture | camera capture, delayed replay | missing |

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

- Angular kinematics: joint angles over time, angular velocity,
  multi-series graphs (linear + angular, several tracks).
- Segment model: link tracked points into a stick figure, segment
  lengths and angles measured on the calibrated plane.
- Line (1D) calibration for single-distance setups; calibration
  quality feedback and re-projection visualization.

### Phase 9 — library and templates

- Recent files and projects, video library browser with thumbnails,
  workspace restore (open videos, layout, mode).
- Style templates and custom drawing tools (saved tool presets),
  annotation/track presets per sport.
- Import of Kinovea KVA projects where feasible (read-only,
  best-effort, documented limits).

### Phase 10 — capture

- Webcam/USB camera capture with preview, recording to file,
  delayed replay (configurable delay) for training feedback.
- Two-camera synchronized capture where the hardware allows;
  network/IP cameras only if they fit the CPU-first budget.
- Honest hardware matrix: what is tested, what is best-effort.

### After parity — automatic detection

- ONNX detection on CPU (players + ball, small model, frame stride,
  roughly 10 inferences per second of video), feeding the same track
  model as manual tracking, with confidence shown and manual
  correction always available.
- Sport-specific event tagging on top (e.g. ball touches for
  volleyball, towards OpenVolleyScout).
- Packaging polish: signed installers, bundled FFmpeg, auto-update.

## Out of scope, for now

- Cloud accounts, uploads, sharing platforms: local-first stays.
- Copying Kinovea's interface: parity of functions, not of layout.
- GPU-required features of any kind.
