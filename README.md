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

### Phase 5 — two-video comparison and synchronization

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

### Phase 6 — new UX shell, observation, keyframes, drawing tools

Kinovea parity phase (see docs/ROADMAP.md): the long sidebar is gone,
replaced by a video-first shell, and the annotation toolset is complete.

- **Work modes**: Observe, Annotate, Measure, Compare, Export on a slim
  left tool rail (icon + label, tooltips). The right inspector shows
  only the panels of the current mode: observation + view tools;
  annotation tools + annotation list; calibration, mini plane, tracks
  and kinematics; comparison/sync; project save/load and CSV export
  (export delivers images, report, spreadsheet and annotated
  video since phase 7). Picking a tool
  jumps to its home mode; switching modes keeps the tool when possible.
- **Command palette** (Ctrl/Cmd+K): every action searchable (open,
  transport, loop, modes, tools, undo/redo, view, tracks, sync,
  project, CSV, language, performance), arrow keys + Enter, Esc closes.
- **Focus mode** (F, or the topbar/rail buttons): hides rail and
  inspector so the stage takes the window; Esc exits.
- **Timeline lanes**: under the transport timeline, clickable lanes for
  annotations (markers) and tracks (spans) of the active pane, plus the
  existing A-B loop region and compare markers.
- **Observation, per pane**: zoom 1x-8x (mouse wheel at the cursor in
  any mode, buttons, slider), pan (hand tool, Alt+drag or middle
  mouse), minimap of the visible rectangle, horizontal mirror, rotate
  in 90-degree steps (pane aspect follows), brightness/contrast
  sliders, reset view/adjustments. The whole stage content (video,
  frame still, annotation overlay) transforms as one element and
  pointer positions map back through the inverse transform
  (`src/core/viewTransform.ts`, unit-tested), so drawing, tracking and
  calibration clicks stay exact at any view. Views are independent for
  panes A/B, reset when a new video loads, and are not stored in the
  project file (older projects load unchanged).

- **Keyframes (key images)**: mark a moment with the button or `K`;
  each keyframe carries an editable multi-line comment and a small
  thumbnail (max 320 px JPEG, captured from the desktop FFmpeg still
  when on screen, else from the video element; per-thumbnail and total
  size bounded so project files stay sane). Inspector strip with
  thumbnails, click to jump, `[` / `]` for previous/next, timeline
  lane markers, stored in the project JSON and autosave, exported in
  the annotations CSV. Keyframes belong to the **pane A timeline**: in
  compare mode they follow video A (B keeps its own annotations and
  tracks), and swapping A/B does not move them.
- **Drawing tools completed**: arrow, cross, circle/ellipse and
  rectangle (drag bounding box; width x depth / diameters shown in
  plane meters when calibrated, pixels otherwise), polygon (click
  vertices, double-click / Enter / button / click first vertex to
  close; perimeter measured), stopwatch and counter. All integrate
  with selection, move, eraser, undo/redo, visibility window and
  color. Measurement labels are drawn on the overlay.
- **Stopwatch**: placed on the video, starts at the placement time,
  shows elapsed time live during playback and freezes at the stop
  time; inspector buttons set start/stop from the playhead, resume or
  restart. **Counter**: placed value chip, inspector +/-/reset/value
  and `+` / `-` shortcuts on the selected counter.
- **Per-annotation style**: color, line width and opacity in the
  inspector apply to the selected annotation and become the defaults
  for new ones; label text editable the same way.

Honest limits: brightness/contrast are display filters on the
image only; they do not change measurements or exports. Rotation is
in 90-degree steps, not free-angle. Stopwatch/counter chips are
screen-space labels anchored at a point; they do not scale with zoom.

Honest limits: playback still uses the webview HTML5 player (codec support
varies by platform: WebKitGTK on Linux, WebView2 on Windows, WKWebView on
macOS; H.264 MP4 is the safe choice — the proxy exists exactly for the
rest). FFmpeg is not bundled yet and must be installed (below). The Rust
side is compiled by the desktop build; the web build does not need it.

### Phase 7a — image, document and spreadsheet export

Export mode now delivers what analysis produces, all rendered with
the same overlay drawing code as the stage (`src/ui/overlayDraw.ts`),
so exported frames match what you see at that instant:

- **Current frame** as PNG or JPEG at native resolution (active
  pane), annotations/tracks/grid composited, visibility windows
  honored. On desktop the frame comes from the FFmpeg engine still
  of the original file; on the web from the video element.
- **Keyframe images** as a ZIP of PNG/JPEG (one per keyframe, named
  with timecodes), a **contact sheet** PNG (grid with timecode and
  comment captions), and a printable **PDF report** (A4: title,
  video, date, keyframe images with comments, annotations/
  measurements summary, track kinematics summary) in the UI language.
- **Image sequence** ZIP over the A-B loop (or the whole video) at a
  chosen rate (every frame / 10 / 5 / 2 / 1 fps), with progress and
  cancel; bounded at 600 frames — the rate is lowered and the UI
  says so when the request would exceed the bound.
- **Spreadsheet XLSX** with Annotations / Keyframes / Tracks sheets
  mirroring the CSV columns, numbers as numbers. CSV export stays.
- Filenames derive from the video name plus kind and timestamp;
  every export is also a command-palette action.

No new runtime dependencies: the ZIP (store-only), PDF (Helvetica,
WinAnsi, embedded JPEG) and XLSX (minimal OOXML) writers are
hand-rolled in `src/core/` and unit-tested; sample exports were
verified by reopening them (unzip + sheet XML, LibreOffice
conversion, PDF rendering).

Honest limits: the observation view (zoom/pan/mirror/rotate) and
brightness/contrast are **not** baked into exports — the full native
frame is exported, as the Export panel states. Selection handles,
draft, cursor and calibration handles are omitted; the projected
grid follows the show-grid setting. Frame/sequence/XLSX act on the
active pane; keyframes, contact sheet and report use video A.
Web exports capture through the HTML5 player, so seek precision is
the webview's (desktop stills are frame-accurate); with a proxy
active on the web the exported resolution is the proxy's. ZIP
entries are stored uncompressed (PNG/JPEG already are).

### Phase 7b — annotated video export and deinterlace (this, v0.7.0)

- **Annotated video**: range = A-B loop, whole video, or a keyframe
  slideshow (2.5 s per key image, comment caption burned in);
  speed 0.25x / 0.5x / 1x / 2x baked in; optional 1.5 s freeze on
  each keyframe inside the range with its comment as a caption
  band; max height 1080p or 720p, never upscaled, source fps
  capped at 60. Annotations (visibility windows), tracks,
  calibration grid and live stopwatch/counter values are rendered
  per frame with the same drawing code as the stage. The plan
  (frames, duration, size) is shown before exporting and bounded
  at 36,000 output frames; progress and cancel throughout, hold
  frames reuse the encoded image.
- **Desktop pipeline**: the frontend composites each frame and
  streams JPEGs to a Rust engine session that pipes them into
  FFmpeg (`image2pipe` -> CPU x264 veryfast, CRF 21, yuv420p,
  faststart), saving the MP4 in the Downloads folder via a temp
  file renamed on success. Memory stays bounded (frames are
  written through, never buffered whole). **Audio** is kept only
  for plain range exports: trimmed from the original and
  tempo-adjusted (`atempo` chain); with keyframe pauses or a
  slideshow it is dropped, because it could not stay in sync.
- **Web pipeline**: MediaRecorder over a canvas stream produces
  WebM (VP9/VP8), recorded in real time — a 0.25x export takes
  four times the clip duration — with no audio; if rendering
  falls behind, held frames stretch the timing. Browsers without
  MediaRecorder get an honest explanation instead of a fake
  button. The Export panel states which pipeline applies.
- **Deinterlace** (desktop): per-pane toggle in Observe mode,
  field order from ffprobe shown next to it. It applies
  `yadif=mode=send_frame:parity=auto:deint=all` in the engine to
  frame stills, newly created proxies (the proxy button reappears
  when the setting differs from the existing proxy) and annotated
  video export; still/proxy cache keys include the flag. The
  setting is stored per pane in the project JSON (older files
  load with it off). Playback itself is not deinterlaced — the
  webview player is unchanged — and on the web the toggle is
  disabled with an explanation.

Honest limits: compare-mode composite export (both panes in one
video) is deferred; the active pane is exported, and keyframe
pauses/slideshow use pane A keyframes. Desktop frame capture goes
through the frame-accurate still path per output frame, so long
exports take a while (progress + cancel; the 36,000-frame bound
keeps them sane). View transform and brightness/contrast are not
baked in, as in phase 7a.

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
6. **Phase 6 (done, v0.6.0)**: new UX shell (tool rail, modes,
   contextual inspector, timeline lanes, command palette, focus mode),
   observation tools (zoom/pan with minimap, mirror, rotate,
   brightness/contrast) with exact pointer mapping, keyframes with
   comments and thumbnails, complete drawing tools (arrow, cross,
   ellipse, rectangle, polygon, stopwatch, counter) and
   per-annotation style.
7. **Phase 7 (done, v0.7.0)**: export — frame PNG/JPEG, keyframe
   ZIP + contact sheet, PDF report, image sequence ZIP, XLSX (7a);
   annotated video MP4 via the FFmpeg engine (range/slideshow,
   baked slow motion, keyframe pauses with captions, tempo audio)
   or WebM on the web, and per-pane yadif deinterlace in stills,
   proxy and video export (7b).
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
