<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Automatic detection (YOLO / ONNX)

Kinetika can find people and the ball automatically and turn the
detections into ordinary, editable tracks. This is the first feature
beyond Kinovea parity; it is generic (any sport, COCO classes), local
(no uploads), and CPU-first.

## How it works

1. **Model, one click.** Measure → step 2 · Track → *Automatic
   detection (YOLO)*. "Download recommended model" fetches the
   curated model (below) with progress, verifies its SHA-256, and
   caches it in IndexedDB on this device. No searching, no manual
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
