// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Semi-automatic point tracker, CPU-only, no dependencies.
 *
 * Classic techniques implemented independently (Kinovea is functional
 * inspiration only): multi-channel normalized cross-correlation
 * (luminance + two chroma channels, illumination invariant per channel),
 * multi-scale search, constant-velocity prediction with an alpha-beta
 * (steady-state Kalman) filter and optional gravity term for ball
 * flight, parabolic subpixel refinement, peak/second-peak confidence,
 * slow template adaptation anchored to the seed template, and
 * loss/re-acquisition with a widening search window instead of an
 * immediate stop.
 *
 * Behavior informed by studying Kinovea's tracker (GPL-2.0; Kinetika is
 * AGPL-3.0-or-later, and this is an independent reimplementation, not a
 * port): color normalized cross-correlation at native resolution, an
 * elliptical mask so background corners do not dominate, template
 * replacement only on "fair" matches (good matches keep the reference
 * to avoid drift, poor matches never update), parabolic subpixel
 * refinement, and continuing past a lost frame instead of stopping.
 * Kinetika adds velocity/gravity prediction, multi-scale search,
 * second-peak confidence and widening re-acquisition, which Kinovea's
 * fixed search window around the last point does not have.
 *
 * Honest limits: this is still template matching, not detection. A
 * small, fast, motion-blurred ball against a changing background can
 * be lost; confidence is reported so the user can correct the point
 * and re-run from there.
 */

import type { GrayImage } from './matcher';

export interface ColorFrame {
  width: number;
  height: number;
  /** Three planes: luminance Y, chroma Cb, chroma Cr (0..255). */
  channels: [Float32Array, Float32Array, Float32Array];
}

/** RGBA (canvas layout) to Y/Cb/Cr planes. */
export function rgbaToColorFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): ColorFrame {
  const y = new Float32Array(width * height);
  const cb = new Float32Array(width * height);
  const cr = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = rgba[i * 4] as number;
    const g = rgba[i * 4 + 1] as number;
    const b = rgba[i * 4 + 2] as number;
    y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    cb[i] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    cr[i] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  return { width, height, channels: [y, cb, cr] };
}

/** Adapt a grayscale frame (chroma planes flat: they add no signal). */
export function grayToColorFrame(gray: GrayImage): ColorFrame {
  const flat = new Float32Array(gray.width * gray.height).fill(128);
  return {
    width: gray.width,
    height: gray.height,
    channels: [gray.data, flat, new Float32Array(flat)],
  };
}

// Chroma carries almost as much weight as luminance: on the
// maintainer clip a yellow ball against green exit signs is a
// chroma signal first; luminance-heavy weights locked onto the
// static sign/net background instead of the moving ball.
const CHANNEL_WEIGHTS = [0.4, 0.3, 0.3] as const;

export interface MultiTemplate {
  size: number;
  /** Elliptical mask weights, row-major, 0 at corners. */
  mask: Float32Array;
  /** Per-channel mean-subtracted patches. */
  data: [Float32Array, Float32Array, Float32Array];
  norms: [number, number, number];
}

function extractPatch(
  frame: ColorFrame,
  cx: number,
  cy: number,
  size: number,
): MultiTemplate | null {
  const odd = size % 2 === 0 ? size + 1 : size;
  const half = Math.floor(odd / 2);
  const x0 = Math.round(cx) - half;
  const y0 = Math.round(cy) - half;
  if (x0 < 0 || y0 < 0 || x0 + odd > frame.width || y0 + odd > frame.height) {
    return null;
  }
  const data = CHANNEL_WEIGHTS.map((_, c) => {
    const plane = frame.channels[c] as Float32Array;
    const patch = new Float32Array(odd * odd);
    let sum = 0;
    for (let yy = 0; yy < odd; yy++) {
      for (let xx = 0; xx < odd; xx++) {
        const v = plane[(y0 + yy) * frame.width + (x0 + xx)] as number;
        patch[yy * odd + xx] = v;
        sum += v;
      }
    }
    const mean = sum / patch.length;
    // Elliptical mask: corners of the square patch are mostly
    // background and must not dominate the correlation.
    const halfSize = odd / 2;
    for (let yy = 0; yy < odd; yy++) {
      for (let xx = 0; xx < odd; xx++) {
        const dx = (xx + 0.5 - halfSize) / halfSize;
        const dy = (yy + 0.5 - halfSize) / halfSize;
        const r2 = dx * dx + dy * dy;
        const mask = r2 >= 1 ? 0 : Math.pow(1 - r2, 2.2);
        const i = yy * odd + xx;
        patch[i] = ((patch[i] as number) - mean) * mask;
      }
    }
    return patch;
  }) as MultiTemplate['data'];
  const norms = data.map((patch) => {
    let sq = 0;
    for (const v of patch) sq += v * v;
    return Math.sqrt(sq);
  }) as MultiTemplate['norms'];
  if ((norms[0] as number) < 1e-6) return null;
  const mask = new Float32Array(odd * odd);
  const halfSize = odd / 2;
  for (let yy = 0; yy < odd; yy++) {
    for (let xx = 0; xx < odd; xx++) {
      const dx = (xx + 0.5 - halfSize) / halfSize;
      const dy = (yy + 0.5 - halfSize) / halfSize;
      const r2 = dx * dx + dy * dy;
      mask[yy * odd + xx] = r2 >= 1 ? 0 : Math.pow(1 - r2, 2.2);
    }
  }
  return { size: odd, mask, data, norms };
}

export function extractMultiTemplate(
  frame: ColorFrame,
  cx: number,
  cy: number,
  size: number,
): MultiTemplate | null {
  return extractPatch(frame, cx, cy, size);
}

/** Bilinear-resample a template to a new odd size (scale search). */
function resampleTemplate(template: MultiTemplate, size: number): MultiTemplate {
  const odd = size % 2 === 0 ? size + 1 : Math.max(5, size);
  if (odd === template.size) return template;
  const data = template.data.map((patch) => {
    const out = new Float32Array(odd * odd);
    const ratio = template.size / odd;
    for (let y = 0; y < odd; y++) {
      for (let x = 0; x < odd; x++) {
        const sx = Math.min(template.size - 1, (x + 0.5) * ratio - 0.5);
        const sy = Math.min(template.size - 1, (y + 0.5) * ratio - 0.5);
        const x0 = Math.max(0, Math.floor(sx));
        const y0 = Math.max(0, Math.floor(sy));
        const x1 = Math.min(template.size - 1, x0 + 1);
        const y1 = Math.min(template.size - 1, y0 + 1);
        const fx = sx - x0;
        const fy = sy - y0;
        const v =
          (patch[y0 * template.size + x0] as number) * (1 - fx) * (1 - fy) +
          (patch[y0 * template.size + x1] as number) * fx * (1 - fy) +
          (patch[y1 * template.size + x0] as number) * (1 - fx) * fy +
          (patch[y1 * template.size + x1] as number) * fx * fy;
        out[y * odd + x] = v;
      }
    }
    const mean = out.reduce((a, b) => a + b, 0) / out.length;
    const halfSize = odd / 2;
    for (let yy = 0; yy < odd; yy++) {
      for (let xx = 0; xx < odd; xx++) {
        const dx = (xx + 0.5 - halfSize) / halfSize;
        const dy = (yy + 0.5 - halfSize) / halfSize;
        const r2 = dx * dx + dy * dy;
        const mask = r2 >= 1 ? 0 : Math.pow(1 - r2, 2.2);
        const i = yy * odd + xx;
        out[i] = ((out[i] as number) - mean) * mask;
      }
    }
    return out;
  }) as MultiTemplate['data'];
  const norms = data.map((patch) => {
    let sq = 0;
    for (const v of patch) sq += v * v;
    return Math.sqrt(sq);
  }) as MultiTemplate['norms'];
  const mask = new Float32Array(odd * odd);
  const halfSize = odd / 2;
  for (let yy = 0; yy < odd; yy++) {
    for (let xx = 0; xx < odd; xx++) {
      const dx = (xx + 0.5 - halfSize) / halfSize;
      const dy = (yy + 0.5 - halfSize) / halfSize;
      const r2 = dx * dx + dy * dy;
      mask[yy * odd + xx] = r2 >= 1 ? 0 : Math.pow(1 - r2, 2.2);
    }
  }
  return { size: odd, mask, data, norms };
}


export interface MultiMatch {
  x: number;
  y: number;
  /** Weighted multi-channel NCC, -1..1. */
  score: number;
  /** Best score outside the peak neighbourhood (ambiguity measure). */
  secondScore: number;
  /** Scale of the winning template relative to the seed size. */
  scale: number;
  /** 0..1: score tempered by peak distinctiveness. */
  confidence: number;
}

/**
 * Search `template` around (cx, cy) within `radius`, at several scales.
 * Coarse-to-fine: step 2 over the window, then step 1 around the best
 * coarse cells, keeping CPU bounded on large windows.
 */
export function matchMulti(
  frame: ColorFrame,
  template: MultiTemplate,
  cx: number,
  cy: number,
  radius: number,
  scales: readonly number[] = [0.8, 1, 1.25],
): MultiMatch | null {
  let best: MultiMatch | null = null;

  for (const scale of scales) {
    const tpl = resampleTemplate(template, Math.round(template.size * scale));
    const half = Math.floor(tpl.size / 2);
    const minCx = Math.max(half, Math.round(cx) - radius);
    const maxCx = Math.min(frame.width - half - 1, Math.round(cx) + radius);
    const minCy = Math.max(half, Math.round(cy) - radius);
    const maxCy = Math.min(frame.height - half - 1, Math.round(cy) + radius);
    if (minCx > maxCx || minCy > maxCy) continue;

    const templateSums = tpl.data.map((patch) => patch.reduce((a, b) => a + b, 0));
    // Precomputed support pixel offsets for the cross-correlation.
    const offsets: number[] = [];
    for (let yy = 0; yy < tpl.size; yy++) {
      for (let xx = 0; xx < tpl.size; xx++) {
        if ((tpl.mask[yy * tpl.size + xx] as number) > 0) {
          offsets.push(yy * frame.width + xx, yy * tpl.size + xx);
        }
      }
    }
    const scoreAt = (centerX: number, centerY: number): number => {
      const x0 = centerX - half;
      const y0 = centerY - half;
      const base = y0 * frame.width + x0;
      let total = 0;
      let weightUsed = 0;
      for (let c = 0; c < 3; c++) {
        const norm = tpl.norms[c] as number;
        if (norm < 1e-6) continue;
        const plane = frame.channels[c] as Float32Array;
        const patch = tpl.data[c] as Float32Array;
        let crossRaw = 0;
        let supportSum = 0;
        let supportSq = 0;
        for (let k = 0; k < offsets.length; k += 2) {
          const w = plane[base + (offsets[k] as number)] as number;
          crossRaw += (patch[offsets[k + 1] as number] as number) * w;
          supportSum += w;
          supportSq += w * w;
        }
        const supportCount = offsets.length / 2;
        const mean = supportSum / supportCount;
        const variance = supportSq - supportCount * mean * mean;
        if (variance <= 1e-6) continue;
        const cross = crossRaw - mean * (templateSums[c] as number);
        const w = CHANNEL_WEIGHTS[c] as number;
        total += w * (cross / (norm * Math.sqrt(variance)));
        weightUsed += w;
      }
      return weightUsed > 0 ? total / weightUsed : -1;
    };

    // Coarse pass (step 2 when the window is large), collecting cells
    // for the second-peak estimate.
    const step = radius > 120 ? 6 : radius > 60 ? 4 : radius > 44 ? 3 : radius > 20 ? 2 : 1;
    const cells: { x: number; y: number; score: number }[] = [];
    let coarseBest = { x: minCx, y: minCy, score: -Infinity };
    for (let y = minCy; y <= maxCy; y += step) {
      for (let x = minCx; x <= maxCx; x += step) {
        const score = scoreAt(x, y);
        cells.push({ x, y, score });
        if (score > coarseBest.score) coarseBest = { x, y, score };
      }
    }
    // Fine pass around the best coarse cells, not only the peak: a
    // ~10 px ball can sit between coarse samples (step 4) so its
    // cell ranks below background cells, yet its true peak wins.
    let bx = coarseBest.x;
    let by = coarseBest.y;
    let bs = coarseBest.score;
    if (step > 1) {
      const seeds = [...cells]
        .sort((a, b) => b.score - a.score)
        .filter((cell, index, all) =>
          all.slice(0, index).every(
            (other) => Math.max(Math.abs(other.x - cell.x), Math.abs(other.y - cell.y)) > step * 2,
          ))
        .slice(0, 6);
      for (const seedCell of seeds) {
        for (let y = Math.max(minCy, seedCell.y - step); y <= Math.min(maxCy, seedCell.y + step); y++) {
          for (let x = Math.max(minCx, seedCell.x - step); x <= Math.min(maxCx, seedCell.x + step); x++) {
            const score = scoreAt(x, y);
            if (score > bs) {
              bs = score;
              bx = x;
              by = y;
            }
          }
        }
      }
    }
    // Second peak: best cell at least one template away from the peak.
    let second = -1;
    for (const cell of cells) {
      if (Math.max(Math.abs(cell.x - bx), Math.abs(cell.y - by)) > tpl.size) {
        if (cell.score > second) second = cell.score;
      }
    }
    // Parabolic subpixel refinement.
    const refine = (m: number, c: number, p: number): number => {
      const denom = m - 2 * c + p;
      if (Math.abs(denom) < 1e-9) return 0;
      return Math.max(-1, Math.min(1, (0.5 * (m - p)) / denom));
    };
    const dx =
      bx > minCx && bx < maxCx ? refine(scoreAt(bx - 1, by), bs, scoreAt(bx + 1, by)) : 0;
    const dy =
      by > minCy && by < maxCy ? refine(scoreAt(bx, by - 1), bs, scoreAt(bx, by + 1)) : 0;
    const distinct = Math.max(0, Math.min(1, (bs - second) / 0.35));
    const confidence =
      Math.max(0, Math.min(1, bs)) * (0.55 + 0.45 * distinct);
    const candidate: MultiMatch = {
      x: bx + dx,
      y: by + dy,
      score: Math.max(-1, Math.min(1, bs)),
      secondScore: second,
      scale,
      confidence,
    };
    if (!best || candidate.score > best.score) best = candidate;
  }
  return best;
}

export interface TrackerState {
  x: number;
  y: number;
  /** Velocity, pixels per frame step. */
  vx: number;
  vy: number;
  template: MultiTemplate;
  /** Seed template, never adapted: drift anchor. */
  anchor: MultiTemplate;
  scale: number;
  lostFrames: number;
  /** Search uncertainty in pixels, grows while lost. */
  uncertainty: number;
}

export interface TrackerOptions {
  /** Base search radius in pixels around the prediction. */
  searchRadius: number;
  /** Minimum NCC score to accept a match. */
  threshold: number;
  /** Gravity in px/frame^2 added to vy prediction (ball flight). */
  gravity?: number;
  /** Frame steps between observations (direction included by caller
   *  through velocity sign; always positive here). */
  dt?: number;
  /** Frames to keep searching (widening) before giving up. */
  maxLostFrames?: number;
}

export type TrackerStatus = 'tracked' | 'lost' | 'reacquired' | 'gave-up';

export interface TrackerStep {
  state: TrackerState;
  status: TrackerStatus;
  /** Measured position (pixels) when tracked/reacquired, else null. */
  x: number | null;
  y: number | null;
  confidence: number;
  score: number;
  /** Best score away from the peak (ambiguity), -1 when no match. */
  secondScore: number;
  predictedX: number;
  predictedY: number;
  radiusUsed: number;
  /** Score actually required this step (re-acquisition is stricter
   *  than the configured threshold; report this, not the setting). */
  effectiveThreshold: number;
  /** Why the best match was refused, null when accepted. */
  rejectedBy: 'score' | 'gate' | null;
}


/**
 * Defaults at 854 px reference width, Kinovea-like: its tracker uses a
 * 100x100 search window and a 20x20 template. A 40 px radius loses a
 * fast ball between 30 fps frames before prediction can help.
 */
export const DEFAULT_SEARCH_RADIUS = 100;
export const DEFAULT_TEMPLATE_SIZE = 21;

/**
 * Cap an initial velocity estimated from two manual samples. Two clicks
 * a frame apart on a fast ball can imply an absurd velocity that throws
 * the first prediction outside the search window; cap the magnitude
 * (px per frame step at capture resolution) and ignore stale pairs.
 */
export function initialVelocity(
  seed: { time: number; x: number; y: number },
  neighbour: { time: number; x: number; y: number } | null,
  fps: number,
  frameWidth: number,
  frameHeight: number,
  frameStep: number,
  direction: 1 | -1,
): { vx: number; vy: number } {
  if (!neighbour || fps <= 0) return { vx: 0, vy: 0 };
  const dtFrames = Math.abs(seed.time - neighbour.time) * fps;
  if (dtFrames < 0.5 || dtFrames > 10) return { vx: 0, vy: 0 };
  let vx = (((seed.x - neighbour.x) * frameWidth) / dtFrames) * frameStep;
  let vy = (((seed.y - neighbour.y) * frameHeight) / dtFrames) * frameStep;
  if (direction === -1) {
    vx = -vx;
    vy = -vy;
  }
  const cap = 0.09 * frameWidth * frameStep;
  const speed = Math.hypot(vx, vy);
  if (speed > cap && speed > 0) {
    vx = (vx / speed) * cap;
    vy = (vy / speed) * cap;
  }
  return { vx, vy };
}

/**
 * Self-similarity of the seed template on its own frame. Healthy seeds
 * score well above the match threshold; a low value means the seed
 * sits on flat background or coordinates are mismatched (zoom mapping).
 */
export function seedSelfSimilarity(state: TrackerState, frame: ColorFrame): number {
  const match = matchMulti(frame, state.template, state.x, state.y, 2, [1]);
  return match?.score ?? -1;
}

export type AutoTrackStopReason = 'end' | 'interval-end' | 'lost' | 'cancelled' | 'capture-failed';

export function createTracker(
  frame: ColorFrame,
  x: number,
  y: number,
  templateSize: number,
  velocity: { vx: number; vy: number } = { vx: 0, vy: 0 },
): TrackerState | null {
  const template = extractMultiTemplate(frame, x, y, templateSize);
  if (!template) return null;
  return {
    x,
    y,
    vx: velocity.vx,
    vy: velocity.vy,
    template,
    anchor: template,
    scale: 1,
    lostFrames: 0,
    uncertainty: 6,
  };
}

function adaptTemplate(
  state: TrackerState,
  frame: ColorFrame,
  x: number,
  y: number,
  score: number,
  threshold: number,
  scale: number,
): MultiTemplate {
  void scale;
  // Fair-match update (the policy Kinovea's tracker uses, adopted
  // here): a good match keeps the reference template, avoiding drift;
  // a poor match never updates; only a fair match — appearance has
  // changed but the target is still found — updates the template.
  // Two extra guards against the template morphing onto a player:
  // the candidate must still resemble the seed anchor, and the new
  // patch is blended in slowly instead of replacing the template.
  const updateThreshold = 0.8;
  if (score > updateThreshold || score < threshold) return state.template;
  const anchorMatch = matchMulti(frame, state.anchor, x, y, 2, [1]);
  if (!anchorMatch || anchorMatch.score < threshold - 0.08) return state.template;
  const patch = extractPatch(frame, x, y, state.template.size);
  if (!patch) return state.template;
  const blend = 0.35;
  const data = state.template.data.map((old, c) => {
    const fresh = patch.data[c] as Float32Array;
    const out = new Float32Array(old.length);
    for (let i = 0; i < old.length; i++) {
      out[i] = (old[i] as number) * (1 - blend) + (fresh[i] as number) * blend;
    }
    return out;
  }) as MultiTemplate['data'];
  const norms = data.map((channel) => {
    let sq = 0;
    for (const v of channel) sq += v * v;
    return Math.sqrt(sq);
  }) as MultiTemplate['norms'];
  return { ...state.template, data, norms };
}

/** Advance the tracker by one observation. Pure: returns a new state. */
export function stepTracker(
  state: TrackerState,
  frame: ColorFrame,
  options: TrackerOptions,
): TrackerStep {
  const dt = options.dt ?? 1;
  const gravity = options.gravity ?? 0;
  const maxLost = options.maxLostFrames ?? 15;
  const predictedX = state.x + state.vx * dt;
  const predictedY = state.y + state.vy * dt + 0.5 * gravity * dt * dt;
  const speed = Math.hypot(state.vx, state.vy);
  // Prediction gate: search only around where velocity + gravity say
  // the target should be, not the whole configured radius. A global
  // peak search in a 100 px window happily teleports from the ball
  // above the net to a player's feet. The gate widens while lost so
  // re-acquisition still happens near the coasted prediction.
  const gateRadius = Math.min(
    options.searchRadius * (1 + 0.35 * state.lostFrames),
    Math.max(
      options.searchRadius * 0.30,
      state.template.size * 1.6,
      speed * dt * 0.55 + options.searchRadius * 0.18 + state.uncertainty,
    ) + state.lostFrames * options.searchRadius * 0.18,
  );
  const radius = Math.max(8, Math.round(gateRadius));
  const match = matchMulti(frame, state.template, predictedX, predictedY, radius);
  // Re-acquisition after loss demands a stronger score, otherwise
  // the widening window eventually hooks onto background clutter.
  const effectiveThreshold = options.threshold + (state.lostFrames > 0 ? 0.12 : 0);
  // Adaptive acceptance for small fast targets: a modest absolute
  // score with a clearly distinctive peak (well above the second
  // peak) is a real match even below the nominal threshold — a
  // 10 px ball inside a 21 px template rarely reaches 0.5.
  const distinctive =
    match !== null &&
    match.score >= Math.max(0.36, options.threshold - 0.14) &&
    match.score - match.secondScore >= 0.25 &&
    Math.hypot(match.x - predictedX, match.y - predictedY) <= gateRadius * 0.8;
  const scorePass =
    match !== null &&
    (match.score >= effectiveThreshold || (state.lostFrames === 0 && distinctive));
  // Motion gates, all hard: residual from the prediction, maximum
  // step from the last position, and maximum velocity change
  // (acceleration). A touch can break the acceleration gate; then
  // the tracker coasts and re-acquires instead of teleporting.
  const residual = match ? Math.hypot(match.x - predictedX, match.y - predictedY) : Infinity;
  const stepDistance = match ? Math.hypot(match.x - state.x, match.y - state.y) : Infinity;
  const maxStep =
    dt *
    Math.min(
      frame.width * 0.12,
      Math.max(frame.width * 0.055, speed * 1.7 + frame.width * 0.025),
    ) *
    (1 + state.lostFrames * 0.5);
  const velocityChange = match
    ? Math.hypot(
        (match.x - state.x) / dt - state.vx,
        (match.y - state.y) / dt - (state.vy + gravity * dt),
      )
    : Infinity;
  const maxVelocityChange =
    Math.max(frame.width * 0.04, speed * 1.1 + frame.width * 0.02) *
    1;
  const gatePass =
    match !== null &&
    residual <= gateRadius * (state.lostFrames > 0 ? 0.65 : 1) &&
    stepDistance <= maxStep &&
    velocityChange <= maxVelocityChange;
  const accepted = scorePass && gatePass;
  const rejectedBy: TrackerStep['rejectedBy'] = accepted
    ? null
    : match !== null && !gatePass && match.score >= options.threshold
      ? 'gate'
      : 'score';

  if (!match || !accepted) {
    const lostFrames = state.lostFrames + 1;
    const next: TrackerState = {
      ...state,
      // Coast on the prediction, damping velocity: the target may be
      // occluded, and re-acquisition searches around where it should be.
      x: predictedX,
      y: predictedY,
      vx: state.vx * 0.92,
      vy: (state.vy + gravity * dt) * 0.92,
      lostFrames,
      uncertainty: Math.min(90, state.uncertainty + 9),
    };
    return {
      state: next,
      status: lostFrames > maxLost ? 'gave-up' : 'lost',
      x: null,
      y: null,
      confidence: match?.confidence ?? 0,
      score: match?.score ?? -1,
      secondScore: match?.secondScore ?? -1,
      predictedX,
      predictedY,
      radiusUsed: radius,
      effectiveThreshold,
      rejectedBy,
    };
  }

  const wasLost = state.lostFrames > 0;
  // Alpha-beta filter: position trusts the measurement, velocity is
  // corrected by the residual (steady-state Kalman gains).
  const residualX = match.x - predictedX;
  const residualY = match.y - predictedY;
  const alpha = wasLost ? 1 : 0.85;
  const beta = wasLost ? 0.25 : 0.45;
  const nextX = predictedX + alpha * residualX;
  const nextY = predictedY + alpha * residualY;
  let nextVx = state.vx + (beta * residualX) / dt;
  let nextVy = state.vy + gravity * dt + (beta * residualY) / dt;
  const nextSpeed = Math.hypot(nextVx, nextVy);
  const speedCap = frame.width * 0.12;
  if (nextSpeed > speedCap) {
    nextVx = (nextVx / nextSpeed) * speedCap;
    nextVy = (nextVy / nextSpeed) * speedCap;
  }
  const next: TrackerState = {
    ...state,
    x: nextX,
    y: nextY,
    vx: nextVx,
    vy: nextVy,
    template: adaptTemplate(state, frame, match.x, match.y, match.score, options.threshold, match.scale),
    scale: match.scale,
    lostFrames: 0,
    uncertainty: Math.max(4, state.uncertainty * 0.55),
  };
  return {
    state: next,
    status: wasLost ? 'reacquired' : 'tracked',
    x: match.x,
    y: match.y,
    confidence: match.confidence,
    score: match.score,
    secondScore: match.secondScore,
    predictedX,
    predictedY,
    radiusUsed: radius,
    effectiveThreshold,
    rejectedBy,
  };
}

/**
 * Honest gap filling: linear samples between two measured points,
 * flagged by the caller as interpolated (low confidence).
 */
export function interpolateGap(
  from: { time: number; x: number; y: number },
  to: { time: number; x: number; y: number },
  times: readonly number[],
): { time: number; x: number; y: number }[] {
  const span = to.time - from.time;
  if (span <= 0) return [];
  return times
    .filter((time) => time > from.time && time < to.time)
    .map((time) => {
      const f = (time - from.time) / span;
      return {
        time,
        x: from.x + (to.x - from.x) * f,
        y: from.y + (to.y - from.y) * f,
      };
    });
}

/**
 * Passes needed to cover the chosen interval from the seed frame.
 * A seed clicked near the interval end (the maintainer's case: seed
 * at B) leaves almost nothing forward; tracking must also run
 * backward from the seed to A instead of reporting 0 samples.
 */
export function planSeedPasses(
  seedTime: number,
  interval: { start: number; end: number } | null,
  direction: 1 | -1,
): (1 | -1)[] {
  if (!interval) return [direction];
  const eps = 1e-6;
  const passes: (1 | -1)[] = [];
  if (seedTime < interval.end - eps) passes.push(1);
  if (seedTime > interval.start + eps) passes.push(-1);
  if (passes.length === 0) return [direction];
  // Requested direction first.
  return passes.sort((a, b) => (a === direction ? -1 : b === direction ? 1 : 0));
}

/**
 * Retry ladder when a run measures nothing: smaller template (less
 * background around a small ball) and a lower threshold. Only sizes
 * below the configured one are retried.
 */
export function adaptiveAttempts(
  templateSize: number,
  threshold: number,
): { templateSize: number; threshold: number }[] {
  const attempts = [{ templateSize, threshold }];
  for (const retry of [
    { templateSize: 13, threshold: 0.38 },
    { templateSize: 9, threshold: 0.32 },
  ]) {
    if (retry.templateSize < templateSize) attempts.push(retry);
  }
  return attempts;
}
