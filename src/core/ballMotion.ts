// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Dedicated CPU ball detector for the case a generic COCO model
 * cannot see the ball at all (maintainer's real video, 2026-12-18:
 * YOLO11n at 960px + tiling, threshold 0.15: people 63 detections,
 * ball 0 on 5 sampled frames at 854x480 — a small, fast, blurred
 * volleyball is simply not in the nano model's vocabulary at that
 * size).
 *
 * Classic computer vision, no model, no GPU:
 * 1. Per-pixel median background over the sampled frames; a frame's
 *    foreground is |frame - background| above a sensitivity
 *    threshold. Pixels inside YOLO person boxes (when available)
 *    are excluded, so player bodies and limbs do not compete.
 * 2. Connected-component blobs filtered by size (configurable ball
 *    diameter range in original-frame pixels), aspect and fill —
 *    a fast ball is a short streak, not a perfect disc, so the
 *    filters allow elongation up to ~3.5:1.
 * 3. Trajectory linking with physics: a ball in flight follows
 *    x(t) linear, y(t) quadratic with downward gravity. A
 *    deterministic RANSAC over candidate triples finds parabolic
 *    segments; player-limb motion fails the parabola / size-
 *    constancy tests and is rejected. Bounces and touches end one
 *    segment and start the next, so up to a few segments are
 *    extracted. Confidence combines blob score and fit residuals.
 *
 * Pure module (no DOM/React): frames arrive as RGBA buffers.
 * Positions are normalized image coordinates, matching tracks.ts.
 * Measured samples carry source 'auto'; gaps are filled with
 * flagged 'interpolated' samples by the caller-facing helper.
 */

import { fillInterpolated, type Detection } from './detection';
import { BALL_TRACK_COLORS, newTrackId, type Track, type TrackSample } from './tracks';

export interface MotionFrame {
  time: number;
  /** RGBA pixels, width*height*4. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** YOLO person boxes (normalized) to exclude, when available. */
  personBoxes?: readonly Detection[];
}

export interface BallMotionOptions {
  /** 0..1, higher = lower difference threshold. Default 0.5. */
  sensitivity?: number;
  /** Ball diameter range in original-frame pixels. */
  minBallPx?: number;
  maxBallPx?: number;
  /** Minimum measured samples for a segment to be kept. */
  minSamples?: number;
  /** Maximum parabolic segments extracted (bounces/touches). Default 6: a rally is several flights, not one. */
  maxSegments?: number;
}

export interface BallCandidate {
  time: number;
  /** Normalized center. */
  x: number;
  y: number;
  /** Equivalent diameter in original-frame pixels. */
  diameterPx: number;
  /** Blob quality 0..1 (fill, size plausibility, contrast). */
  score: number;
}

export interface BallSegment {
  samples: TrackSample[];
  /** RMS fit residual in original-frame pixels. */
  residualPx: number;
  /** Fitted gravity coefficient a in y = a t^2 + b t + c (px/s^2). */
  gravityPx: number;
  meanConfidence: number;
  /** Measured (source 'auto') points; samples also carry fill. */
  measuredPoints: number;
  durationSeconds: number;
}

export type BallGateName =
  | 'density' | 'blobScore' | 'travel' | 'meanSpeed' | 'residual'
  | 'sizeConstancy' | 'medianSpeed' | 'monotonicity'
  | 'stepSpeed' | 'confidence' | 'selfCrossing' | 'adjacency' | 'overlap';

/** A segment refused during extraction/stitching, with its reasons. */
export interface BallRejectedSegment {
  points: number;
  durationSeconds: number;
  residualPx: number;
  meanConfidence: number;
  failures: BallGateFailure[];
}

/** One failed acceptance gate: measured value vs its threshold. */
export interface BallGateFailure {
  gate: BallGateName;
  value: number;
  threshold: number;
}

/**
 * Best rejected flight candidate, for data-driven tuning: when no
 * flight passes, the panel shows which gate(s) the closest
 * candidate failed and by how much (maintainer retest 2026-12-21:
 * 552 candidates, 0 flights, no way to tell why).
 */
export interface BallNearMiss {
  points: number;
  durationSeconds: number;
  residualPx: number;
  failures: BallGateFailure[];
}

export interface BallMotionResult {
  segments: BallSegment[];
  diagnostics: {
    frames: number;
    /** Candidates after the per-frame top-K prefilter. */
    candidates: number;
    /** Ball-like blobs before the prefilter (clutter volume). */
    candidatesBeforePrefilter: number;
    candidatesPerFrame: number;
    inliers: number;
    /** Analysis resolution actually used (frames are downscaled). */
    analysisWidth: number;
    analysisHeight: number;
    /** Closest rejected flight; null when a flight passed. */
    nearMiss: BallNearMiss | null;
    /** Segments refused by quality/adjacency/stitch gates. */
    rejectedSegments: BallRejectedSegment[];
  };
}

/** Analysis width cap: CPU bound, ball stays several pixels wide. */
// 768 (was 640): a clearly visible ~20px ball at 854px wide was
// shrinking to ~15px and aliasing under nearest-neighbour; 768
// keeps it ~18px for a bounded CPU cost (maintainer, 2026-12-21).
export const BALL_ANALYSIS_MAX_WIDTH = 768;
/** Frame cap for the median background (evenly sampled subset). */
const BACKGROUND_MAX_FRAMES = 31;
// Top-K prefilter per frame, ranked by blob score (saturation +
// compactness first): on the maintainer's loop every frame hit the
// old cap of 12 (552 candidates / 46 frames), so RANSAC drowned in
// limb clutter. 8 keeps the saturated ball and cuts a third.
const MAX_CANDIDATES_PER_FRAME = 8;
// Stitch/quality bar (maintainer screenshot 2026-12-21: 5 false
// flights stitched into a pink zigzag across the court, one with
// residual 10.2px / confidence 0.62). Continuation segments meet
// the SAME residual/confidence bar as the primary flight; a ball
// never teleports between consecutive samples.
export const BALL_MAX_RESIDUAL_PX = 6.5;
export const BALL_MIN_SEGMENT_CONFIDENCE = 0.65;
export const BALL_MAX_STEP_SPEED_WIDTHS = 2.5;

/** Nearest-neighbour downscale of an RGBA frame (no-op if smaller). */
export function downscaleRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  maxWidth = BALL_ANALYSIS_MAX_WIDTH,
): { data: Uint8ClampedArray; width: number; height: number; scale: number } {
  if (width <= maxWidth) return { data, width, height, scale: 1 };
  const scale = maxWidth / width;
  const w = maxWidth;
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcY = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const srcX = Math.min(width - 1, Math.floor(x / scale));
      const src = (srcY * width + srcX) * 4;
      const dst = (y * w + x) * 4;
      out[dst] = data[src] as number;
      out[dst + 1] = data[src + 1] as number;
      out[dst + 2] = data[src + 2] as number;
      out[dst + 3] = 255;
    }
  }
  return { data: out, width: w, height: h, scale };
}

/**
 * Grayscale + saturation (max-min channel spread). A saturated
 * bright ball against a dark/desaturated background (yellow ball
 * against black windows, maintainer 2026-12-21) is a huge signal
 * in saturation even where grayscale contrast is moderate, and
 * generic: no sport-specific color is hardcoded.
 */
function toGrayAndSat(
  data: Uint8ClampedArray,
  pixels: number,
): { gray: Uint8Array; sat: Uint8Array } {
  const gray = new Uint8Array(pixels);
  const sat = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const src = i * 4;
    const r = data[src] as number;
    const g = data[src + 1] as number;
    const b = data[src + 2] as number;
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    sat[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  return { gray, sat };
}

/** Per-pixel median background from an evenly sampled subset. */
function medianBackground(grays: readonly Uint8Array[], pixels: number): Uint8Array {
  const step = Math.max(1, Math.floor(grays.length / BACKGROUND_MAX_FRAMES));
  const subset: Uint8Array[] = [];
  for (let i = 0; i < grays.length; i += step) subset.push(grays[i] as Uint8Array);
  const background = new Uint8Array(pixels);
  // Histogram median: sorting a column per pixel is the CPU hot
  // spot at 640px analysis width; counting is several times faster.
  const histogram = new Int16Array(256);
  const target = Math.floor(subset.length / 2);
  for (let p = 0; p < pixels; p++) {
    histogram.fill(0);
    for (let f = 0; f < subset.length; f++) {
      const value = (subset[f] as Uint8Array)[p] as number;
      histogram[value] = (histogram[value] as number) + 1;
    }
    let cumulative = 0;
    for (let value = 0; value < 256; value++) {
      cumulative += histogram[value] as number;
      if (cumulative > target) {
        background[p] = value;
        break;
      }
    }
  }
  return background;
}

interface BlobStats {
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  weightedX: number;
  weightedY: number;
  weightSum: number;
  meanDiff: number;
  meanSatDiff: number;
}

/**
 * Foreground blobs of one frame against the background, filtered to
 * ball-like sizes. Coordinates in analysis pixels; `scale` maps
 * analysis pixels back to original-frame pixels (1/scale).
 */
function frameCandidates(
  gray: Uint8Array,
  background: Uint8Array,
  sat: Uint8Array,
  backgroundSat: Uint8Array,
  width: number,
  height: number,
  threshold: number,
  minDiamAnalysis: number,
  maxDiamAnalysis: number,
  excluded: Uint8Array | null,
): { candidates: { x: number; y: number; diameter: number; score: number }[]; rawCount: number } {
  const pixels = width * height;
  const foreground = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    if (excluded && excluded[i]) continue;
    const grayDiff = Math.abs((gray[i] as number) - (background[i] as number));
    const satDiff = Math.abs((sat[i] as number) - (backgroundSat[i] as number));
    if (grayDiff > threshold || satDiff > threshold * 2.4) {
      foreground[i] = 1;
    }
  }
  const visited = new Uint8Array(pixels);
  const stack: number[] = [];
  const results: { x: number; y: number; diameter: number; score: number }[] = [];
  const minArea = Math.PI * (minDiamAnalysis / 2) ** 2 * 0.3;
  const maxArea = Math.PI * (maxDiamAnalysis / 2) ** 2 * 2.0;
  const idealDiam = Math.sqrt(minDiamAnalysis * maxDiamAnalysis);

  for (let start = 0; start < pixels; start++) {
    if (!foreground[start] || visited[start]) continue;
    const stats: BlobStats = {
      area: 0, minX: width, maxX: 0, minY: height, maxY: 0,
      weightedX: 0, weightedY: 0, weightSum: 0, meanDiff: 0, meanSatDiff: 0,
    };
    stack.length = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const index = stack.pop() as number;
      const x = index % width;
      const y = Math.floor(index / width);
      const satDiff = Math.abs((sat[index] as number) - (backgroundSat[index] as number));
      const diff = Math.abs((gray[index] as number) - (background[index] as number)) + 0.6 * satDiff;
      stats.meanSatDiff += satDiff;
      stats.area += 1;
      stats.minX = Math.min(stats.minX, x);
      stats.maxX = Math.max(stats.maxX, x);
      stats.minY = Math.min(stats.minY, y);
      stats.maxY = Math.max(stats.maxY, y);
      stats.weightedX += x * diff;
      stats.weightedY += y * diff;
      stats.weightSum += diff;
      stats.meanDiff += diff;
      // 4-connected neighbours.
      if (x > 0 && foreground[index - 1] && !visited[index - 1]) {
        visited[index - 1] = 1; stack.push(index - 1);
      }
      if (x < width - 1 && foreground[index + 1] && !visited[index + 1]) {
        visited[index + 1] = 1; stack.push(index + 1);
      }
      if (y > 0 && foreground[index - width] && !visited[index - width]) {
        visited[index - width] = 1; stack.push(index - width);
      }
      if (y < height - 1 && foreground[index + width] && !visited[index + width]) {
        visited[index + width] = 1; stack.push(index + width);
      }
    }
    const boxW = stats.maxX - stats.minX + 1;
    const boxH = stats.maxY - stats.minY + 1;
    if (stats.area < minArea || stats.area > maxArea) continue;
    if (Math.max(boxW, boxH) > maxDiamAnalysis * 2.4) continue;
    if (Math.min(boxW, boxH) < minDiamAnalysis * 0.45) continue;
    const aspect = Math.max(boxW, boxH) / Math.min(boxW, boxH);
    if (aspect > 3.0) continue;
    const fill = stats.area / (boxW * boxH);
    if (fill < 0.30) continue;
    const diameter = Math.sqrt((4 * stats.area) / Math.PI);
    const meanDiff = stats.meanDiff / stats.area;
    // Score: compactness, size near the expected range centre,
    // and contrast above the threshold.
    const sizeScore = Math.exp(-Math.abs(Math.log(diameter / idealDiam)));
    const contrastScore = Math.min(1, meanDiff / (threshold * 3));
    // Saturated compact blobs (a colored ball) rank above limb
    // fragments of similar size and grayscale contrast.
    const satScore = Math.min(1, (stats.meanSatDiff / stats.area) / 90);
    const score = Math.min(
      1,
      0.28 * fill + 0.28 * sizeScore + 0.24 * contrastScore + 0.28 * satScore + 0.05,
    );
    results.push({
      x: stats.weightSum > 0 ? stats.weightedX / stats.weightSum : (stats.minX + stats.maxX) / 2,
      y: stats.weightSum > 0 ? stats.weightedY / stats.weightSum : (stats.minY + stats.maxY) / 2,
      diameter,
      score,
    });
  }
  const ranked = results.sort((a, b) => b.score - a.score);
  return {
    candidates: ranked.slice(0, MAX_CANDIDATES_PER_FRAME),
    rawCount: ranked.length,
  };
}

/** Exclusion mask from normalized person boxes, slightly expanded. */
function exclusionMask(
  boxes: readonly Detection[] | undefined,
  width: number,
  height: number,
): Uint8Array | null {
  if (!boxes || boxes.length === 0) return null;
  const mask = new Uint8Array(width * height);
  for (const box of boxes) {
    // Wide margin: arms/hands just outside the YOLO box are the
    // main false-flight source on crowded courts. A ball touching
    // a player is lost for those frames; the parabola bridges it.
    const expandX = box.width * 0.22;
    const expandY = box.height * 0.10;
    const x1 = Math.max(0, Math.floor((box.x - box.width / 2 - expandX) * width));
    const x2 = Math.min(width - 1, Math.ceil((box.x + box.width / 2 + expandX) * width));
    const y1 = Math.max(0, Math.floor((box.y - box.height / 2 - expandY) * height));
    const y2 = Math.min(height - 1, Math.ceil((box.y + box.height / 2 + expandY) * height));
    for (let y = y1; y <= y2; y++) {
      mask.fill(1, y * width + x1, y * width + x2 + 1);
    }
  }
  return mask;
}

// --- Parabolic trajectory linking (deterministic RANSAC) ------------------

interface PxCandidate {
  time: number;
  /** Analysis-pixel coordinates. */
  x: number;
  y: number;
  diameter: number;
  score: number;
}

interface Parabola {
  /** x = vx * t + x0 ; y = a * t^2 + b * t + c (t relative to t0). */
  vx: number;
  x0: number;
  a: number;
  b: number;
  c: number;
  t0: number;
}

function solveLinear3(matrix: number[][], vector: number[]): number[] | null {
  const m = matrix.map((row, i) => [...row, vector[i] as number]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs((m[row] as number[])[col] as number) > Math.abs((m[pivot] as number[])[col] as number)) {
        pivot = row;
      }
    }
    if (Math.abs((m[pivot] as number[])[col] as number) < 1e-12) return null;
    [m[col], m[pivot]] = [m[pivot] as number[], m[col] as number[]];
    const divisor = (m[col] as number[])[col] as number;
    for (let j = col; j < 4; j++) (m[col] as number[])[j] = ((m[col] as number[])[j] as number) / divisor;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = (m[row] as number[])[col] as number;
      for (let j = col; j < 4; j++) {
        (m[row] as number[])[j] = ((m[row] as number[])[j] as number) - factor * ((m[col] as number[])[j] as number);
      }
    }
  }
  return m.map((row) => row[3] as number);
}

/** Least-squares parabola (x linear, y quadratic) through points. */
function fitParabola(points: readonly PxCandidate[]): Parabola | null {
  if (points.length < 3) return null;
  const t0 = (points[0] as PxCandidate).time;
  // x linear least squares.
  let st = 0, sx = 0, stt = 0, stx = 0;
  const n = points.length;
  for (const p of points) {
    const t = p.time - t0;
    st += t; sx += p.x; stt += t * t; stx += t * p.x;
  }
  const denom = n * stt - st * st;
  if (Math.abs(denom) < 1e-12) return null;
  const vx = (n * stx - st * sx) / denom;
  const x0 = (sx - vx * st) / n;
  // y quadratic least squares via normal equations.
  const sums = [0, 0, 0, 0, 0];
  const rhs = [0, 0, 0];
  for (const p of points) {
    const t = p.time - t0;
    const powers = [1, t, t * t, t ** 3, t ** 4];
    for (let i = 0; i < 5; i++) sums[i] = (sums[i] as number) + (powers[i] as number);
    rhs[0] = (rhs[0] as number) + p.y;
    rhs[1] = (rhs[1] as number) + t * p.y;
    rhs[2] = (rhs[2] as number) + t * t * p.y;
  }
  const solution = solveLinear3(
    [
      [sums[4] as number, sums[3] as number, sums[2] as number],
      [sums[3] as number, sums[2] as number, sums[1] as number],
      [sums[2] as number, sums[1] as number, sums[0] as number],
    ],
    [rhs[2] as number, rhs[1] as number, rhs[0] as number],
  );
  if (!solution) return null;
  const [a, b, c] = solution as [number, number, number];
  return { vx, x0, a, b, c, t0 };
}

function parabolaPoint(parabola: Parabola, time: number): { x: number; y: number } {
  const t = time - parabola.t0;
  return {
    x: parabola.vx * t + parabola.x0,
    y: parabola.a * t * t + parabola.b * t + parabola.c,
  };
}

/** Deterministic PRNG so runs are reproducible (mulberry32). */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

interface SegmentFit {
  parabola: Parabola;
  inliers: PxCandidate[];
  residualPx: number;
  score: number;
}

function collectInliers(
  parabola: Parabola,
  byFrame: readonly (readonly PxCandidate[])[],
  tolerancePx: number,
): { inliers: PxCandidate[]; residualPx: number; score: number } {
  const inliers: PxCandidate[] = [];
  for (const frameCandidatesList of byFrame) {
    if (frameCandidatesList.length === 0) continue;
    const time = (frameCandidatesList[0] as PxCandidate).time;
    const predicted = parabolaPoint(parabola, time);
    let best: PxCandidate | null = null;
    let bestDistance = Infinity;
    for (const candidate of frameCandidatesList) {
      const distance = Math.hypot(candidate.x - predicted.x, candidate.y - predicted.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    if (best && bestDistance <= tolerancePx) {
      inliers.push(best);
    }
  }
  inliers.sort((a, b) => a.time - b.time);
  // Keep only the best contiguous run. Extrapolating a parabola
  // over the whole interval eventually passes near unrelated
  // clutter (maintainer clip: the set flight 2.47-3.00 s picked
  // up a player blob at 3.20 s on the extrapolated arc, ruining
  // the residual). A real flight is contiguous in time and step
  // size; an out-of-frame gap splits it and the continuation
  // extraction rejoins the pieces.
  const runs: PxCandidate[][] = [];
  let run: PxCandidate[] = [];
  for (const candidate of inliers) {
    const prev = run[run.length - 1];
    if (prev && (candidate.time - prev.time > 0.30 ||
        Math.hypot(candidate.x - prev.x, candidate.y - prev.y) > tolerancePx * 4)) {
      runs.push(run);
      run = [];
    }
    run.push(candidate);
  }
  if (run.length > 0) runs.push(run);
  const bestRun = runs.sort((a, b) =>
    b.reduce((sum, c) => sum + 1 + c.score, 0) -
    a.reduce((sum, c) => sum + 1 + c.score, 0))[0] ?? [];
  const runResidual = bestRun.reduce((sum, c) => {
    const predicted = parabolaPoint(parabola, c.time);
    return sum + (c.x - predicted.x) ** 2 + (c.y - predicted.y) ** 2;
  }, 0);
  return {
    inliers: bestRun,
    residualPx: bestRun.length > 0 ? Math.sqrt(runResidual / bestRun.length) : Infinity,
    score: bestRun.reduce((sum, c) => {
      const predicted = parabolaPoint(parabola, c.time);
      const distance = Math.hypot(c.x - predicted.x, c.y - predicted.y);
      return sum + 1 + c.score - distance / (tolerancePx * 2);
    }, 0),
  };
}

interface SegmentSearchOptions {
  minSpan?: number;
  /**
   * Endpoints (analysis px) of already accepted flights. A
   * continuation segment (the flight after a touch) must start or
   * end near one of them in time and space: the ball leaves the
   * setter's hands where the previous flight arrived. This lets
   * continuation segments use fewer points without opening the
   * door to unrelated clutter parabolas elsewhere in the frame.
   */
  adjacentTo?: readonly {
    time: number; x: number; y: number; vx: number; vy: number;
    /** 'end' = flight arrival (continuation starts here),
     *  'start' = flight departure (continuation ends here). */
    side: 'start' | 'end';
  }[];
  /** Time ranges of accepted flights: no interleaved segments. */
  acceptedRanges?: readonly { start: number; end: number }[];
}

function findSegment(
  byFrame: readonly (readonly PxCandidate[])[],
  analysisWidth: number,
  tolerancePx: number,
  minSamples: number,
  search: SegmentSearchOptions = {},
): { fit: SegmentFit | null; nearMiss: BallNearMiss | null } {
  const all = byFrame.flat();
  if (all.length < minSamples) return { fit: null, nearMiss: null };
  const widthScale = analysisWidth / 854;
  // Court-scale gravity band (a = g/2 in analysis px/s^2): wide
  // view ~120, full court ~230, tight view ~500 at 854px.
  const minGravity = 45 * widthScale;
  const maxGravity = 950 * widthScale;
  const maxHorizontalSpeed = 3.2 * analysisWidth;
  const random = seededRandom(0x9e3779b9);
  const iterations = Math.min(24000, Math.max(600, all.length * 80));
  let best: SegmentFit | null = null;
  let nearMiss: (BallNearMiss & { rank: number }) | null = null;

  const consider = (seedParabola: Parabola | null): void => {
    if (!seedParabola) return;
    if (seedParabola.a < minGravity || seedParabola.a > maxGravity) return;
    if (Math.abs(seedParabola.vx) > maxHorizontalSpeed) return;
    let parabola = seedParabola;
    let { inliers, residualPx, score } = collectInliers(parabola, byFrame, tolerancePx);
    // Judge the flight by a refit on its inliers, not by the seed
    // triple: three jittered centroids extrapolate poorly, and the
    // maintainer clip's set flight (true refit residual ~3.5 px)
    // was rejected at 8.6 px against its seed parabola.
    if (inliers.length >= minSamples) {
      const refit = fitParabola(inliers);
      if (refit && refit.a >= minGravity && refit.a <= maxGravity &&
          Math.abs(refit.vx) <= maxHorizontalSpeed) {
        const recollected = collectInliers(refit, byFrame, tolerancePx);
        if (recollected.inliers.length >= minSamples) {
          parabola = refit;
          ({ inliers, residualPx, score } = recollected);
        }
      }
    }
    if (inliers.length < minSamples) return;
    const firstTime = (inliers[0] as PxCandidate).time;
    const lastTime = (inliers[inliers.length - 1] as PxCandidate).time;
    const span = lastTime - firstTime;
    if (span < (search.minSpan ?? 0.25)) return;
    // No interleaving: a continuation lives before or after an
    // accepted flight, never threaded through its time range —
    // interleaved segments are what drew the teleport zigzag.
    if (search.acceptedRanges?.some(
      (range) => firstTime < range.end - 0.08 && lastTime > range.start + 0.08,
    )) return;
    if (search.adjacentTo && search.adjacentTo.length > 0) {
      // Strict adjacency: touch gap <=0.45s, endpoint near the
      // anchor's velocity-extrapolated position, and the gap
      // displacement aligned with this segment's endpoint velocity
      // (direction continuity; a touch may reverse the ball, but
      // it cannot teleport it sideways).
      const first = inliers[0] as PxCandidate;
      const last = inliers[inliers.length - 1] as PxCandidate;
      const velocityAt = (time: number) => ({
        vx: parabola.vx,
        vy: 2 * parabola.a * (time - parabola.t0) + parabola.b,
      });
      const adjacent = search.adjacentTo.some((anchor) => {
        const end = anchor.side === 'end' ? first : last;
        const gap = anchor.side === 'end'
          ? end.time - anchor.time
          : anchor.time - end.time;
        // Re-entry after leaving the frame (ball exits at the top,
        // is touched, comes back redirected): an anchor near a
        // frame edge may resume after a longer occlusion gap.
        const nearEdge = anchor.x < 0.10 * analysisWidth ||
          anchor.x > 0.90 * analysisWidth || anchor.y < 0.12 * analysisWidth;
        if (gap < -0.08 || gap > (nearEdge ? 1.0 : 0.45)) return false;
        const predictedX = anchor.x + anchor.vx * gap * (anchor.side === 'end' ? 1 : -1);
        const predictedY = anchor.y + anchor.vy * gap * (anchor.side === 'end' ? 1 : -1);
        if (Math.hypot(end.x - predictedX, end.y - predictedY) > (nearEdge ? 0.24 : 0.14) * analysisWidth) return false;
        if (Math.hypot(end.x - anchor.x, end.y - anchor.y) > (nearEdge ? 0.38 : 0.22) * analysisWidth) return false;
        if (gap > 0.05) {
          const dispX = anchor.side === 'end' ? end.x - anchor.x : anchor.x - end.x;
          const dispY = anchor.side === 'end' ? end.y - anchor.y : anchor.y - end.y;
          const vel = velocityAt(end.time);
          const dispLen = Math.hypot(dispX, dispY);
          const velLen = Math.hypot(vel.vx, vel.vy);
          if (dispLen > 0.03 * analysisWidth && velLen > 1 &&
              (dispX * vel.vx + dispY * vel.vy) / (dispLen * velLen) < 0) return false;
        }
        return true;
      });
      if (!adjacent) return;
    }
    // Acceptance gates, recalibrated 2026-12-21 after the tightened
    // set rejected everything on the real loop (552 candidates, 0
    // flights): a real ball at 15 samples/s is occluded by players,
    // blurred (diameter wobbles), and its centroid jitters a few
    // pixels — density/residual/size/monotonicity each get slack,
    // while zigzag (monotonicity ~0) and floor creep (speed ~0)
    // still fail by a wide margin. Every gate is evaluated (no
    // early exit) so a rejected candidate can report all failures.
    const failures: BallGateFailure[] = [];
    const framesInSpan = byFrame.filter(
      (list) => list.length > 0 &&
        (list[0] as PxCandidate).time >= firstTime - 1e-9 &&
        (list[0] as PxCandidate).time <= lastTime + 1e-9,
    ).length;
    const density = framesInSpan > 0 ? inliers.length / framesInSpan : 1;
    if (density < 0.55) failures.push({ gate: 'density', value: density, threshold: 0.55 });
    const meanScore = inliers.reduce((sum, c) => sum + c.score, 0) / inliers.length;
    if (meanScore < 0.38) failures.push({ gate: 'blobScore', value: meanScore, threshold: 0.38 });
    const xs = inliers.map((c) => c.x);
    const ys = inliers.map((c) => c.y);
    const travel = Math.hypot(
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
    );
    const travelThreshold = Math.max(0.09 * analysisWidth, 4 * (inliers[0] as PxCandidate).diameter);
    if (travel < travelThreshold) {
      failures.push({ gate: 'travel', value: travel / analysisWidth, threshold: travelThreshold / analysisWidth });
    }
    const meanSpeed = travel / span / analysisWidth;
    if (meanSpeed < 0.08) failures.push({ gate: 'meanSpeed', value: meanSpeed, threshold: 0.08 });
    const diameters = inliers.map((c) => c.diameter).sort((x, y) => x - y);
    const medianDiameter = diameters[Math.floor(diameters.length / 2)] as number;
    const residualThreshold = Math.min(6.5 * (analysisWidth / 854), Math.max(3.5, 0.35 * medianDiameter));
    if (residualPx > residualThreshold) {
      failures.push({ gate: 'residual', value: residualPx, threshold: residualThreshold });
    }
    const spread = diameters.filter(
      (d) => d > medianDiameter * 0.55 && d < medianDiameter * 1.8,
    ).length / diameters.length;
    if (spread < 0.65) failures.push({ gate: 'sizeConstancy', value: spread, threshold: 0.555 });
    const stepSpeeds: number[] = [];
    let sameDirection = 0;
    let directionSteps = 0;
    for (let i = 1; i < inliers.length; i++) {
      const a = inliers[i - 1] as PxCandidate;
      const b = inliers[i] as PxCandidate;
      const dt = b.time - a.time;
      if (dt <= 0) continue;
      stepSpeeds.push(Math.hypot(b.x - a.x, b.y - a.y) / dt);
      if (Math.abs(parabola.vx) > 0.03 * analysisWidth && Math.abs(b.x - a.x) > 1) {
        directionSteps += 1;
        if (Math.sign(b.x - a.x) === Math.sign(parabola.vx)) sameDirection += 1;
      }
    }
    stepSpeeds.sort((x, y) => x - y);
    const medianSpeed = (stepSpeeds[Math.floor(stepSpeeds.length / 2)] ?? 0) / analysisWidth;
    if (medianSpeed < 0.07) failures.push({ gate: 'medianSpeed', value: medianSpeed, threshold: 0.07 });
    const monotonicity = directionSteps >= 4 ? sameDirection / directionSteps : 1;
    if (monotonicity < 0.8) {
      failures.push({ gate: 'monotonicity', value: monotonicity, threshold: 0.8 });
    }
    // No teleport steps inside a segment.
    const maxStepSpeed = stepSpeeds.length > 0
      ? Math.max(...stepSpeeds) / analysisWidth : 0;
    if (maxStepSpeed > BALL_MAX_STEP_SPEED_WIDTHS) {
      failures.push({ gate: 'stepSpeed', value: maxStepSpeed, threshold: BALL_MAX_STEP_SPEED_WIDTHS });
    }
    // Same confidence bar for primary and continuation segments.
    const fitQuality = Math.max(0, 1 - residualPx / tolerancePx);
    const meanConfidence = 0.55 * meanScore + 0.45 * fitQuality;
    if (meanConfidence < BALL_MIN_SEGMENT_CONFIDENCE) {
      failures.push({ gate: 'confidence', value: meanConfidence, threshold: BALL_MIN_SEGMENT_CONFIDENCE });
    }
    // Polyline sanity: a parabola does not cross itself and its
    // vertical direction turns at most once (apex).
    let crossings = 0;
    const orient = (a: PxCandidate, b: PxCandidate, c: PxCandidate) =>
      Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    for (let i = 0; i + 1 < inliers.length; i++) {
      for (let j = i + 2; j + 1 < inliers.length; j++) {
        const a = inliers[i] as PxCandidate, b = inliers[i + 1] as PxCandidate;
        const c = inliers[j] as PxCandidate, d = inliers[j + 1] as PxCandidate;
        if (orient(a, b, c) * orient(a, b, d) < 0 &&
            orient(c, d, a) * orient(c, d, b) < 0) crossings += 1;
      }
    }
    let yTurns = 0;
    let lastDySign = 0;
    for (let i = 1; i < inliers.length; i++) {
      const dy = (inliers[i] as PxCandidate).y - (inliers[i - 1] as PxCandidate).y;
      if (Math.abs(dy) < 2) continue;
      const sign = Math.sign(dy);
      if (lastDySign !== 0 && sign !== lastDySign) yTurns += 1;
      lastDySign = sign;
    }
    if (crossings > 0 || yTurns > 2) {
      failures.push({ gate: 'selfCrossing', value: crossings + Math.max(0, yTurns - 2), threshold: 0 });
    }
    if (failures.length > 0) {
      // Near miss: fewest failed gates, then most inliers. Only
      // candidates failing at most 3 gates are worth reporting —
      // anything worse is clutter, not a tuning signal.
      if (failures.length <= 3) {
        const rank = failures.length * 1000 - inliers.length;
        if (!nearMiss || rank < nearMiss.rank) {
          nearMiss = {
            points: inliers.length,
            durationSeconds: span,
            residualPx,
            failures,
            rank,
          };
        }
      }
      return;
    }
    // Direction sanity: a parabola arc is nearly time-symmetric,
    // so sparse clutter can form the same arc traversed in the
    // WRONG direction (maintainer 2026-12-21: flight drawn
    // left-to-right ending at the setter, real ball exited the
    // setter right-to-left). If the time-mirrored arc explains
    // the candidates clearly better, this candidate is the
    // mirrored false flight; the true direction is found on its
    // own triple. Also verify endpoint displacement agrees with
    // the fitted horizontal velocity sign vs timestamps.
    const displacementX =
      (inliers[inliers.length - 1] as PxCandidate).x - (inliers[0] as PxCandidate).x;
    if (Math.abs(parabola.vx) > 0.03 * analysisWidth &&
        Math.sign(displacementX) !== Math.sign(parabola.vx)) {
      return;
    }
    const tMid = (firstTime + lastTime) / 2 - parabola.t0;
    // Mirrored arc y'(t) = y(2*tMid - t), x'(t) = x(2*tMid - t)
    // expanded in t relative to parabola.t0.
    const mirrored: Parabola = {
      vx: -parabola.vx,
      x0: parabola.x0 + 2 * parabola.vx * tMid,
      a: parabola.a,
      b: -(4 * parabola.a * tMid + parabola.b),
      c: 4 * parabola.a * tMid * tMid + 2 * parabola.b * tMid + parabola.c,
      t0: parabola.t0,
    };
    const mirrorFit = collectInliers(mirrored, byFrame, tolerancePx);
    if (mirrorFit.inliers.length >= inliers.length + 2 &&
        mirrorFit.score > score * 1.2) {
      return;
    }
    const adjusted = score * (0.6 + 0.4 * spread);
    if (!best || adjusted > best.score) {
      best = { parabola, inliers, residualPx, score: adjusted };
    }
  };

  // Score-weighted triple sampling: pick 3 distinct frames, then a
  // candidate in each weighted by blob score^2, so saturated
  // compact blobs (the ball) seed far more triples than limb
  // fragments in dense clutter.
  const nonEmpty = byFrame.filter((list) => list.length > 0);
  const pickWeighted = (list: readonly PxCandidate[]): PxCandidate => {
    let total = 0;
    for (const c of list) total += c.score * c.score + 0.01;
    let roll = random() * total;
    for (const c of list) {
      roll -= c.score * c.score + 0.01;
      if (roll <= 0) return c;
    }
    return list[list.length - 1] as PxCandidate;
  };
  for (let i = 0; i < iterations; i++) {
    if (nonEmpty.length < 3) break;
    const framePicks = new Set<number>();
    while (framePicks.size < 3) framePicks.add(Math.floor(random() * nonEmpty.length));
    const triple = [...framePicks]
      .map((index) => pickWeighted(nonEmpty[index] as readonly PxCandidate[]))
      .sort((a, b) => a.time - b.time);
    if ((triple[2] as PxCandidate).time - (triple[0] as PxCandidate).time < 0.12) continue;
    consider(fitParabola(triple));
  }
  // Systematic local triples: a short flight after a touch (the
  // set from the setter's hands, ~0.5 s on the maintainer's clip)
  // is rarely seeded by global random triples, which prefer long
  // arcs spanning the touch and then fail the residual gate.
  // Seed every local window from the top candidates of three
  // frames a few samples apart; deterministic and bounded.
  for (const stride of [2, 3, 4]) {
    for (let i = 0; i + 2 * stride < nonEmpty.length; i++) {
      const lists = [i, i + stride, i + 2 * stride].map(
        (index) => (nonEmpty[index] as readonly PxCandidate[]).slice(0, 3),
      );
      if (((lists[2] as PxCandidate[])[0] as PxCandidate).time -
          ((lists[0] as PxCandidate[])[0] as PxCandidate).time < 0.12) continue;
      for (const a of lists[0] as PxCandidate[]) {
        for (const b of lists[1] as PxCandidate[]) {
          for (const c of lists[2] as PxCandidate[]) {
            consider(fitParabola([a, b, c]));
          }
        }
      }
    }
  }
  const stripRank = (miss: (BallNearMiss & { rank: number }) | null): BallNearMiss | null =>
    miss ? { points: miss.points, durationSeconds: miss.durationSeconds, residualPx: miss.residualPx, failures: miss.failures } : null;
  if (!best) return { fit: null, nearMiss: stripRank(nearMiss) };
  // Refit on inliers and recollect, twice: tightens the parabola
  // onto the measured points instead of the seed triple.
  let current: SegmentFit = best;
  for (let round = 0; round < 2; round++) {
    const refit = fitParabola(current.inliers);
    if (!refit || refit.a < minGravity || refit.a > maxGravity) break;
    const { inliers, residualPx, score } = collectInliers(refit, byFrame, tolerancePx);
    if (inliers.length < minSamples) break;
    current = { parabola: refit, inliers, residualPx, score };
  }
  return { fit: current, nearMiss: null };
}


/**
 * Split measured samples at occlusion/out-of-frame gaps and at
 * touch direction changes. Interpolating across either draws a
 * false dive line (maintainer 2026-12-21: ball exits at the top,
 * is touched and redirected, detector drew a plunge). Runs are
 * returned separately; no fill crosses a split.
 */
export function splitBallRuns(measured: readonly TrackSample[]): TrackSample[][] {
  if (measured.length < 2) return measured.length ? [[...measured]] : [];
  const dts = measured.slice(1).map((s, i) => s.time - (measured[i] as TrackSample).time)
    .filter((d) => d > 0).sort((a, b) => a - b);
  const medianDt = dts[Math.floor(dts.length / 2)] ?? 0.1;
  const gapLimit = Math.max(0.22, 2.5 * medianDt);
  const runs: TrackSample[][] = [];
  let run: TrackSample[] = [measured[0] as TrackSample];
  for (let i = 1; i < measured.length; i++) {
    const prev = measured[i - 1] as TrackSample;
    const cur = measured[i] as TrackSample;
    let split = cur.time - prev.time > gapLimit;
    if (!split && run.length >= 2) {
      const before = run[run.length - 2] as TrackSample;
      const v1 = { x: prev.point.x - before.point.x, y: prev.point.y - before.point.y };
      const v2 = { x: cur.point.x - prev.point.x, y: cur.point.y - prev.point.y };
      const l1 = Math.hypot(v1.x, v1.y), l2 = Math.hypot(v2.x, v2.y);
      // Touch: sharp direction change between sizeable steps.
      if (l1 > 0.02 && l2 > 0.02 &&
          (v1.x * v2.x + v1.y * v2.y) / (l1 * l2) < 0.35) split = true;
    }
    if (split) { runs.push(run); run = [cur]; } else run.push(cur);
  }
  runs.push(run);
  return runs;
}

/**
 * Run the motion ball detector over sampled frames. Frames may be
 * any size; analysis downscales to BALL_ANALYSIS_MAX_WIDTH. Returns
 * parabolic segments as editable-track samples (measured 'auto'
 * plus flagged 'interpolated' fill at the video frame rate) and
 * diagnostics the UI shows verbatim — zero candidates is a
 * reported result, never a silent empty track.
 */
export function detectBallMotion(
  frames: readonly MotionFrame[],
  videoFps: number,
  options: BallMotionOptions = {},
): BallMotionResult {
  const sensitivity = Math.min(1, Math.max(0, options.sensitivity ?? 0.5));
  const threshold = Math.round(40 - sensitivity * 30); // 40..10 gray levels
  const minBallPx = options.minBallPx ?? 6;
  const maxBallPx = options.maxBallPx ?? 42;
  const minSamples = options.minSamples ?? 6;
  const maxSegments = options.maxSegments ?? 6;

  const sorted = [...frames].sort((a, b) => a.time - b.time);
  if (sorted.length < 3) {
    return {
      segments: [],
      diagnostics: {
        frames: sorted.length, candidates: 0, candidatesBeforePrefilter: 0,
        candidatesPerFrame: 0, inliers: 0, analysisWidth: 0,
        analysisHeight: 0, nearMiss: null, rejectedSegments: [],
      },
    };
  }
  const scaled = sorted.map((frame) => ({
    time: frame.time,
    personBoxes: frame.personBoxes,
    ...downscaleRgba(frame.data, frame.width, frame.height),
  }));
  const analysisWidth = (scaled[0] as typeof scaled[number]).width;
  const analysisHeight = (scaled[0] as typeof scaled[number]).height;
  const scale = (scaled[0] as typeof scaled[number]).scale;
  const pixels = analysisWidth * analysisHeight;
  const channels = scaled.map((frame) => toGrayAndSat(frame.data, pixels));
  const background = medianBackground(channels.map((c) => c.gray), pixels);
  const backgroundSat = medianBackground(channels.map((c) => c.sat), pixels);
  const minDiamAnalysis = Math.max(2.5, minBallPx * scale);
  const maxDiamAnalysis = Math.max(minDiamAnalysis + 1, maxBallPx * scale);

  let candidatesBeforePrefilter = 0;
  let byFrame: PxCandidate[][] = scaled.map((frame, index) => {
    const excluded = exclusionMask(frame.personBoxes, analysisWidth, analysisHeight);
    const found = frameCandidates(
      (channels[index] as { gray: Uint8Array }).gray,
      background,
      (channels[index] as { sat: Uint8Array }).sat,
      backgroundSat,
      analysisWidth,
      analysisHeight,
      threshold,
      minDiamAnalysis,
      maxDiamAnalysis,
      excluded,
    );
    candidatesBeforePrefilter += found.rawCount;
    return found.candidates.map((candidate) => ({ time: frame.time, ...candidate }));
  });
  const candidateCount = byFrame.reduce((sum, list) => sum + list.length, 0);
  const tolerancePx = Math.max(7, maxDiamAnalysis * 0.55);

  // Multi-flight completion: extract the best flight first, then
  // keep extracting the flights after each touch (direction
  // change) up to maxSegments. Continuation segments may be
  // shorter (a quick set or a deflection has few measured points)
  // but must be adjacent in time/space to an accepted flight, so
  // lowering the point floor does not admit unrelated clutter.
  // Maintainer 2026-12-21: one flight to the setter's hands was
  // found (7 points, residual 4.7px, confidence 0.81) and the
  // rest of the rally was simply not drawn.
  const extracted: BallSegment[] = [];
  const anchors: {
    time: number; x: number; y: number; vx: number; vy: number;
    side: 'start' | 'end';
  }[] = [];
  const acceptedRanges: { start: number; end: number }[] = [];
  const rejectedSegments: BallRejectedSegment[] = [];
  let nearMiss: BallNearMiss | null = null;
  // Cap flights by quality, not just count: at most 4 segments,
  // each clearing the same residual/confidence bar (gates above).
  const segmentCap = Math.min(maxSegments, 4);
  for (let s = 0; s < segmentCap; s++) {
    const continuation = extracted.length > 0;
    const found = findSegment(
      byFrame,
      analysisWidth,
      tolerancePx,
      continuation ? Math.max(4, minSamples - 2) : minSamples,
      continuation
        ? { minSpan: 0.25, adjacentTo: anchors, acceptedRanges }
        : {},
    );
    const fit = found.fit;
    if (!fit) {
      if (extracted.length === 0) nearMiss = found.nearMiss;
      if (found.nearMiss) {
        rejectedSegments.push({
          points: found.nearMiss.points,
          durationSeconds: found.nearMiss.durationSeconds,
          residualPx: found.nearMiss.residualPx / scale,
          meanConfidence: 0,
          failures: found.nearMiss.failures.map((failure) =>
            failure.gate === 'residual'
              ? { ...failure, value: failure.value / scale, threshold: failure.threshold / scale }
              : failure),
        });
      }
      break;
    }
    const firstInlier = fit.inliers[0] as PxCandidate;
    const lastInlier = fit.inliers[fit.inliers.length - 1] as PxCandidate;
    const velocityAt = (time: number) => ({
      vx: fit.parabola.vx,
      vy: 2 * fit.parabola.a * (time - fit.parabola.t0) + fit.parabola.b,
    });
    anchors.push(
      { time: firstInlier.time, x: firstInlier.x, y: firstInlier.y,
        ...velocityAt(firstInlier.time), side: 'start' },
      { time: lastInlier.time, x: lastInlier.x, y: lastInlier.y,
        ...velocityAt(lastInlier.time), side: 'end' },
    );
    acceptedRanges.push({ start: firstInlier.time, end: lastInlier.time });
    const fitQuality = Math.max(0, 1 - fit.residualPx / tolerancePx);
    const measured: TrackSample[] = fit.inliers.map((candidate) => ({
      time: candidate.time,
      point: {
        x: Math.min(1, Math.max(0, candidate.x / analysisWidth)),
        y: Math.min(1, Math.max(0, candidate.y / analysisHeight)),
      },
      source: 'auto' as const,
      confidence: Math.min(0.97, Math.max(0.05, 0.55 * candidate.score + 0.45 * fitQuality)),
    }));
    for (const run of splitBallRuns(measured)) {
      if (run.length < 3) continue;
      extracted.push({
      samples: fillInterpolated(run, videoFps),
      residualPx: fit.residualPx / scale,
      gravityPx: fit.parabola.a / scale,
      meanConfidence:
        run.reduce((sum, sample) => sum + sample.confidence, 0) / run.length,
      measuredPoints: run.length,
      durationSeconds:
        run.length > 1
          ? (run[run.length - 1] as TrackSample).time -
            (run[0] as TrackSample).time
          : 0,
      });
    }
    const used = new Set(fit.inliers);
    byFrame = byFrame.map((list) => list.filter((candidate) => !used.has(candidate)));
  }
  const segments = extracted.sort(
    (a, b) => (a.samples[0]?.time ?? 0) - (b.samples[0]?.time ?? 0),
  );
  const totalInliers = segments.reduce(
    (sum, segment) => sum + segment.measuredPoints, 0,
  );
  return {
    segments,
    diagnostics: {
      frames: sorted.length,
      candidates: candidateCount,
      candidatesBeforePrefilter,
      candidatesPerFrame: sorted.length > 0 ? candidateCount / sorted.length : 0,
      inliers: totalInliers,
      analysisWidth,
      analysisHeight,
      nearMiss: nearMiss && segments.length === 0
        ? {
            ...nearMiss,
            residualPx: nearMiss.residualPx / scale,
            failures: nearMiss.failures.map((failure) =>
              failure.gate === 'residual'
                ? { ...failure, value: failure.value / scale, threshold: failure.threshold / scale }
                : failure,
            ),
          }
        : null,
      rejectedSegments,
    },
  };
}

/** Candidates only, for diagnostics/tests without trajectory linking. */
export function ballMotionCandidates(
  frames: readonly MotionFrame[],
  options: BallMotionOptions = {},
): BallCandidate[] {
  const sensitivity = Math.min(1, Math.max(0, options.sensitivity ?? 0.5));
  const threshold = Math.round(40 - sensitivity * 30);
  const sorted = [...frames].sort((a, b) => a.time - b.time);
  if (sorted.length < 3) return [];
  const scaled = sorted.map((frame) => ({
    time: frame.time,
    personBoxes: frame.personBoxes,
    ...downscaleRgba(frame.data, frame.width, frame.height),
  }));
  const analysisWidth = (scaled[0] as typeof scaled[number]).width;
  const analysisHeight = (scaled[0] as typeof scaled[number]).height;
  const scale = (scaled[0] as typeof scaled[number]).scale;
  const pixels = analysisWidth * analysisHeight;
  const channels = scaled.map((frame) => toGrayAndSat(frame.data, pixels));
  const background = medianBackground(channels.map((c) => c.gray), pixels);
  const backgroundSat = medianBackground(channels.map((c) => c.sat), pixels);
  const minDiamAnalysis = Math.max(2.5, (options.minBallPx ?? 6) * scale);
  const maxDiamAnalysis = Math.max(minDiamAnalysis + 1, (options.maxBallPx ?? 42) * scale);
  const out: BallCandidate[] = [];
  scaled.forEach((frame, index) => {
    const excluded = exclusionMask(frame.personBoxes, analysisWidth, analysisHeight);
    for (const candidate of frameCandidates(
      (channels[index] as { gray: Uint8Array }).gray, background,
      (channels[index] as { sat: Uint8Array }).sat, backgroundSat,
      analysisWidth, analysisHeight,
      threshold, minDiamAnalysis, maxDiamAnalysis, excluded,
    ).candidates) {
      out.push({
        time: frame.time,
        x: candidate.x / analysisWidth,
        y: candidate.y / analysisHeight,
        diameterPx: candidate.diameter / scale,
        score: candidate.score,
      });
    }
  });
  return out;
}

/**
 * Turn motion ball segments into editable Ball track(s): a rally
 * is one ball with several flights (touch = direction change), so
 * quality-passing, physically adjacent segments are stitched in
 * time order; anything else is dropped or split, never teleported. Gaps between segments are
 * filled with flagged low-confidence 'interpolated' samples (the
 * touch itself is rarely measured); per-segment diagnostics ride
 * along in flight.segments so the panel can list every flight.
 */
export function motionSegmentsToTracks(
  segments: readonly BallSegment[],
  nameFor: (index: number) => string,
): Track[] {
  if (segments.length === 0) return [];
  const ordered = [...segments].sort(
    (a, b) => (a.samples[0]?.time ?? 0) - (b.samples[0]?.time ?? 0),
  );
  // Quality + stitch validation (maintainer 2026-12-21 pink
  // zigzag): segments below the residual/confidence bar are
  // dropped, and a boundary that would teleport the ball (time
  // overlap, long gap, jump speed above the physical cap) starts
  // a separate track instead of drawing a line across the court.
  const jumpWidths = (a: TrackSample, b: TrackSample): number =>
    Math.hypot(b.point.x - a.point.x, (b.point.y - a.point.y) * (9 / 16));
  interface Piece { segment: BallSegment; samples: TrackSample[] }
  const groups: Piece[][] = [];
  let current: Piece[] = [];
  const flush = () => { if (current.length > 0) groups.push(current); current = []; };
  for (const segment of ordered) {
    if (segment.residualPx > BALL_MAX_RESIDUAL_PX ||
        segment.meanConfidence < BALL_MIN_SEGMENT_CONFIDENCE) continue;
    // Split a segment at any internal teleport step.
    const pieces: TrackSample[][] = [];
    let piece: TrackSample[] = [];
    let lastAuto: TrackSample | null = null;
    for (const sample of segment.samples) {
      if (sample.source === 'auto' && lastAuto) {
        const dt = sample.time - lastAuto.time;
        if (dt > 0 && jumpWidths(lastAuto, sample) / dt > BALL_MAX_STEP_SPEED_WIDTHS) {
          pieces.push(piece);
          piece = [];
        }
      }
      piece.push(sample);
      if (sample.source === 'auto') lastAuto = sample;
    }
    if (piece.length > 0) pieces.push(piece);
    for (const samples of pieces) {
      const measured = samples.filter((x) => x.source === 'auto');
      if (measured.length < 3) continue;
      const prevPiece = current[current.length - 1];
      const prevLast = prevPiece?.samples[prevPiece.samples.length - 1];
      const first = samples[0] as TrackSample;
      if (prevLast) {
        const gap = first.time - prevLast.time;
        const jump = jumpWidths(prevLast, first);
        const boundarySpeed = jump / Math.max(gap, 1 / 30);
        if (gap < -0.08 || gap > 0.30 || jump > 0.22 ||
            boundarySpeed > BALL_MAX_STEP_SPEED_WIDTHS) flush();
      }
      current.push({ segment, samples });
    }
  }
  flush();
  return groups.map((group, groupIndex) => {
    const samples: TrackSample[] = [];
    for (const piece of group) {
      const previous = samples[samples.length - 1];
      const first = piece.samples[0];
      if (previous && first && first.time > previous.time) {
        const gap = first.time - previous.time;
        if (gap <= 0.22) {
          const steps = Math.min(14, Math.max(1, Math.round(gap * 30)));
          for (let i = 1; i < steps; i++) {
            const ratio = i / steps;
            samples.push({
              time: previous.time + gap * ratio,
              point: {
                x: previous.point.x + (first.point.x - previous.point.x) * ratio,
                y: previous.point.y + (first.point.y - previous.point.y) * ratio,
              },
              source: 'interpolated',
              confidence: 0.1,
            });
          }
        }
      }
      for (const sample of piece.samples) {
        const last = samples[samples.length - 1];
        if (last && Math.abs(last.time - sample.time) < 1e-6) {
          if (sample.source === 'auto') samples[samples.length - 1] = sample;
          continue;
        }
        samples.push(sample);
      }
    }
    samples.sort((a, b) => a.time - b.time);
    const segs = [...new Set(group.map((piece) => piece.segment))];
    const measuredPoints = samples.filter((x) => x.source === 'auto').length;
    const weighted = (pick: (seg: BallSegment) => number): number => {
      const total = segs.reduce((sum, seg) => sum + seg.measuredPoints, 0);
      return total > 0
        ? segs.reduce((sum, seg) => sum + pick(seg) * seg.measuredPoints, 0) / total
        : 0;
    };
    const firstTime = samples[0]?.time ?? 0;
    const lastTime = samples[samples.length - 1]?.time ?? firstTime;
    return {
      id: newTrackId(),
      name: nameFor(groupIndex + 1),
      color: BALL_TRACK_COLORS[groupIndex % BALL_TRACK_COLORS.length] as string,
      visible: true,
      samples,
      kind: 'ball' as const,
      flight: {
        measuredPoints,
        durationSeconds: lastTime - firstTime,
        residualPx: weighted((seg) => seg.residualPx),
        meanConfidence: weighted((seg) => seg.meanConfidence),
        gravityPx: weighted((seg) => seg.gravityPx),
        segments: segs.map((seg) => ({
          measuredPoints: seg.measuredPoints,
          durationSeconds: seg.durationSeconds,
          residualPx: seg.residualPx,
          meanConfidence: seg.meanConfidence,
          gravityPx: seg.gravityPx,
        })),
      },
    };
  });
}
