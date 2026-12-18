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

## Where we are (phases 1-5, done)

| Area | Kinovea | Kinetika today |
| --- | --- | --- |
| Playback | slow motion, frame step, loop, deinterlace | slow motion, frame step, A-B loop, frame-accurate FFmpeg stills, 720p proxy |
| Observation | zoom, pan, mirror, rotate, image adjust | missing |
| Drawings | line, arrow, cross, angle, circle, rectangle, polygon, pencil, text, grid, stopwatch, counter, custom tools | marker, measured line, angle, freehand, text |
| Keyframes | key images with comments, thumbnails, slideshow | annotation visibility windows only |
| Calibration | line calibration, plane calibration, perspective grid | plane calibration (homography, sport presets), projected grid, top-down view |
| Tracking | manual and semi-automatic point tracking, trajectories | manual + template-matching tracking, trajectories, speed chart |
| Kinematics | linear and angular kinematics, graphs | linear velocity/acceleration, speed chart |
| Comparison | dual screen, synchronization, overlay | two videos, anchor sync, rate ratio, overlay/difference layouts |
| Export | annotated video, images, image sequences, spreadsheets, project file | project JSON, CSV |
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

- UX shell: tool rail, modes, contextual inspector, timeline lanes,
  command palette, focus mode.
- Observation: zoom/pan with minimap, mirror, rotate, brightness /
  contrast, deinterlace option through the FFmpeg engine.
- Keyframes: mark key images with comment and thumbnail, jump
  between them, timeline lane.
- Drawing tools: arrow, cross, circle/ellipse, rectangle, polygon,
  stopwatch, counter; per-annotation style (color, width, opacity,
  label) edited in the inspector.

### Phase 7 — export

- Annotated video export (MP4, chosen range, slow motion baked in or
  real-time, annotations/trajectories rendered), through FFmpeg.
- Frame PNG export, image sequence export, keyframe slideshow
  (images and a printable PDF report).
- Spreadsheet export (XLSX) alongside CSV; project file kept as the
  single source of truth.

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
