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
  /** Maximum parabolic segments extracted (bounces/touches). */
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

export interface BallMotionResult {
  segments: BallSegment[];
  diagnostics: {
    frames: number;
    candidates: number;
    candidatesPerFrame: number;
    inliers: number;
    /** Analysis resolution actually used (frames are downscaled). */
    analysisWidth: number;
    analysisHeight: number;
  };
}

/** Analysis width cap: CPU bound, ball stays several pixels wide. */
// 768 (was 640): a clearly visible ~20px ball at 854px wide was
// shrinking to ~15px and aliasing under nearest-neighbour; 768
// keeps it ~18px for a bounded CPU cost (maintainer, 2026-12-21).
export const BALL_ANALYSIS_MAX_WIDTH = 768;
/** Frame cap for the median background (evenly sampled subset). */
const BACKGROUND_MAX_FRAMES = 31;
const MAX_CANDIDATES_PER_FRAME = 12;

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
): { x: number; y: number; diameter: number; score: number }[] {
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
  return results
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES_PER_FRAME);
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
  let residualSum = 0;
  let score = 0;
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
      residualSum += bestDistance * bestDistance;
      score += 1 + best.score - bestDistance / (tolerancePx * 2);
    }
  }
  return {
    inliers,
    residualPx: inliers.length > 0 ? Math.sqrt(residualSum / inliers.length) : Infinity,
    score,
  };
}

function findSegment(
  byFrame: readonly (readonly PxCandidate[])[],
  analysisWidth: number,
  tolerancePx: number,
  minSamples: number,
): SegmentFit | null {
  const all = byFrame.flat();
  if (all.length < minSamples) return null;
  // Plausible gravity in analysis px/s^2: court-scale scenes put
  // a = g/2 around 50-600; allow a wide, declared band and require
  // downward acceleration — limbs and heads rarely sustain it.
  const widthScale = analysisWidth / 854;
  // Court-scale band: at 854px a full-court view puts a=g/2 near
  // 230 px/s^2, a tight view near 500, a wide view near 120.
  // The old 15..1800 band let slow limb arcs and noise fits pass.
  const minGravity = 45 * widthScale;
  const maxGravity = 950 * widthScale;
  const maxHorizontalSpeed = 3.2 * analysisWidth;
  const random = seededRandom(0x9e3779b9);
  // Dense clutter (~10 candidates/frame on real video) makes an
  // all-ball triple rare: scale iterations with candidate count.
  const iterations = Math.min(24000, Math.max(600, all.length * 80));
  let best: SegmentFit | null = null;

  const consider = (parabola: Parabola | null): void => {
    if (!parabola) return;
    if (parabola.a < minGravity || parabola.a > maxGravity) return;
    if (Math.abs(parabola.vx) > maxHorizontalSpeed) return;
    const { inliers, residualPx, score } = collectInliers(parabola, byFrame, tolerancePx);
    if (inliers.length < minSamples) return;
    const span = (inliers[inliers.length - 1] as PxCandidate).time - (inliers[0] as PxCandidate).time;
    if (span < 0.25) return;
    // Density + blob quality gates: a real flight is seen on most
    // sampled frames with ball-like blobs; sparse chance alignments
    // of limb fragments are not.
    const firstTime = (inliers[0] as PxCandidate).time;
    const lastTime = (inliers[inliers.length - 1] as PxCandidate).time;
    const framesInSpan = byFrame.filter(
      (list) => list.length > 0 &&
        (list[0] as PxCandidate).time >= firstTime - 1e-9 &&
        (list[0] as PxCandidate).time <= lastTime + 1e-9,
    ).length;
    if (framesInSpan > 0 && inliers.length / framesInSpan < 0.7) return;
    const meanScore = inliers.reduce((sum, c) => sum + c.score, 0) / inliers.length;
    if (meanScore < 0.42) return;
    // A flight actually travels: reject near-stationary shallow
    // arcs (a head/arm blob drifting) whose total displacement is
    // a few ball diameters.
    const xs = inliers.map((c) => c.x);
    const ys = inliers.map((c) => c.y);
    const travel = Math.hypot(
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
    );
    if (travel < Math.max(0.09 * analysisWidth, 4 * (inliers[0] as PxCandidate).diameter)) return;
    // Mean speed gate: a flight crosses the frame; a drifting limb
    // blob does not sustain 8% of frame width per second.
    if (travel / span < 0.11 * analysisWidth) return;
    // Fit residual gate: chance alignments in dense clutter
    // (~10 candidates/frame on the maintainer's video) fit loosely;
    // a real ball sits on its parabola within a few pixels.
    const medianDiameter = [...inliers.map((c) => c.diameter)]
      .sort((x, y) => x - y)[Math.floor(inliers.length / 2)] as number;
    if (residualPx > Math.max(2.2, 0.25 * medianDiameter)) return;
    // Size constancy: a ball keeps its diameter; a limb blob does not.
    const diameters = inliers.map((c) => c.diameter).sort((x, y) => x - y);
    const median = diameters[Math.floor(diameters.length / 2)] as number;
    const spread = diameters.filter(
      (d) => d > median * 0.6 && d < median * 1.65,
    ).length / diameters.length;
    // Hard size-constancy gate (was only a score adjustment):
    // most inliers must keep a ball-like constant diameter.
    if (spread < 0.8) return;
    // Sustained airborne speed: median step speed, not just total
    // travel — a slow floor-level blob and an arm arc both fail.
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
    const medianSpeed = stepSpeeds[Math.floor(stepSpeeds.length / 2)] ?? 0;
    if (medianSpeed < 0.1 * analysisWidth) return;
    // Zigzag rejection: a flight's x is monotonic (gravity acts on
    // y only); a blob bouncing around a player reverses constantly.
    if (directionSteps >= 4 && sameDirection / directionSteps < 0.8) return;
    const adjusted = score * (0.6 + 0.4 * spread);
    if (!best || adjusted > best.score) {
      best = { parabola, inliers, residualPx, score: adjusted };
    }
  };

  for (let i = 0; i < iterations; i++) {
    const picks = new Set<number>();
    while (picks.size < 3) picks.add(Math.floor(random() * all.length));
    const triple = [...picks].map((index) => all[index] as PxCandidate)
      .sort((a, b) => a.time - b.time);
    const times = new Set(triple.map((p) => p.time));
    if (times.size < 3) continue;
    if ((triple[2] as PxCandidate).time - (triple[0] as PxCandidate).time < 0.12) continue;
    consider(fitParabola(triple));
  }
  if (!best) return null;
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
  return current;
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
  const maxSegments = options.maxSegments ?? 3;

  const sorted = [...frames].sort((a, b) => a.time - b.time);
  if (sorted.length < 3) {
    return {
      segments: [],
      diagnostics: {
        frames: sorted.length, candidates: 0, candidatesPerFrame: 0,
        inliers: 0, analysisWidth: 0, analysisHeight: 0,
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

  let byFrame: PxCandidate[][] = scaled.map((frame, index) => {
    const excluded = exclusionMask(frame.personBoxes, analysisWidth, analysisHeight);
    return frameCandidates(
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
    ).map((candidate) => ({ time: frame.time, ...candidate }));
  });
  const candidateCount = byFrame.reduce((sum, list) => sum + list.length, 0);
  const tolerancePx = Math.max(7, maxDiamAnalysis * 0.55);

  // Extract more candidate segments than kept, then rank by
  // quality: extraction order favors long segments, and on the
  // maintainer's loop three long false flights filled the cap
  // before the shorter true flight was even considered.
  const extracted: BallSegment[] = [];
  for (let s = 0; s < maxSegments + 3; s++) {
    const fit = findSegment(byFrame, analysisWidth, tolerancePx, minSamples);
    if (!fit) break;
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
    extracted.push({
      samples: fillInterpolated(measured, videoFps),
      residualPx: fit.residualPx / scale,
      gravityPx: fit.parabola.a / scale,
      meanConfidence:
        measured.reduce((sum, sample) => sum + sample.confidence, 0) / measured.length,
      measuredPoints: measured.length,
      durationSeconds:
        measured.length > 1
          ? (measured[measured.length - 1] as TrackSample).time -
            (measured[0] as TrackSample).time
          : 0,
    });
    // Remove this segment's inliers so the next bounce/touch can
    // be found as its own parabola.
    const used = new Set(fit.inliers);
    byFrame = byFrame.map((list) => list.filter((candidate) => !used.has(candidate)));
  }
  const quality = (segment: BallSegment): number =>
    segment.meanConfidence * (0.5 + 0.5 * Math.min(1, segment.measuredPoints / 18)) -
    Math.min(0.3, segment.residualPx / 40);
  const segments = extracted
    .sort((a, b) => quality(b) - quality(a))
    .slice(0, maxSegments)
    .sort((a, b) => ((a.samples[0]?.time ?? 0) - (b.samples[0]?.time ?? 0)));
  const totalInliers = segments.reduce(
    (sum, segment) => sum + segment.measuredPoints, 0,
  );
  return {
    segments,
    diagnostics: {
      frames: sorted.length,
      candidates: candidateCount,
      candidatesPerFrame: sorted.length > 0 ? candidateCount / sorted.length : 0,
      inliers: totalInliers,
      analysisWidth,
      analysisHeight,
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
    )) {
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

/** Turn motion ball segments into editable Kinetika tracks. */
export function motionSegmentsToTracks(
  segments: readonly BallSegment[],
  nameFor: (index: number) => string,
): Track[] {
  return segments.map((segment, i) => ({
    id: newTrackId(),
    name: nameFor(i + 1),
    // Ball-only palette, never shared with person tracks, so the
    // flight is identifiable at a glance among person trajectories.
    color: BALL_TRACK_COLORS[i % BALL_TRACK_COLORS.length] as string,
    visible: true,
    samples: segment.samples,
    kind: 'ball' as const,
    flight: {
      measuredPoints: segment.measuredPoints,
      durationSeconds: segment.durationSeconds,
      residualPx: segment.residualPx,
      meanConfidence: segment.meanConfidence,
      gravityPx: segment.gravityPx,
    },
  }));
}
