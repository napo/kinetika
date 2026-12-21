<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Automatic detection (YOLO / ONNX + moving ball)

Kinetika can find people and the ball automatically and turn the
detections into ordinary, editable tracks. This is the first feature
beyond Kinovea parity; it is generic (any sport, COCO classes), local
(no uploads), and CPU-first.

Two methods, selectable in the panel (default: both):

- **YOLO model** — people and sports ball from a curated ONNX model.
- **Moving ball** — a dedicated classic-CV detector (below) for the
  common case where the nano COCO model cannot see the ball at all.
  Verified on the maintainer's real 854x480 volleyball video
  (2026-12-18): YOLO11n at 960px input + 2x2 tiling, threshold 0.15
  gave people 63 detections (max confidence 0.88) and ball **0**
  (max confidence 0.00) over 5 sampled frames. A small, fast,
  blurred ball is below what the nano model can represent; tiling
  and thresholds do not fix that, so Kinetika does not pretend
  they do — it offers a detector built for the physics instead.

## How it works

1. **Model, one click.** Measure → step 2 · Track → *Automatic
   detection (YOLO)*. "Download recommended model" fetches the
   curated model (below) with progress, verifies its SHA-256, and
   caches it in IndexedDB on this device (write verified by
   read-back, persistent-storage requested). No searching, no manual
   file hunting. Loading your own `.onnx` file stays available as an
   advanced option.
2. **Sampling.** Frames are sampled at a configurable rate (default
   8/s, A-B loop or whole video), letterboxed to the input size
   (416 faster / 640 default / 960 small ball), and run through the
   model. Progress, cancel, and ms/frame are shown.
3. **Decoding.** YOLO v8/v11 anchor-free heads and v5-style
   objectness heads are decoded in pure TypeScript
   (`src/core/detection.ts`), with class-aware NMS, a confidence
   threshold, and class checkboxes (people, sports ball by default).
4. **Tracking by detection.** Detections are associated across
   sampled frames (class-aware, IoU + velocity-predicted distance,
   short-gap tolerance). Measured samples keep the model confidence
   (`source: auto`); gaps between samples are filled at video frame
   rate and flagged `interpolated` at reduced confidence, exactly
   like template-tracking gaps. Tracks are normal Kinetika tracks:
   click to correct, delete, re-run a range.
5. **Heuristic events.** Ball direction changes and person jump
   apexes are marked as keyframes, labeled as heuristics to verify,
   editable and deletable like any keyframe. They are candidates,
   not ground truth.

## Curated model and licensing

| Model | Source | Size | License |
| --- | --- | --- | --- |
| `yolo11n.onnx` (recommended) | Official Ultralytics assets release `v8.3.0` on GitHub | 10.9 MB | AGPL-3.0 (Ultralytics YOLO) |

Verified 2026-12-18: the URL resolves (HTTP 200, 10,930,182 bytes,
SHA-256 `634279b4…c053b`, checked on every download). Larger variants
(yolo11s, yolov8n/s) are **not** published as ONNX assets in that
release (404), so Kinetika does not offer downloads that would fail;
export your own with Ultralytics and load it as a local file. Weights
are never bundled silently and never downloaded without an explicit
click; the license is shown before download.

Download mechanics differ by platform because GitHub release assets
are served **without CORS headers** (verified 2026-12-18: neither
the redirect nor the final asset carries
`Access-Control-Allow-Origin`), so a browser fetch is blocked:

- **Desktop** downloads natively from Rust (`download_model`
  command, progress events, SHA-256 verified, cached in the app
  data directory) — no CORS involved.
- **Web** cannot fetch the asset directly. The panel says so and
  guides a two-step flow: open the official download in a new tab,
  then load the downloaded `.onnx` file (checksum-verified and
  cached in IndexedDB). Third-party HuggingFace mirrors were
  checked and rejected: different size/checksum and no declared
  license, so they are not offered.
- Vite excludes `onnxruntime-web` from dep optimization; otherwise
  Firefox dev fails to load the dynamically imported runtime module
  after `npm install` until the dev server is restarted. Ultralytics YOLO
weights are AGPL-3.0, the same license family as Kinetika.

## Providers: CPU, GPU, NPU — honest matrix

| Provider | Where | Status |
| --- | --- | --- |
| CPU (ONNX Runtime Web, WASM) | Web + desktop webview, every platform | **Default, always works.** Single-threaded WASM (no COOP/COEP needed, so GitHub Pages works). |
| GPU (WebGPU) | Browsers/webviews exposing WebGPU, performance mode *Auto* | Tried first in Auto, **falls back to CPU on any failure**; the provider in use is shown in the panel. |
| NPU (CoreML / DirectML / OpenVINO / QNN) | Native runtime only | **Not in this version.** The webview path cannot reach NPUs (WebNN is experimental). A native ONNX Runtime in the Tauri shell is the future route; the core pipeline is provider-agnostic, so only the session layer changes. |

The ONNX runtime (~29 MB WASM) is a lazy asset: it downloads only
when detection is first used, never at app startup.

## Limits

- A nano model at 640 px can miss a small, blurred, or occluded
  ball; raise the input size to 960, lower the threshold, or correct
  points manually — confidence is always visible.
- Sampling at 8/s means fast events between samples are
  interpolated, not measured; raise the sample rate for short clips.
- Association is greedy nearest-neighbour, not a full multi-object
  tracker: identity swaps can happen in crowded scenes. Tracks stay
  editable for exactly this reason.
- Desktop uses the webview runtime for now; frame capture on desktop
  goes through the FFmpeg still path, which can be the bottleneck on
  long ranges, not inference.
- Event markers are heuristics with declared thresholds, not
  sport-specific event recognition.

## Moving-ball detector (no model)

Classic computer vision on CPU (`src/core/ballMotion.ts`, pure and
tested), no download and no GPU:

1. **Background model.** Per-pixel median over the sampled frames
   (analysis downscaled to at most 768px wide, at most 300 frames),
   in grayscale **and saturation**: a saturated bright ball against
   a dark/desaturated background (yellow ball against black
   windows) is foreground in saturation even where grayscale
   contrast is moderate. No sport-specific color is hardcoded.
   When YOLO also runs, pixels inside its person boxes (with a
   wide margin) are excluded so bodies and limbs do not compete.
2. **Ball-like blobs.** Connected components filtered by diameter
   (configurable, default 6-42px in original-frame pixels), aspect
   (a fast ball is a short streak, up to 3:1) and fill, scored by
   compactness, size plausibility, contrast and saturation —
   saturated compact blobs rank above limb fragments. Only the
   top 8 blobs per frame (by score) reach the linker, so dense
   limb clutter cannot drown it; diagnostics report both the raw
   and prefiltered candidate counts.
3. **Parabolic linking.** A ball in flight follows x(t) linear and
   y(t) quadratic with downward gravity in a court-scale band.
   A deterministic RANSAC over score-weighted candidate triples
   finds flight segments; gates on density (≥0.35 of frames in
   span — occlusion by players is normal), blob quality, size
   constancy, fit residual (≤ max(3.5px, 0.35×diameter)),
   sustained median speed and x-monotonicity (≥0.7) reject limb
   arcs, zigzags around a player and slow floor-level blobs,
   while a jittered, partially occluded, blur-wobbling real ball
   still passes. When no flight passes, diagnostics name the
   closest rejected candidate and the gate(s) it failed, value
   vs threshold, so tuning is data-driven instead of guesswork.
   The YOLO + moving-ball method forces person detection on
   (the panel says why): running the ball search without person
   exclusion is never silent. Multi-flight completion: after the
   best flight, extraction continues with the flights after each
   touch (direction change), up to 6 segments. Continuation
   segments may have fewer points but must be adjacent in time
   and space to an accepted flight (the ball leaves the hands
   where it arrived), and a direction check rejects mirrored
   arcs — the same spatial parabola traversed the wrong way by
   sparse clutter. Segments are stitched into one Ball track;
   gaps across touches are flagged `interpolated` at low
   confidence. Confidence combines blob score and fit residuals;
   measured samples are `auto`.
   Diagnostics (candidates, flights, measured points, and per
   flight points/duration/residual/confidence) are always shown —
   zero is a reported result. Ball flights are pinned first in the
   track list in a ball-only color with a halo and label, a
   "show ball only" view hides person tracks, and clicking a
   flight in the diagnostics highlights it on the video.

Person tracks are deduplicated the same way: simultaneous
same-class tracks whose centers stay within half a box width are
merged, fragments merge across occlusion gaps up to 1.5s, persons
need at least 5 measured samples, and short stationary fragments
are dropped. Diagnostics report the maximum simultaneous person
detections, which bounds plausible person-track counts.

Synthetic verification (854x480, 12px ball, cluttered background,
two moving person rectangles): trajectory recovered with mean
error under 2% of frame width and residual under 14px, with and
without YOLO person boxes; static scene and persons-only scene
produce no track.

### Moving-ball limits, honestly

- It finds **flights**, not balls: a held, carried or rolling ball
  has no parabola and is not tracked. Use template tracking or
  manual points there.
- A mostly static camera is assumed; strong camera pan/zoom turns
  the whole scene into foreground. Camera-motion compensation
  helps annotations, not this detector yet.
- Other small fast objects (a shoe, a hand detached from its
  person box, another ball) can form a plausible parabola; tracks
  stay editable and confidence is shown for exactly this reason.
- Sampling matters: at 2 samples/s a 0.5s flight is 1-2 points and
  cannot be linked; 8-15 samples/s on an A-B loop is the sweet
  spot. The panel diagnostics say how many candidates were seen.

## Model cache persistence

The cached model must survive relaunches. IndexedDB is
**origin-scoped**: `localhost:5173` and `localhost:5174` are two
different caches, so changing the dev port makes the model look
missing (the panel shows the current origin when no model is
cached). Keep the same address to reuse the cache. On desktop the
model also lives in the app-data `models/` directory, probed at
startup (`cached_model`) independently of the webview origin, and
mirrored back into IndexedDB. A failed cache write is reported in
the UI instead of failing silently.
