// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure automatic-detection core: letterbox geometry, RGBA -> tensor
 * preprocessing, YOLO output decoding (v8/v11 anchor-free and v5-style
 * objectness), non-maximum suppression, tracking-by-detection
 * association, interpolation between sampled frames, and heuristic
 * sport-event markers.
 *
 * No DOM/React/runtime imports: the ONNX session lives in
 * src/platform/detectionRuntime.ts, which feeds this module plain
 * Float32Array tensors. CPU-first by design; the execution provider
 * (WASM CPU vs WebGPU) is a platform concern and never changes the
 * math here. Positions are normalized image coordinates (0..1),
 * matching src/core/tracks.ts.
 */

import type { Track, TrackSample } from './tracks';
import { TRACK_COLORS, newTrackId } from './tracks';

/** COCO class names (YOLO default head), index = class id. */
export const COCO_CLASSES = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train',
  'truck', 'boat', 'traffic light', 'fire hydrant', 'stop sign',
  'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse', 'sheep',
  'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella',
  'handbag', 'tie', 'suitcase', 'frisbee', 'skis', 'snowboard',
  'sports ball', 'kite', 'baseball bat', 'baseball glove', 'skateboard',
  'surfboard', 'tennis racket', 'bottle', 'wine glass', 'cup', 'fork',
  'knife', 'spoon', 'bowl', 'banana', 'apple', 'sandwich', 'orange',
  'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair',
  'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv',
  'laptop', 'mouse', 'remote', 'keyboard', 'cell phone', 'microwave',
  'oven', 'toaster', 'sink', 'refrigerator', 'book', 'clock', 'vase',
  'scissors', 'teddy bear', 'hair drier', 'toothbrush',
] as const;

export const PERSON_CLASS = 0;
export const SPORTS_BALL_CLASS = 32;

/** Classes offered by default in the UI; any COCO class can be enabled. */
export const DEFAULT_DETECTION_CLASSES: readonly number[] = [
  PERSON_CLASS,
  SPORTS_BALL_CLASS,
];

export interface Detection {
  classId: number;
  /** Model confidence 0..1, shown to the user, never hidden. */
  confidence: number;
  /** Normalized image coordinates of the box center. */
  x: number;
  y: number;
  /** Normalized box size. */
  width: number;
  height: number;
}

export interface FrameDetections {
  time: number;
  detections: Detection[];
}

// --- Letterbox -----------------------------------------------------------

export interface Letterbox {
  inputSize: number;
  scale: number;
  padX: number;
  padY: number;
  /** Resized (unpadded) dimensions inside the square input. */
  resizedWidth: number;
  resizedHeight: number;
}

export function letterboxParams(
  frameWidth: number,
  frameHeight: number,
  inputSize = 640,
): Letterbox {
  const scale = Math.min(inputSize / frameWidth, inputSize / frameHeight);
  const resizedWidth = Math.round(frameWidth * scale);
  const resizedHeight = Math.round(frameHeight * scale);
  return {
    inputSize,
    scale,
    padX: (inputSize - resizedWidth) / 2,
    padY: (inputSize - resizedHeight) / 2,
    resizedWidth,
    resizedHeight,
  };
}

/**
 * RGBA frame (already drawn letterboxed by the platform layer, or raw)
 * to a CHW float tensor normalized to 0..1. When `box` is given the
 * source is treated as the unpadded frame and placed into the padded
 * square with the standard YOLO gray (114) fill.
 */
export function rgbaToTensor(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box?: Letterbox,
): Float32Array {
  const size = box ? box.inputSize : width;
  const out = new Float32Array(3 * size * (box ? size : height));
  const plane = size * (box ? size : height);
  if (box) out.fill(114 / 255);
  const offsetX = box ? Math.round(box.padX) : 0;
  const offsetY = box ? Math.round(box.padY) : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      const dst = (y + offsetY) * size + (x + offsetX);
      out[dst] = (rgba[src] as number) / 255;
      out[plane + dst] = (rgba[src + 1] as number) / 255;
      out[2 * plane + dst] = (rgba[src + 2] as number) / 255;
    }
  }
  return out;
}

// --- YOLO decoding -------------------------------------------------------

export interface DecodeOptions {
  confidenceThreshold: number;
  /** Empty/undefined = all classes. */
  classFilter?: readonly number[];
  iouThreshold?: number;
  maxDetections?: number;
}

function iou(a: Detection, b: Detection): number {
  const ax1 = a.x - a.width / 2;
  const ay1 = a.y - a.height / 2;
  const ax2 = a.x + a.width / 2;
  const ay2 = a.y + a.height / 2;
  const bx1 = b.x - b.width / 2;
  const by1 = b.y - b.height / 2;
  const bx2 = b.x + b.width / 2;
  const by2 = b.y + b.height / 2;
  const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const iy = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = ix * iy;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

/** Class-aware non-maximum suppression, highest confidence first. */
export function nonMaxSuppression(
  detections: Detection[],
  iouThreshold = 0.45,
  maxDetections = 100,
): Detection[] {
  const sorted = [...detections].sort((a, b) => b.confidence - a.confidence);
  const kept: Detection[] = [];
  for (const candidate of sorted) {
    if (kept.length >= maxDetections) break;
    const suppressed = kept.some(
      (other) =>
        other.classId === candidate.classId &&
        iou(other, candidate) > iouThreshold,
    );
    if (!suppressed) kept.push(candidate);
  }
  return kept;
}

/**
 * Decode a YOLO detection head output into normalized detections.
 *
 * Supported layouts (dims without the batch dimension):
 * - v8/v11 anchor-free: [4 + classes, anchors] or [anchors, 4 + classes]
 *   (cx, cy, w, h in input pixels, then per-class scores).
 * - v5 style: [anchors, 5 + classes] with an objectness score at
 *   index 4; final confidence = objectness * class score.
 *
 * `box` maps input-pixel coordinates back through the letterbox to
 * normalized frame coordinates. Detections whose center falls in the
 * padding are dropped.
 */
export function decodeYoloOutput(
  data: Float32Array,
  dims: readonly number[],
  box: Letterbox,
  frameWidth: number,
  frameHeight: number,
  options: DecodeOptions,
): Detection[] {
  const shape = dims.length === 3 ? dims.slice(1) : [...dims];
  if (shape.length !== 2) return [];
  const [d0, d1] = shape as [number, number];
  // The smaller dimension is the attribute count (4/5 + classes <= ~90),
  // the larger is the anchor count (thousands). Transposed v8 exports
  // have attributes first.
  const transposed = d0 < d1;
  const attributes = transposed ? d0 : d1;
  const anchors = transposed ? d1 : d0;
  if (attributes < 5 || anchors < 1) return [];
  const at = (anchor: number, attr: number): number =>
    transposed
      ? (data[attr * anchors + anchor] as number)
      : (data[anchor * attributes + attr] as number);
  // v5 heads carry objectness: attributes = 5 + classes. A v8 head with
  // 80 classes has 84 attributes; v5 has 85. Custom class counts are
  // ambiguous, so prefer v8 unless the count matches 5 + 80 exactly or
  // the caller will still get sane results either way.
  const hasObjectness = attributes === 5 + COCO_CLASSES.length;
  const classCount = attributes - (hasObjectness ? 5 : 4);
  if (classCount < 1) return [];
  const filter = options.classFilter && options.classFilter.length > 0
    ? new Set(options.classFilter)
    : null;
  const raw: Detection[] = [];
  for (let anchor = 0; anchor < anchors; anchor++) {
    const objectness = hasObjectness ? at(anchor, 4) : 1;
    if (objectness < options.confidenceThreshold) continue;
    let bestClass = -1;
    let bestScore = 0;
    const classOffset = hasObjectness ? 5 : 4;
    for (let c = 0; c < classCount; c++) {
      if (filter && !filter.has(c)) continue;
      const score = at(anchor, classOffset + c) * objectness;
      if (score > bestScore) {
        bestScore = score;
        bestClass = c;
      }
    }
    if (bestClass < 0 || bestScore < options.confidenceThreshold) continue;
    const cx = (at(anchor, 0) - box.padX) / box.scale / frameWidth;
    const cy = (at(anchor, 1) - box.padY) / box.scale / frameHeight;
    const w = at(anchor, 2) / box.scale / frameWidth;
    const h = at(anchor, 3) / box.scale / frameHeight;
    if (![cx, cy, w, h].every(Number.isFinite)) continue;
    if (cx < -0.05 || cx > 1.05 || cy < -0.05 || cy > 1.05) continue;
    if (w <= 0 || h <= 0 || w > 1.5 || h > 1.5) continue;
    raw.push({
      classId: bestClass,
      confidence: Math.min(1, bestScore),
      x: Math.min(1, Math.max(0, cx)),
      y: Math.min(1, Math.max(0, cy)),
      width: w,
      height: h,
    });
  }
  return nonMaxSuppression(
    raw,
    options.iouThreshold ?? 0.45,
    options.maxDetections ?? 100,
  );
}

// --- Sampling plan --------------------------------------------------------

/** Bounded sample times for a range at the requested sampling fps. */
export function sampleTimes(
  start: number,
  end: number,
  sampleFps: number,
  maxSamples = 3600,
): number[] {
  if (!(end > start) || !(sampleFps > 0)) return [];
  const step = 1 / sampleFps;
  const times: number[] = [];
  for (let t = start; t <= end + 1e-9 && times.length < maxSamples; t += step) {
    times.push(Math.min(t, end));
  }
  return times;
}

// --- Tracking by detection ------------------------------------------------

export interface AssociationOptions {
  /** Max normalized center distance for a match (per sampled step). */
  maxDistance?: number;
  /** Frames a track may miss before it is closed. */
  maxGapFrames?: number;
  /** Minimum measured samples for a track to be kept. */
  minSamples?: number;
  /**
   * Max plausible speed in normalized frame widths per second.
   * Links faster than this are rejected instead of drawing
   * implausible diagonal jumps between different people.
   */
  maxSpeed?: number;
}

/** Plausible speed caps per COCO class (normalized widths/second). */
export function maxSpeedForClass(classId: number): number {
  if (classId === SPORTS_BALL_CLASS) return 2.5;
  if (classId === PERSON_CLASS) return 0.6;
  return 1.2;
}

interface OpenTrack {
  classId: number;
  samples: TrackSample[];
  /** Detection box per sample (parallel to samples), for dedupe. */
  boxes: Detection[];
  lastDetection: Detection;
  lastTime: number;
  missed: number;
  velocityX: number;
  velocityY: number;
}

function matchCost(track: OpenTrack, detection: Detection, dt: number): number {
  // Predict with the last velocity so fast balls associate forward,
  // then combine center distance with box overlap.
  const px = track.lastDetection.x + track.velocityX * dt;
  const py = track.lastDetection.y + track.velocityY * dt;
  const distance = Math.hypot(detection.x - px, detection.y - py);
  const overlap = iou(
    { ...track.lastDetection, x: px, y: py },
    detection,
  );
  return distance - 0.25 * overlap;
}

/**
 * Associate per-frame detections into tracks (greedy, class-aware,
 * IoU + predicted-distance cost). Between measured samples the track
 * is filled at the video frame rate with `interpolated` samples at
 * reduced confidence, so downstream kinematics stay honest about what
 * was measured vs filled. Source of measured samples is `auto` with
 * the model confidence preserved.
 */
export function associateDetections(
  frames: readonly FrameDetections[],
  videoFps: number,
  options: AssociationOptions = {},
): { classId: number; samples: TrackSample[] }[] {
  const maxDistance = options.maxDistance ?? 0.18;
  const maxGapFrames = options.maxGapFrames ?? 3;
  const minSamples = options.minSamples ?? 2;
  const open: OpenTrack[] = [];
  const closed: OpenTrack[] = [];

  for (const frame of frames) {
    const candidates: { track: OpenTrack; detection: Detection; cost: number }[] = [];
    for (const track of open) {
      const dt = Math.max(0, frame.time - track.lastTime);
      for (const detection of frame.detections) {
        if (detection.classId !== track.classId) continue;
        // Plausibility gate on the actual jump, not just the
        // predicted cost: a person cannot cross the frame between
        // two samples, whatever the velocity prediction says.
        const jump = Math.hypot(
          detection.x - track.lastDetection.x,
          detection.y - track.lastDetection.y,
        );
        const cap = (options.maxSpeed ?? maxSpeedForClass(track.classId)) * Math.max(dt, 1 / 30)
          + Math.max(track.lastDetection.width, detection.width);
        if (jump > cap) continue;
        const cost = matchCost(track, detection, dt);
        if (cost <= maxDistance) candidates.push({ track, detection, cost });
      }
    }
    candidates.sort((a, b) => a.cost - b.cost);
    const usedTracks = new Set<OpenTrack>();
    const usedDetections = new Set<Detection>();
    for (const { track, detection } of candidates) {
      if (usedTracks.has(track) || usedDetections.has(detection)) continue;
      usedTracks.add(track);
      usedDetections.add(detection);
      const dt = frame.time - track.lastTime;
      if (dt > 0) {
        // Smoothed, capped velocity: one noisy box must not fling
        // the prediction across the frame.
        const cap = maxSpeedForClass(track.classId);
        const vx = Math.max(-cap, Math.min(cap, (detection.x - track.lastDetection.x) / dt));
        const vy = Math.max(-cap, Math.min(cap, (detection.y - track.lastDetection.y) / dt));
        track.velocityX = track.velocityX * 0.5 + vx * 0.5;
        track.velocityY = track.velocityY * 0.5 + vy * 0.5;
      }
      track.samples.push({
        time: frame.time,
        point: { x: detection.x, y: detection.y },
        source: 'auto',
        confidence: detection.confidence,
        box: { x: detection.x, y: detection.y, width: detection.width, height: detection.height },
      });
      track.boxes.push(detection);
      track.lastDetection = detection;
      track.lastTime = frame.time;
      track.missed = 0;
    }
    for (const detection of frame.detections) {
      if (usedDetections.has(detection)) continue;
      open.push({
        classId: detection.classId,
        samples: [{
          time: frame.time,
          point: { x: detection.x, y: detection.y },
          source: 'auto',
          confidence: detection.confidence,
          box: { x: detection.x, y: detection.y, width: detection.width, height: detection.height },
        }],
        boxes: [detection],
        lastDetection: detection,
        lastTime: frame.time,
        missed: 0,
        velocityX: 0,
        velocityY: 0,
      });
    }
    for (let i = open.length - 1; i >= 0; i--) {
      const track = open[i] as OpenTrack;
      if (!usedTracks.has(track) && track.lastTime < frame.time) {
        track.missed += 1;
        if (track.missed > maxGapFrames) {
          closed.push(track);
          open.splice(i, 1);
        }
      }
    }
  }
  closed.push(...open);

  // Dedupe simultaneous duplicates: on the maintainer's real loop
  // (2026-12-21) association produced 19 person tracks for at most
  // 12 players + referees — the same person split into overlapping
  // tracks. Two same-class tracks alive at the same times whose
  // centers stay within half a box width (or boxes overlap) are
  // one person: keep the longer, union the samples.
  const deduped: OpenTrack[] = [];
  for (const track of closed.sort((a, b) => b.samples.length - a.samples.length)) {
    const duplicateOf = deduped.find((candidate) => {
      if (candidate.classId !== track.classId) return false;
      const byTime = new Map(candidate.samples.map((sample, i) => [
        sample.time, { sample, box: candidate.boxes[i] as Detection },
      ]));
      let common = 0;
      let close = 0;
      for (let i = 0; i < track.samples.length; i++) {
        const sample = track.samples[i] as TrackSample;
        const other = byTime.get(sample.time);
        if (!other) continue;
        common += 1;
        const box = track.boxes[i] as Detection;
        const distance = Math.hypot(
          sample.point.x - other.sample.point.x,
          sample.point.y - other.sample.point.y,
        );
        if (distance < 0.6 * Math.max(box.width, other.box.width) ||
            iou(box, other.box) > 0.3) {
          close += 1;
        }
      }
      return common >= 3 && close / common >= 0.7;
    });
    if (duplicateOf) {
      const times = new Set(duplicateOf.samples.map((sample) => sample.time));
      track.samples.forEach((sample, i) => {
        if (!times.has(sample.time)) {
          duplicateOf.samples.push(sample);
          duplicateOf.boxes.push(track.boxes[i] as Detection);
        }
      });
      const order = duplicateOf.samples
        .map((sample, i) => ({ sample, box: duplicateOf.boxes[i] as Detection }))
        .sort((a, b) => a.sample.time - b.sample.time);
      duplicateOf.samples = order.map((entry) => entry.sample);
      duplicateOf.boxes = order.map((entry) => entry.box);
      duplicateOf.lastDetection = duplicateOf.boxes[duplicateOf.boxes.length - 1] as Detection;
      duplicateOf.lastTime = duplicateOf.samples[duplicateOf.samples.length - 1]?.time ?? duplicateOf.lastTime;
    } else {
      deduped.push(track);
    }
  }

  // Merge fragments: same class, non-overlapping in time, short
  // gap, similar box size, and the later fragment starts where the
  // earlier one's motion predicts — one person briefly occluded,
  // not two people. Persons get a longer gap (occlusion by the
  // net/other players) but a tighter distance than before.
  const merged: OpenTrack[] = [];
  for (const track of deduped.sort((a, b) => (a.samples[0]?.time ?? 0) - (b.samples[0]?.time ?? 0))) {
    const first = track.samples[0];
    const target = first && merged.find((candidate) => {
      if (candidate.classId !== track.classId) return false;
      const gap = first.time - candidate.lastTime;
      const maxGap = track.classId === PERSON_CLASS ? 1.5 : 1;
      if (gap <= 0 || gap > maxGap) return false;
      const firstBox = track.boxes[0] as Detection;
      const sizeRatio = firstBox.height / Math.max(1e-6, candidate.lastDetection.height);
      if (sizeRatio < 0.6 || sizeRatio > 1.67) return false;
      const px = candidate.lastDetection.x + candidate.velocityX * gap;
      const py = candidate.lastDetection.y + candidate.velocityY * gap;
      return Math.hypot(first.point.x - px, first.point.y - py) <= 0.14;
    });
    if (target) {
      target.samples.push(...track.samples);
      target.boxes.push(...track.boxes);
      target.lastDetection = track.lastDetection;
      target.lastTime = track.lastTime;
      target.velocityX = track.velocityX;
      target.velocityY = track.velocityY;
    } else {
      merged.push(track);
    }
  }

  return merged
    .filter((track) => {
      // Persons need more evidence than a 2-3 sample fragment;
      // short stationary fragments are bench/referee noise, while
      // a long stationary track (referee) is kept.
      const required = track.classId === PERSON_CLASS
        ? Math.max(5, minSamples)
        : minSamples;
      if (track.samples.length < required) return false;
      const first = track.samples[0] as TrackSample;
      const last = track.samples[track.samples.length - 1] as TrackSample;
      const travel = Math.hypot(
        last.point.x - first.point.x,
        last.point.y - first.point.y,
      );
      if (last.time - first.time < 0.5 && travel < 0.01) return false;
      return true;
    })
    .map((track) => ({
      classId: track.classId,
      samples: fillInterpolated(track.samples, videoFps),
    }))
    .sort((a, b) => (a.samples[0]?.time ?? 0) - (b.samples[0]?.time ?? 0));
}

/** Fill gaps larger than one video frame with flagged samples. */
export function fillInterpolated(
  samples: readonly TrackSample[],
  videoFps: number,
): TrackSample[] {
  if (samples.length < 2 || !(videoFps > 0)) return [...samples];
  const out: TrackSample[] = [];
  for (let i = 0; i < samples.length; i++) {
    const current = samples[i] as TrackSample;
    out.push(current);
    const next = samples[i + 1];
    if (!next) break;
    const gap = next.time - current.time;
    const steps = Math.floor(gap * videoFps);
    for (let s = 1; s < steps; s++) {
      const f = s / (gap * videoFps);
      if (f >= 1) break;
      out.push({
        time: current.time + f * gap,
        point: {
          x: current.point.x + (next.point.x - current.point.x) * f,
          y: current.point.y + (next.point.y - current.point.y) * f,
        },
        source: 'interpolated',
        confidence: Math.min(current.confidence, next.confidence) * 0.6,
      });
    }
  }
  return out;
}

/** Turn associated detection tracks into editable Kinetika tracks. */
export function detectionTracksToTracks(
  associated: readonly { classId: number; samples: TrackSample[] }[],
  nameFor: (classId: number, index: number) => string,
  colorOffset = 0,
): Track[] {
  const perClass = new Map<number, number>();
  return associated.map((entry, i) => {
    const index = (perClass.get(entry.classId) ?? 0) + 1;
    perClass.set(entry.classId, index);
    return {
      id: newTrackId(),
      name: nameFor(entry.classId, index),
      color: TRACK_COLORS[(colorOffset + i) % TRACK_COLORS.length] as string,
      visible: true,
      samples: entry.samples,
      kind: entry.classId === SPORTS_BALL_CLASS
        ? ('ball' as const)
        : entry.classId === PERSON_CLASS
          ? ('person' as const)
          : ('generic' as const),
    };
  });
}

// --- Heuristic sport events ----------------------------------------------

export type DetectedEventKind = 'direction-change' | 'jump';

export interface DetectedEvent {
  kind: DetectedEventKind;
  time: number;
  trackName: string;
}

/**
 * Heuristic event markers from detection tracks, clearly labeled as
 * heuristics in the UI and editable/deletable like keyframes:
 * - ball direction change: velocity angle flips by > 60 degrees with
 *   meaningful speed on both sides (a touch/deflection candidate);
 * - person jump: center rises then falls by > 4% of frame height
 *   within ~1.2 s (apex marked).
 */
export function heuristicEvents(
  tracks: readonly { classId: number; name: string; samples: readonly TrackSample[] }[],
): DetectedEvent[] {
  const events: DetectedEvent[] = [];
  for (const track of tracks) {
    const measured = track.samples.filter((s) => s.source === 'auto');
    if (track.classId === SPORTS_BALL_CLASS && measured.length >= 3) {
      for (let i = 1; i < measured.length - 1; i++) {
        const a = measured[i - 1] as TrackSample;
        const b = measured[i] as TrackSample;
        const c = measured[i + 1] as TrackSample;
        const v1 = { x: b.point.x - a.point.x, y: b.point.y - a.point.y };
        const v2 = { x: c.point.x - b.point.x, y: c.point.y - b.point.y };
        const m1 = Math.hypot(v1.x, v1.y);
        const m2 = Math.hypot(v2.x, v2.y);
        if (m1 < 0.01 || m2 < 0.01) continue;
        const cos = (v1.x * v2.x + v1.y * v2.y) / (m1 * m2);
        if (cos < 0.5) {
          events.push({ kind: 'direction-change', time: b.time, trackName: track.name });
        }
      }
    }
    if (track.classId === PERSON_CLASS && measured.length >= 3) {
      for (let i = 1; i < measured.length - 1; i++) {
        const prev = measured[i - 1] as TrackSample;
        const apex = measured[i] as TrackSample;
        const next = measured[i + 1] as TrackSample;
        const rise = prev.point.y - apex.point.y;
        const fall = next.point.y - apex.point.y;
        if (rise > 0.04 && fall > 0.04 && next.time - prev.time <= 1.2) {
          events.push({ kind: 'jump', time: apex.time, trackName: track.name });
        }
      }
    }
  }
  return events.sort((a, b) => a.time - b.time);
}

// --- Model manager validation --------------------------------------------

export interface ModelInfo {
  name: string;
  sizeBytes: number;
  source: 'file' | 'download' | 'cache';
}

/**
 * Declared default model: YOLO11n exported to ONNX from the official
 * Ultralytics release assets. Ultralytics YOLO weights are AGPL-3.0,
 * the same license family as Kinetika; the model is downloaded only
 * on explicit user action (never bundled, never silent), or the user
 * loads their own .onnx file. See docs/DETECTION.md.
 */
export interface CuratedModel {
  id: string;
  name: string;
  url: string;
  license: string;
  sizeBytes: number;
  /** SHA-256 verified at curation time; download is checked against it. */
  sha256: string;
  recommended: boolean;
}

/**
 * Curated one-click models. Verified 2026-12-18: the official
 * Ultralytics assets release v8.3.0 publishes yolo11n.onnx (HTTP 200,
 * 10,930,182 bytes); larger variants (yolo11s, yolov8n/s) are NOT
 * published as ONNX assets there (404), so they are not offered as
 * downloads that would fail — users with their own export load it as
 * a local file. Speed/accuracy alternatives are the input size
 * (416 faster, 640 default, 960 small-ball) on the same weights.
 */
export const CURATED_MODELS: readonly CuratedModel[] = [
  {
    id: 'yolo11n',
    name: 'yolo11n.onnx',
    url: 'https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.onnx',
    license: 'AGPL-3.0 (Ultralytics YOLO)',
    sizeBytes: 10_930_182,
    sha256: '634279b40c07c6391472c51ad45b81ebc48706a9a1fe72dd3396322acd0c053b',
    recommended: true,
  },
];

export const DEFAULT_MODEL = CURATED_MODELS[0] as CuratedModel;

export const DETECTION_INPUT_SIZES = [416, 640, 960] as const;

export const MAX_MODEL_BYTES = 200 * 1024 * 1024;

/** Cheap sanity checks before handing bytes to the ONNX runtime. */
export function validateModelBytes(
  bytes: Uint8Array,
  name: string,
): { ok: true } | { ok: false; reason: 'empty' | 'too-large' | 'not-onnx' } {
  if (bytes.length === 0) return { ok: false, reason: 'empty' };
  if (bytes.length > MAX_MODEL_BYTES) return { ok: false, reason: 'too-large' };
  // ONNX files are protobuf ModelProto messages: first field is
  // ir_version (field 1, varint -> tag 0x08) in every exported model.
  // A renamed text/HTML error page fails this check.
  if (bytes[0] !== 0x08 || !name.toLowerCase().endsWith('.onnx')) {
    return { ok: false, reason: 'not-onnx' };
  }
  return { ok: true };
}

/**
 * Model-download failure classification. GitHub release assets are
 * served without CORS headers (verified 2026-12-18: neither the 302
 * nor the final asset carries Access-Control-Allow-Origin), so a
 * browser fetch from the web build is blocked and surfaces only as
 * an opaque TypeError — indistinguishable from a plain network
 * failure. Desktop downloads natively (Rust) and never hits CORS;
 * web falls back to a guided manual download + file picker.
 */
export type ModelDownloadErrorCode =
  | 'download_cors_or_network'
  | 'download_http'
  | 'model_checksum'
  | 'model_empty'
  | 'model_too-large'
  | 'model_not-onnx'
  | 'download_unknown'
  | 'module_load';

export interface ClassifiedDownloadError {
  code: ModelDownloadErrorCode;
  httpStatus: number | null;
}

export function classifyDownloadError(error: unknown): ClassifiedDownloadError {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const http = message.match(/^download_http:(\d{3})$/);
  if (http) return { code: 'download_http', httpStatus: Number(http[1]) };
  if (message === 'download_http') return { code: 'download_http', httpStatus: null };
  if (
    message === 'download_network' ||
    message === 'download_cors_or_network' ||
    // Browser fetch rejects CORS and network failures identically.
    (error instanceof TypeError && /fetch|network|load failed/i.test(message))
  ) {
    return { code: 'download_cors_or_network', httpStatus: null };
  }
  if (message === 'model_checksum') return { code: 'model_checksum', httpStatus: null };
  if (message === 'model_empty') return { code: 'model_empty', httpStatus: null };
  if (message === 'model_too-large') return { code: 'model_too-large', httpStatus: null };
  if (message === 'model_not-onnx') return { code: 'model_not-onnx', httpStatus: null };
  if (
    /dynamically imported module|failed to fetch dynamically|importing a module script failed|error loading dynamically/i.test(message)
  ) {
    return { code: 'module_load', httpStatus: null };
  }
  return { code: 'download_unknown', httpStatus: null };
}

/** What the UI should offer next after a download failure. */
export function downloadFallbackAction(
  code: ModelDownloadErrorCode,
  desktop: boolean,
): 'guided-manual' | 'retry' | 'none' {
  // On web, a CORS/network block will fail identically on retry:
  // guide the user to download the file and load it locally.
  if (code === 'download_cors_or_network' && !desktop) return 'guided-manual';
  if (code === 'download_cors_or_network' || code === 'download_http') return 'retry';
  return 'none';
}

/** Per-class diagnostics after a detection run. */
export interface ClassDiagnostics {
  classId: number;
  count: number;
  maxConfidence: number;
  /** Most detections of this class in a single frame. For persons
   * this bounds plausible track counts (12 players + referees). */
  maxSimultaneous: number;
}

export function summarizeDetections(
  frames: readonly FrameDetections[],
  classIds: readonly number[],
): ClassDiagnostics[] {
  return classIds.map((classId) => {
    let count = 0;
    let maxConfidence = 0;
    let maxSimultaneous = 0;
    for (const frame of frames) {
      let inFrame = 0;
      for (const d of frame.detections) {
        if (d.classId !== classId) continue;
        count += 1;
        inFrame += 1;
        if (d.confidence > maxConfidence) maxConfidence = d.confidence;
      }
      maxSimultaneous = Math.max(maxSimultaneous, inFrame);
    }
    return { classId, count, maxConfidence, maxSimultaneous };
  });
}

/**
 * 2x2 overlapping tiles for small-object inference: each tile is
 * upscaled to the model input, so a small ball occupies roughly
 * twice the pixels it would in the full frame. Overlap avoids
 * cutting objects on tile borders; merged results go through NMS.
 */
export interface TileRect { x: number; y: number; width: number; height: number }

export function tileRects(width: number, height: number, overlap = 0.25): TileRect[] {
  const tileW = Math.round(width / (2 - overlap));
  const tileH = Math.round(height / (2 - overlap));
  const stepX = width - tileW;
  const stepY = height - tileH;
  return [
    { x: 0, y: 0, width: tileW, height: tileH },
    { x: stepX, y: 0, width: tileW, height: tileH },
    { x: 0, y: stepY, width: tileW, height: tileH },
    { x: stepX, y: stepY, width: tileW, height: tileH },
  ];
}

/** Map tile-local detections back to full-frame normalized coords. */
export function offsetTileDetections(
  detections: readonly Detection[],
  tile: TileRect,
  frameWidth: number,
  frameHeight: number,
): Detection[] {
  return detections.map((d) => ({
    ...d,
    x: (tile.x + d.x * tile.width) / frameWidth,
    y: (tile.y + d.y * tile.height) / frameHeight,
    width: (d.width * tile.width) / frameWidth,
    height: (d.height * tile.height) / frameHeight,
  }));
}

/**
 * Inference plan: when player tracks are off and the motion ball
 * detector is primary, YOLO only supplies person exclusion boxes.
 * Running 960px tiled inference on every sampled frame for that is
 * the 220s-for-46-frames trap: sample YOLO sparsely, reuse boxes,
 * cap input at 640 and skip tiling (motion finds the small ball).
 */
export interface InferencePlan { yoloStride: number; inputSize: number; tiling: boolean }
export function inferencePlan(opts: {
  method: 'yolo' | 'motion' | 'both'; playerTracks: boolean;
  inputSize: number; tiling: boolean;
}): InferencePlan {
  const exclusionOnly = opts.method === 'both' && !opts.playerTracks;
  return exclusionOnly
    ? { yoloStride: 3, inputSize: Math.min(opts.inputSize, 640), tiling: false }
    : { yoloStride: 1, inputSize: opts.inputSize, tiling: opts.tiling };
}
export function shouldInfer(plan: InferencePlan, frameIndex: number, total: number): boolean {
  return frameIndex % plan.yoloStride === 0 || frameIndex === total - 1;
}
