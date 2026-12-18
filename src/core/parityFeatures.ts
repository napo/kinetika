// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure core logic for Kinovea-parity features (composite layout, lens
 * distortion, camera-motion compensation, metronome, animated GIF export,
 * named workspaces, keyboard shortcuts, TRC / OpenPose import, audio
 * waveform peaks, capture triggers, circle tracking, image overlays and
 * aspect-ratio override).
 *
 * No DOM, React or Tauri here: every function is deterministic, CPU-only
 * and unit-testable. Parsers are defensive: untrusted input (files,
 * stored JSON) is validated, capped and sanitized instead of trusted.
 * Kinovea is functional inspiration only; this is an independent
 * implementation and copies no Kinovea code.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Largest even integer not above `value`, at least 2 (codec-friendly). */
function evenAtLeast2(value: number): number {
  const floored = Math.floor(value);
  const even = floored - (floored % 2);
  return Math.max(2, even);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

// ---------------------------------------------------------------------------
// 1. Composite (side-by-side) layout plan
// ---------------------------------------------------------------------------

export interface CompositeSize extends Size {
  /** Scaled size of the left video inside the composite. */
  left: Size;
  /** Scaled size of the right video inside the composite. */
  right: Size;
}

/**
 * Plan a side-by-side composite of two videos at a common height.
 * The common height is bounded by `maxHeight` and never upscales the
 * smaller video. All dimensions are even (H.264-friendly) and >= 2.
 */
export function compositeSize(a: Size, b: Size, maxHeight = 720): CompositeSize {
  const heightCap = clamp(maxHeight, 2, 8192);
  const aW = clamp(a?.width ?? 0, 2, 16384);
  const aH = clamp(a?.height ?? 0, 2, 16384);
  const bW = clamp(b?.width ?? 0, 2, 16384);
  const bH = clamp(b?.height ?? 0, 2, 16384);
  const height = evenAtLeast2(Math.min(heightCap, aH, bH));
  const left: Size = { width: evenAtLeast2((aW / aH) * height), height };
  const right: Size = { width: evenAtLeast2((bW / bH) * height), height };
  return { width: left.width + right.width, height, left, right };
}

// ---------------------------------------------------------------------------
// 2. Lens distortion (radial, normalized coordinates)
// ---------------------------------------------------------------------------

/**
 * Radial lens distortion in normalized frame coordinates (0..1).
 * `cx`/`cy` is the distortion centre, `k1`/`k2` the radial coefficients
 * of the model  distorted = centre + (ideal - centre) * (1 + k1 r^2 + k2 r^4)
 * where r is the distance from the centre in normalized units.
 * Negative k1 models barrel distortion, positive k1 pincushion.
 */
export interface LensDistortion {
  k1: number;
  k2: number;
  cx: number;
  cy: number;
  enabled: boolean;
}

export const DEFAULT_LENS_DISTORTION: LensDistortion = {
  k1: 0,
  k2: 0,
  cx: 0.5,
  cy: 0.5,
  enabled: false,
};

/** Clamp coefficients/centre to sane ranges; non-finite becomes default. */
export function normalizeLensDistortion(
  value: Partial<LensDistortion> | null | undefined,
): LensDistortion {
  return {
    k1: clamp(finiteOr(value?.k1, 0), -2, 2),
    k2: clamp(finiteOr(value?.k2, 0), -2, 2),
    cx: clamp(finiteOr(value?.cx, 0.5), -0.5, 1.5),
    cy: clamp(finiteOr(value?.cy, 0.5), -0.5, 1.5),
    enabled: value?.enabled === true,
  };
}

function radialFactor(dx: number, dy: number, lens: LensDistortion): number {
  const r2 = dx * dx + dy * dy;
  // Floor the factor so extreme coefficients cannot flip a point through
  // the centre or blow up the inverse iteration.
  return Math.max(0.05, 1 + lens.k1 * r2 + lens.k2 * r2 * r2);
}

/** Apply distortion: ideal (undistorted) point -> observed point. */
export function distortPoint(point: Point, lens: LensDistortion): Point {
  const model = normalizeLensDistortion(lens);
  if (!model.enabled || (model.k1 === 0 && model.k2 === 0)) {
    return { x: point.x, y: point.y };
  }
  const dx = point.x - model.cx;
  const dy = point.y - model.cy;
  const factor = radialFactor(dx, dy, model);
  return { x: model.cx + dx * factor, y: model.cy + dy * factor };
}

/**
 * Remove distortion: observed point -> ideal point. The radial model has
 * no closed-form inverse with k2, so iterate the fixed point
 * ideal = centre + (observed - centre) / factor(ideal), which converges
 * quickly for sane coefficients.
 */
export function undistortPoint(point: Point, lens: LensDistortion): Point {
  const model = normalizeLensDistortion(lens);
  if (!model.enabled || (model.k1 === 0 && model.k2 === 0)) {
    return { x: point.x, y: point.y };
  }
  const dx = point.x - model.cx;
  const dy = point.y - model.cy;
  let guessX = dx;
  let guessY = dy;
  for (let i = 0; i < 32; i++) {
    const factor = radialFactor(guessX, guessY, model);
    const nextX = dx / factor;
    const nextY = dy / factor;
    if (Math.abs(nextX - guessX) < 1e-12 && Math.abs(nextY - guessY) < 1e-12) {
      guessX = nextX;
      guessY = nextY;
      break;
    }
    guessX = nextX;
    guessY = nextY;
  }
  return { x: model.cx + guessX, y: model.cy + guessY };
}

export interface LensSample {
  /** Observed (distorted) normalized point. */
  distorted: Point;
  /** Known ideal (undistorted) normalized point. */
  ideal: Point;
}

/**
 * Estimate k1 (k2 fixed at 0) from distorted/ideal point pairs by a
 * least-squares search over k1 in [-1, 1]: ternary search on the sum of
 * squared reprojection errors. Returns 0 with no usable samples.
 */
export function fitLensK1(
  samples: readonly LensSample[],
  centre: Point = { x: 0.5, y: 0.5 },
): number {
  const usable = samples.filter(
    (s) =>
      Number.isFinite(s?.distorted?.x) &&
      Number.isFinite(s?.distorted?.y) &&
      Number.isFinite(s?.ideal?.x) &&
      Number.isFinite(s?.ideal?.y),
  );
  if (usable.length === 0) return 0;
  const cx = clamp(centre.x, -0.5, 1.5);
  const cy = clamp(centre.y, -0.5, 1.5);
  const error = (k1: number): number => {
    let sum = 0;
    for (const s of usable) {
      const projected = distortPoint(s.ideal, { k1, k2: 0, cx, cy, enabled: true });
      const ex = projected.x - s.distorted.x;
      const ey = projected.y - s.distorted.y;
      sum += ex * ex + ey * ey;
    }
    return sum;
  };
  return clamp(ternaryMinimize(error, -1, 1), -1, 1);
}

/**
 * Estimate k1 from points observed along a straight line (e.g. a field
 * line): the correct k1 makes the undistorted points collinear. The
 * residual is the sum of squared perpendicular distances to the
 * total-least-squares (PCA) line through the undistorted points.
 */
export function fitLensK1FromLine(
  points: readonly Point[],
  centre: Point = { x: 0.5, y: 0.5 },
): number {
  const usable = points.filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
  if (usable.length < 3) return 0;
  const cx = clamp(centre.x, -0.5, 1.5);
  const cy = clamp(centre.y, -0.5, 1.5);
  const error = (k1: number): number => {
    const corrected = usable.map((p) =>
      undistortPoint(p, { k1, k2: 0, cx, cy, enabled: true }),
    );
    return lineResidual(corrected);
  };
  return clamp(ternaryMinimize(error, -1, 1), -1, 1);
}

/** Sum of squared perpendicular distances to the PCA best-fit line. */
function lineResidual(points: Point[]): number {
  const n = points.length;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  // Smallest eigenvalue of the covariance matrix = residual variance sum.
  const trace = sxx + syy;
  const disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
  return Math.max(0, (trace - disc) / 2);
}

function ternaryMinimize(fn: (x: number) => number, lo: number, hi: number): number {
  for (let i = 0; i < 80; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (fn(m1) < fn(m2)) hi = m2;
    else lo = m1;
  }
  return (lo + hi) / 2;
}

// ---------------------------------------------------------------------------
// 3. Camera motion estimation / compensation
// ---------------------------------------------------------------------------

/**
 * Median translation between paired reference points (robust to a few
 * badly tracked references). Pairs are matched by index; extra points
 * in the longer array are ignored. Empty input yields {x: 0, y: 0}.
 */
export function estimateTranslation(
  refBefore: readonly Point[],
  refAfter: readonly Point[],
): Point {
  const n = Math.min(refBefore.length, refAfter.length);
  const dxs: number[] = [];
  const dys: number[] = [];
  for (let i = 0; i < n; i++) {
    const before = refBefore[i] as Point;
    const after = refAfter[i] as Point;
    if (
      Number.isFinite(before?.x) &&
      Number.isFinite(before?.y) &&
      Number.isFinite(after?.x) &&
      Number.isFinite(after?.y)
    ) {
      dxs.push(after.x - before.x);
      dys.push(after.y - before.y);
    }
  }
  return { x: median(dxs), y: median(dys) };
}

/** Affine transform: x' = a*x + b*y + c, y' = d*x + e*y + f. */
export interface AffineTransform {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY_AFFINE: AffineTransform = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 };

export function applyAffine(point: Point, transform: AffineTransform): Point {
  return {
    x: transform.a * point.x + transform.b * point.y + transform.c,
    y: transform.d * point.x + transform.e * point.y + transform.f,
  };
}

/**
 * Least-squares affine transform mapping refBefore onto refAfter
 * (translation + rotation/scale/shear, e.g. a panning/tilting camera).
 * Returns null with fewer than 3 pairs or a degenerate configuration.
 */
export function estimateAffine(
  refBefore: readonly Point[],
  refAfter: readonly Point[],
): AffineTransform | null {
  const n = Math.min(refBefore.length, refAfter.length);
  const before: Point[] = [];
  const after: Point[] = [];
  for (let i = 0; i < n; i++) {
    const p = refBefore[i] as Point;
    const q = refAfter[i] as Point;
    if (
      Number.isFinite(p?.x) &&
      Number.isFinite(p?.y) &&
      Number.isFinite(q?.x) &&
      Number.isFinite(q?.y)
    ) {
      before.push(p);
      after.push(q);
    }
  }
  if (before.length < 3) return null;
  // Normal equations for rows [x, y, 1]: solve M * [a,b,c]^T = vx and
  // M * [d,e,f]^T = vy with the same 3x3 Gram matrix M.
  let sxx = 0;
  let sxy = 0;
  let sx = 0;
  let syy = 0;
  let sy = 0;
  let vx0 = 0;
  let vx1 = 0;
  let vx2 = 0;
  let vy0 = 0;
  let vy1 = 0;
  let vy2 = 0;
  for (let i = 0; i < before.length; i++) {
    const p = before[i] as Point;
    const q = after[i] as Point;
    sxx += p.x * p.x;
    sxy += p.x * p.y;
    sx += p.x;
    syy += p.y * p.y;
    sy += p.y;
    vx0 += p.x * q.x;
    vx1 += p.y * q.x;
    vx2 += q.x;
    vy0 += p.x * q.y;
    vy1 += p.y * q.y;
    vy2 += q.y;
  }
  const m = [
    [sxx, sxy, sx],
    [sxy, syy, sy],
    [sx, sy, before.length],
  ];
  const rowX = solve3x3(m, [vx0, vx1, vx2]);
  const rowY = solve3x3(m, [vy0, vy1, vy2]);
  if (!rowX || !rowY) return null;
  return {
    a: rowX[0] as number,
    b: rowX[1] as number,
    c: rowX[2] as number,
    d: rowY[0] as number,
    e: rowY[1] as number,
    f: rowY[2] as number,
  };
}

function solve3x3(matrix: number[][], vector: number[]): number[] | null {
  const aug = matrix.map((row, i) => [...row, vector[i] as number]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(aug[row]?.[col] ?? 0) > Math.abs(aug[pivot]?.[col] ?? 0)) pivot = row;
    }
    if (Math.abs(aug[pivot]?.[col] ?? 0) < 1e-12) return null;
    const tmp = aug[col] as number[];
    aug[col] = aug[pivot] as number[];
    aug[pivot] = tmp;
    const pivotRow = aug[col] as number[];
    const divisor = pivotRow[col] as number;
    for (let j = col; j < 4; j++) pivotRow[j] = (pivotRow[j] as number) / divisor;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = aug[row]?.[col] ?? 0;
      if (factor === 0) continue;
      const target = aug[row] as number[];
      for (let j = col; j < 4; j++) {
        target[j] = (target[j] as number) - factor * (pivotRow[j] as number);
      }
    }
  }
  return [aug[0]?.[3] ?? 0, aug[1]?.[3] ?? 0, aug[2]?.[3] ?? 0];
}

/** Remove a camera-motion offset from a measured point. */
export function compensatePoint(point: Point, offset: Point): Point {
  return { x: point.x - offset.x, y: point.y - offset.y };
}

/**
 * Smooth a per-frame camera-offset series with a centred moving average
 * (window in frames, forced odd, edges use the available samples) so
 * compensation does not jitter with per-frame estimation noise.
 */
export function motionSeries(offsets: readonly Point[], window = 5): Point[] {
  const size = Math.max(1, Math.floor(clamp(window, 1, 999)));
  const half = Math.floor(size / 2);
  return offsets.map((_, index) => {
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (let i = index - half; i <= index + half; i++) {
      const p = offsets[i];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        sumX += p.x;
        sumY += p.y;
        count++;
      }
    }
    if (count === 0) return { x: 0, y: 0 };
    return { x: sumX / count, y: sumY / count };
  });
}

// ---------------------------------------------------------------------------
// 4. Metronome
// ---------------------------------------------------------------------------

function validBpm(bpm: number): number {
  return Number.isFinite(bpm) && bpm > 0 ? clamp(bpm, 1, 1000) : 0;
}

/** Position inside the current beat, 0 (on the beat) to <1. */
export function beatPhase(time: number, bpm: number, offset = 0): number {
  const rate = validBpm(bpm);
  if (rate === 0 || !Number.isFinite(time)) return 0;
  const beats = ((time - offset) * rate) / 60;
  return beats - Math.floor(beats);
}

/** Index of the beat containing `time` (beat 0 starts at `offset`). */
export function beatIndex(time: number, bpm: number, offset = 0): number {
  const rate = validBpm(bpm);
  if (rate === 0 || !Number.isFinite(time)) return 0;
  return Math.floor(((time - offset) * rate) / 60);
}

/** True when moving from prevTime to nowTime crosses a beat boundary. */
export function isBeatOnset(
  prevTime: number,
  nowTime: number,
  bpm: number,
  offset = 0,
): boolean {
  if (!Number.isFinite(prevTime) || !Number.isFinite(nowTime) || nowTime <= prevTime) {
    return false;
  }
  return beatIndex(nowTime, bpm, offset) > beatIndex(prevTime, bpm, offset);
}

/** Convert a frequency in Hz (beats per second) to beats per minute. */
export function bpmFromHz(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 0) return 0;
  return clamp(hz * 60, 0, 60000);
}

// ---------------------------------------------------------------------------
// 5. Animated GIF encoder (GIF89a, median-cut palette + LZW)
// ---------------------------------------------------------------------------

export interface GifFrame {
  width: number;
  height: number;
  /** RGBA pixels, row-major, length width*height*4. Alpha is blended
   *  over black (GIF transparency is not emitted). */
  pixels: Uint8ClampedArray;
}

export const MAX_GIF_FRAMES = 1000;
export const MAX_GIF_PIXELS_PER_FRAME = 16_777_216;

/**
 * Encode frames as an animated GIF89a. A single global palette is built
 * by median-cut quantization over a bounded sample of all frames
 * (at most `maxColors`, clamped to 2..256); pixel data is LZW-compressed
 * with the standard variable code size. All frames must share the first
 * frame's dimensions. Throws RangeError on invalid/oversized input.
 */
export function encodeGif(
  frames: readonly GifFrame[],
  delayCs = 10,
  maxColors = 256,
): Uint8Array {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new RangeError('encodeGif: at least one frame is required');
  }
  if (frames.length > MAX_GIF_FRAMES) {
    throw new RangeError(`encodeGif: at most ${MAX_GIF_FRAMES} frames`);
  }
  const first = frames[0] as GifFrame;
  const width = first?.width;
  const height = first?.height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 4096 ||
    height > 4096 ||
    width * height > MAX_GIF_PIXELS_PER_FRAME
  ) {
    throw new RangeError('encodeGif: invalid frame dimensions');
  }
  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) {
      throw new RangeError('encodeGif: all frames must share dimensions');
    }
    if (!frame.pixels || frame.pixels.length < width * height * 4) {
      throw new RangeError('encodeGif: pixel buffer too small');
    }
  }
  const delay = Math.round(clamp(finiteOr(delayCs, 10), 0, 65535));
  const colorLimit = Math.round(clamp(finiteOr(maxColors, 256), 2, 256));

  const palette = medianCutPalette(frames, colorLimit);
  const paletteSize = nextPowerOfTwo(Math.max(4, palette.length));
  const minCodeSize = Math.max(2, Math.ceil(Math.log2(paletteSize)));
  const indexCache = new Map<number, number>();
  const indexOf = (r: number, g: number, b: number): number => {
    const key = (r << 16) | (g << 8) | b;
    const cached = indexCache.get(key);
    if (cached !== undefined) return cached;
    let best = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < palette.length; i++) {
      const entry = palette[i] as [number, number, number];
      const dr = r - entry[0];
      const dg = g - entry[1];
      const db = b - entry[2];
      const distance = dr * dr + dg * dg + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
        if (distance === 0) break;
      }
    }
    indexCache.set(key, best);
    return best;
  };

  const bytes: number[] = [];
  const pushAscii = (text: string): void => {
    for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i));
  };
  const push16 = (value: number): void => {
    bytes.push(value & 0xff, (value >> 8) & 0xff);
  };

  pushAscii('GIF89a');
  push16(width);
  push16(height);
  // Global color table present, 8-bit color resolution, table size field.
  bytes.push(0x80 | 0x70 | (Math.log2(paletteSize) - 1), 0, 0);
  for (let i = 0; i < paletteSize; i++) {
    const entry = palette[i] ?? [0, 0, 0];
    bytes.push(entry[0], entry[1], entry[2]);
  }
  if (frames.length > 1) {
    // NETSCAPE2.0 looping extension, loop count 0 = forever.
    bytes.push(0x21, 0xff, 0x0b);
    pushAscii('NETSCAPE2.0');
    bytes.push(0x03, 0x01, 0x00, 0x00, 0x00);
  }
  for (const frame of frames) {
    // Graphic control extension: disposal 0, no transparency, delay.
    bytes.push(0x21, 0xf9, 0x04, 0x00);
    push16(delay);
    bytes.push(0x00, 0x00);
    // Image descriptor, full frame at origin, no local palette.
    bytes.push(0x2c);
    push16(0);
    push16(0);
    push16(width);
    push16(height);
    bytes.push(0x00);
    const indices = new Uint8Array(width * height);
    const pixels = frame.pixels;
    for (let i = 0; i < width * height; i++) {
      const alpha = (pixels[i * 4 + 3] as number) / 255;
      const r = Math.round((pixels[i * 4] as number) * alpha);
      const g = Math.round((pixels[i * 4 + 1] as number) * alpha);
      const b = Math.round((pixels[i * 4 + 2] as number) * alpha);
      indices[i] = indexOf(r, g, b);
    }
    bytes.push(minCodeSize);
    const compressed = gifLzw(indices, minCodeSize);
    for (let offset = 0; offset < compressed.length; offset += 255) {
      const chunk = compressed.subarray(offset, offset + 255);
      bytes.push(chunk.length);
      for (const byte of chunk) bytes.push(byte);
    }
    bytes.push(0x00); // block terminator
  }
  bytes.push(0x3b); // trailer
  return Uint8Array.from(bytes);
}

function nextPowerOfTwo(value: number): number {
  let result = 1;
  while (result < value) result *= 2;
  return result;
}

type Rgb = [number, number, number];

/** Median-cut palette from a bounded stride sample of every frame. */
function medianCutPalette(frames: readonly GifFrame[], maxColors: number): Rgb[] {
  const totalPixels = frames.reduce((sum, f) => sum + f.width * f.height, 0);
  const sampleBudget = 65536;
  const stride = Math.max(1, Math.floor(totalPixels / sampleBudget));
  const samples: Rgb[] = [];
  let seen = 0;
  for (const frame of frames) {
    const count = frame.width * frame.height;
    for (let i = 0; i < count; i++) {
      if (seen % stride === 0) {
        const alpha = (frame.pixels[i * 4 + 3] as number) / 255;
        samples.push([
          Math.round((frame.pixels[i * 4] as number) * alpha),
          Math.round((frame.pixels[i * 4 + 1] as number) * alpha),
          Math.round((frame.pixels[i * 4 + 2] as number) * alpha),
        ]);
      }
      seen++;
    }
  }
  if (samples.length === 0) return [[0, 0, 0]];

  interface Box {
    colors: Rgb[];
  }
  const channelRange = (box: Box): { channel: number; range: number } => {
    let bestChannel = 0;
    let bestRange = -1;
    for (let channel = 0; channel < 3; channel++) {
      let min = 255;
      let max = 0;
      for (const color of box.colors) {
        const v = color[channel] as number;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (max - min > bestRange) {
        bestRange = max - min;
        bestChannel = channel;
      }
    }
    return { channel: bestChannel, range: bestRange };
  };

  const boxes: Box[] = [{ colors: samples }];
  while (boxes.length < maxColors) {
    // Split the box with the widest channel range (and >1 color).
    let splitIndex = -1;
    let splitChannel = 0;
    let splitRange = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i] as Box;
      if (box.colors.length < 2) continue;
      const { channel, range } = channelRange(box);
      if (range > splitRange) {
        splitRange = range;
        splitIndex = i;
        splitChannel = channel;
      }
    }
    if (splitIndex < 0) break;
    const box = boxes[splitIndex] as Box;
    const sorted = [...box.colors].sort(
      (a, b) => (a[splitChannel] as number) - (b[splitChannel] as number),
    );
    const mid = Math.floor(sorted.length / 2);
    boxes.splice(
      splitIndex,
      1,
      { colors: sorted.slice(0, mid) },
      { colors: sorted.slice(mid) },
    );
  }
  return boxes.map((box) => {
    let r = 0;
    let g = 0;
    let b = 0;
    for (const color of box.colors) {
      r += color[0];
      g += color[1];
      b += color[2];
    }
    const n = Math.max(1, box.colors.length);
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)] as Rgb;
  });
}

/**
 * GIF LZW compression: clear code, variable code size growing from
 * minCodeSize+1 to 12 bits, dictionary reset (clear code) when full.
 */
function gifLzw(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const out: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  const emit = (code: number, codeSize: number): void => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuffer & 0xff);
      bitBuffer >>= 8;
      bitCount -= 8;
    }
  };

  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  let dictionary = new Map<number, number>();
  const reset = (): void => {
    dictionary = new Map<number, number>();
    nextCode = endCode + 1;
    codeSize = minCodeSize + 1;
  };

  emit(clearCode, codeSize);
  let prefix = indices[0] as number;
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i] as number;
    const key = (prefix << 8) | k;
    const existing = dictionary.get(key);
    if (existing !== undefined) {
      prefix = existing;
      continue;
    }
    emit(prefix, codeSize);
    if (nextCode < 4096) {
      dictionary.set(key, nextCode);
      nextCode++;
      // Grow the code size once the next assignable code no longer fits;
      // the decoder grows in lockstep (it is one dictionary entry behind).
      if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
    } else {
      emit(clearCode, codeSize);
      reset();
    }
    prefix = k;
  }
  emit(prefix, codeSize);
  emit(endCode, codeSize);
  if (bitCount > 0) out.push(bitBuffer & 0xff);
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------------------
// 6. Named workspaces
// ---------------------------------------------------------------------------

/**
 * A saved arrangement of the analysis UI. `mode`/`layout` are opaque
 * strings owned by the UI layer (e.g. mode "observe", layout "side");
 * the core only validates shape and bounds. `measureSections` holds the
 * ids of the measurement sections visible in this workspace.
 */
export interface NamedWorkspace {
  id: string;
  name: string;
  mode: string;
  layout: string;
  focusMode: boolean;
  measureSections?: string[];
  createdAt: number;
}

export const MAX_WORKSPACES = 50;
export const MAX_WORKSPACE_NAME_LENGTH = 64;

function sanitizeWorkspace(value: unknown): NamedWorkspace | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim().slice(0, 128) : '';
  const name =
    typeof record.name === 'string'
      ? record.name.trim().slice(0, MAX_WORKSPACE_NAME_LENGTH)
      : '';
  if (!id || !name) return null;
  const mode =
    typeof record.mode === 'string' && record.mode.trim()
      ? record.mode.trim().slice(0, 32)
      : 'observe';
  const layout =
    typeof record.layout === 'string' && record.layout.trim()
      ? record.layout.trim().slice(0, 32)
      : 'single';
  const workspace: NamedWorkspace = {
    id,
    name,
    mode,
    layout,
    focusMode: record.focusMode === true,
    createdAt: Math.max(0, finiteOr(record.createdAt, 0)),
  };
  if (Array.isArray(record.measureSections)) {
    workspace.measureSections = record.measureSections
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim().slice(0, 64))
      .filter((entry) => entry.length > 0)
      .slice(0, 64);
  }
  return workspace;
}

/**
 * Parse workspaces from stored JSON (array, or `{workspaces: [...]}`).
 * Invalid entries are dropped, ids de-duplicated (first wins) and the
 * list capped at MAX_WORKSPACES. Never throws.
 */
export function parseWorkspaces(value: unknown): NamedWorkspace[] {
  let list: unknown = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (list && typeof list === 'object' && !Array.isArray(list)) {
    list = (list as Record<string, unknown>).workspaces;
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const result: NamedWorkspace[] = [];
  for (const entry of list) {
    const workspace = sanitizeWorkspace(entry);
    if (!workspace || seen.has(workspace.id)) continue;
    seen.add(workspace.id);
    result.push(workspace);
    if (result.length >= MAX_WORKSPACES) break;
  }
  return result;
}

/**
 * Insert or replace (same id) a workspace, returning a new list.
 * Invalid workspaces leave the list unchanged; when the cap is reached
 * the oldest entry (smallest createdAt, earliest in list on ties) is
 * dropped to make room.
 */
export function upsertWorkspace(
  list: readonly NamedWorkspace[],
  workspace: NamedWorkspace,
): NamedWorkspace[] {
  const clean = sanitizeWorkspace(workspace);
  const current = parseWorkspaces([...list]);
  if (!clean) return current;
  const existingIndex = current.findIndex((entry) => entry.id === clean.id);
  if (existingIndex >= 0) {
    current[existingIndex] = clean;
    return current;
  }
  current.push(clean);
  while (current.length > MAX_WORKSPACES) {
    let oldestIndex = 0;
    for (let i = 1; i < current.length; i++) {
      if ((current[i] as NamedWorkspace).createdAt < (current[oldestIndex] as NamedWorkspace).createdAt) {
        oldestIndex = i;
      }
    }
    current.splice(oldestIndex, 1);
  }
  return current;
}

/** Remove a workspace by id, returning a new list. */
export function removeWorkspace(
  list: readonly NamedWorkspace[],
  id: string,
): NamedWorkspace[] {
  return parseWorkspaces([...list]).filter((entry) => entry.id !== id);
}

// ---------------------------------------------------------------------------
// 7. Keyboard shortcuts
// ---------------------------------------------------------------------------

export type ShortcutAction =
  | 'play'
  | 'stepForward'
  | 'stepBack'
  | 'stepForwardSecond'
  | 'stepBackSecond'
  | 'loopIn'
  | 'loopOut'
  | 'loopToggle'
  | 'keyframe'
  | 'previousKeyframe'
  | 'nextKeyframe'
  | 'focus'
  | 'palette'
  | 'screenshot'
  | 'resetZoom'
  | 'zoomIn'
  | 'zoomOut'
  | 'toggleAnnotations';

export type ShortcutMap = Record<ShortcutAction, string>;

export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = [
  'play',
  'stepForward',
  'stepBack',
  'stepForwardSecond',
  'stepBackSecond',
  'loopIn',
  'loopOut',
  'loopToggle',
  'keyframe',
  'previousKeyframe',
  'nextKeyframe',
  'focus',
  'palette',
  'screenshot',
  'resetZoom',
  'zoomIn',
  'zoomOut',
  'toggleAnnotations',
];

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  play: 'Space',
  stepForward: 'ArrowRight',
  stepBack: 'ArrowLeft',
  stepForwardSecond: '.',
  stepBackSecond: ',',
  loopIn: 'i',
  loopOut: 'o',
  loopToggle: 'l',
  keyframe: 'k',
  previousKeyframe: '[',
  nextKeyframe: ']',
  focus: 'f',
  palette: 'ctrl+k',
  screenshot: 's',
  resetZoom: '0',
  zoomIn: '+',
  zoomOut: '-',
  toggleAnnotations: 'a',
};

const SPECIAL_KEYS: Record<string, string> = {
  ' ': 'Space',
  space: 'Space',
  spacebar: 'Space',
  arrowright: 'ArrowRight',
  arrowleft: 'ArrowLeft',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  escape: 'Escape',
  esc: 'Escape',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
};

/**
 * Canonical form of a shortcut key: modifiers in ctrl/alt/shift/meta
 * order, single characters lowercased, named keys in canonical case
 * (e.g. "Shift+Ctrl+K" -> "ctrl+shift+k", " " -> "Space").
 * Returns '' for empty/unusable input.
 */
export function normalizeShortcutKey(key: string): string {
  if (typeof key !== 'string') return '';
  if (key === ' ') return 'Space';
  const trimmed = key.trim();
  if (!trimmed) return '';
  const parts = trimmed.split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  const modifiers = new Set<string>();
  let main = '';
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') modifiers.add('ctrl');
    else if (lower === 'alt' || lower === 'option') modifiers.add('alt');
    else if (lower === 'shift') modifiers.add('shift');
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'super') {
      modifiers.add('meta');
    } else {
      main = SPECIAL_KEYS[lower] ?? (part.length === 1 ? lower : part);
    }
  }
  if (!main) return '';
  const ordered = ['ctrl', 'alt', 'shift', 'meta'].filter((m) => modifiers.has(m));
  return [...ordered, main].join('+');
}

/** All keys bound to more than one action (empty bindings ignored). */
export function shortcutConflicts(
  map: Partial<ShortcutMap>,
): { key: string; actions: ShortcutAction[] }[] {
  const byKey = new Map<string, ShortcutAction[]>();
  for (const action of SHORTCUT_ACTIONS) {
    const raw = map[action];
    if (typeof raw !== 'string') continue;
    const key = normalizeShortcutKey(raw);
    if (!key) continue;
    const actions = byKey.get(key) ?? [];
    actions.push(action);
    byKey.set(key, actions);
  }
  return [...byKey.entries()]
    .filter(([, actions]) => actions.length > 1)
    .map(([key, actions]) => ({ key, actions }));
}

export interface RemapResult {
  map: ShortcutMap;
  /** Action already using the requested key, when the remap is refused. */
  conflict?: ShortcutAction;
}

/**
 * Rebind an action. If another action already uses the (normalized)
 * key, the map is returned unchanged with `conflict` set. An empty key
 * unbinds the action.
 */
export function remapShortcut(
  map: ShortcutMap,
  action: ShortcutAction,
  key: string,
): RemapResult {
  const normalized = normalizeShortcutKey(key);
  const next: ShortcutMap = { ...DEFAULT_SHORTCUTS, ...map };
  if (normalized) {
    for (const other of SHORTCUT_ACTIONS) {
      if (other === action) continue;
      if (normalizeShortcutKey(next[other]) === normalized) {
        return { map: next, conflict: other };
      }
    }
  }
  next[action] = normalized;
  return { map: next };
}

/**
 * Parse a stored shortcut map defensively: unknown actions and invalid
 * keys are ignored, missing actions fall back to defaults, and a key
 * that would conflict with an already-assigned binding is skipped.
 */
export function parseShortcuts(value: unknown): ShortcutMap {
  let record: Record<string, unknown> = {};
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    record = parsed as Record<string, unknown>;
  }
  const result: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  const used = new Map<string, ShortcutAction>();
  // First pass: explicit bindings, in canonical action order.
  const explicit = new Set<ShortcutAction>();
  for (const action of SHORTCUT_ACTIONS) {
    const raw = record[action];
    if (typeof raw !== 'string' || raw.length > 32) continue;
    const key = normalizeShortcutKey(raw);
    if (raw.trim() === '') {
      result[action] = '';
      explicit.add(action);
      continue;
    }
    if (!key || used.has(key)) continue;
    result[action] = key;
    used.set(key, action);
    explicit.add(action);
  }
  // Second pass: defaults for the rest, unless they now conflict, in
  // which case the action is left unbound rather than double-bound.
  for (const action of SHORTCUT_ACTIONS) {
    if (explicit.has(action)) continue;
    const key = normalizeShortcutKey(DEFAULT_SHORTCUTS[action]);
    if (used.has(key)) {
      result[action] = '';
    } else {
      result[action] = DEFAULT_SHORTCUTS[action];
      used.set(key, action);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 8. TRC import (motion-capture marker trajectories)
// ---------------------------------------------------------------------------

export interface TrcSample {
  time: number;
  /** Raw coordinates in the file's units (caller normalizes). */
  x: number;
  y: number;
}

export interface TrcTrack {
  name: string;
  samples: TrcSample[];
}

export interface TrcData {
  /** DataRate header value (samples per second), 0 when absent. */
  rate: number;
  cameraRate: number;
  numFrames: number;
  /** Units header value, e.g. "mm"; '' when absent. */
  units: string;
  origDataRate: number;
  origDataStartFrame: number;
  markers: string[];
  tracks: TrcTrack[];
}

function splitTrcLine(line: string): string[] {
  // Tab-separated rows preserve empty (missing) cells; fall back to
  // whitespace splitting for space-separated variants.
  if (line.includes('\t')) return line.split('\t').map((cell) => cell.trim());
  return line.trim().split(/\s+/).filter(Boolean);
}

function parseTrcNumber(cell: string | undefined): number | null {
  if (cell === undefined || cell === '') return null;
  const value = Number(cell);
  return Number.isFinite(value) ? value : null;
}

/**
 * Parse a TRC file (the tab-delimited marker format exported by motion
 * capture systems). Header metadata, marker names and per-marker X/Y
 * samples are extracted; a third (Z) coordinate per marker, when
 * present, is skipped. Rows with missing/non-numeric X or Y for a
 * marker simply omit that marker's sample. Coordinates stay raw, in
 * the file's units. Malformed input yields empty tracks, never throws.
 */
export function parseTrc(text: string): TrcData {
  const result: TrcData = {
    rate: 0,
    cameraRate: 0,
    numFrames: 0,
    units: '',
    origDataRate: 0,
    origDataStartFrame: 0,
    markers: [],
    tracks: [],
  };
  if (typeof text !== 'string' || !text.trim()) return result;
  const lines = text.split(/\r\n|\r|\n/);

  // Header: a keys line (DataRate, CameraRate, ...) followed by values.
  for (let i = 0; i + 1 < lines.length; i++) {
    const keys = splitTrcLine(lines[i] as string);
    if (!keys.some((key) => key.toLowerCase() === 'datarate')) continue;
    const values = splitTrcLine(lines[i + 1] as string);
    keys.forEach((key, index) => {
      const raw = values[index];
      const numeric = parseTrcNumber(raw) ?? 0;
      switch (key.toLowerCase()) {
        case 'datarate':
          result.rate = numeric;
          break;
        case 'camerarate':
          result.cameraRate = numeric;
          break;
        case 'numframes':
          result.numFrames = numeric;
          break;
        case 'units':
          result.units = raw ?? '';
          break;
        case 'origdatarate':
          result.origDataRate = numeric;
          break;
        case 'origdatastartframe':
          result.origDataStartFrame = numeric;
          break;
        default:
          break;
      }
    });
    break;
  }

  const frameLineIndex = lines.findIndex((line) =>
    /^frame#?/i.test(line.trim()),
  );
  if (frameLineIndex < 0) return result;
  const markerCells = splitTrcLine(lines[frameLineIndex] as string).slice(2);
  result.markers = markerCells.filter((name) => name.length > 0);
  if (result.markers.length === 0) return result;
  result.tracks = result.markers.map((name) => ({ name, samples: [] }));

  // Optional coordinate-label line ("X1 Y1 Z1 X2 ...") tells the stride.
  let dataStart = frameLineIndex + 1;
  let stride = 0;
  const labelLine = lines[dataStart] ?? '';
  if (/(^|\s|\t)X1(\s|\t|$)/i.test(labelLine)) {
    const labels = splitTrcLine(labelLine).slice(2).filter(Boolean);
    if (labels.length >= result.markers.length) {
      stride = Math.round(labels.length / result.markers.length);
    }
    dataStart++;
  }

  for (let i = dataStart; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!line.trim()) continue;
    const cells = splitTrcLine(line);
    if (cells.length < 3) continue;
    const time = parseTrcNumber(cells[1]);
    if (time === null) continue;
    const coords = cells.slice(2);
    if (stride === 0) {
      // Infer coordinates per marker from the first data row.
      stride = Math.max(2, Math.floor(coords.length / result.markers.length));
    }
    for (let m = 0; m < result.markers.length; m++) {
      const x = parseTrcNumber(coords[m * stride]);
      const y = parseTrcNumber(coords[m * stride + 1]);
      if (x === null || y === null) continue; // missing value: skip sample
      (result.tracks[m] as TrcTrack).samples.push({ time, x, y });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 9. OpenPose import (BODY_25 keypoints)
// ---------------------------------------------------------------------------

export const OPENPOSE_BODY25_NAMES: readonly string[] = [
  'Nose',
  'Neck',
  'RShoulder',
  'RElbow',
  'RWrist',
  'LShoulder',
  'LElbow',
  'LWrist',
  'MidHip',
  'RHip',
  'RKnee',
  'RAnkle',
  'LHip',
  'LKnee',
  'LAnkle',
  'REye',
  'LEye',
  'REar',
  'LEar',
  'LBigToe',
  'LSmallToe',
  'LHeel',
  'RBigToe',
  'RSmallToe',
  'RHeel',
];

/** BODY_25 skeleton segments as [fromIndex, toIndex] keypoint pairs. */
export const OPENPOSE_SEGMENTS: readonly (readonly [number, number])[] = [
  [1, 8],
  [1, 2],
  [1, 5],
  [2, 3],
  [3, 4],
  [5, 6],
  [6, 7],
  [8, 9],
  [9, 10],
  [10, 11],
  [11, 22],
  [11, 24],
  [22, 23],
  [8, 12],
  [12, 13],
  [13, 14],
  [14, 19],
  [14, 21],
  [19, 20],
  [1, 0],
  [0, 15],
  [15, 17],
  [0, 16],
  [16, 18],
  [2, 17],
  [5, 18],
];

export interface OpenPoseSample {
  time: number;
  /** Raw pixel coordinates as reported by OpenPose. */
  x: number;
  y: number;
  confidence: number;
}

export interface OpenPoseTrack {
  name: string;
  samples: OpenPoseSample[];
}

export interface OpenPoseData {
  /** Canvas size when the input carries it, else 0 (caller knows). */
  width: number;
  height: number;
  fps: number;
  tracks: OpenPoseTrack[];
}

interface OpenPosePerson {
  keypoints: number[];
}

/**
 * Parse OpenPose JSON output into per-keypoint tracks. Accepts a JSON
 * string or parsed object: a single frame `{people: [...]}`, an array
 * of frames, `{frames: [...]}`, or a bare person
 * `{pose_keypoints_2d: [...]}`. Sample times are frameIndex / fps.
 * Keypoints with confidence <= 0 (OpenPose's "not detected") are
 * omitted. Coordinates stay raw pixels; width/height come from
 * canvas_width/canvas_height (or width/height) fields when present,
 * else 0. Extra people get tracks suffixed " #2", " #3", ...
 * Malformed input yields empty tracks, never throws.
 */
export function parseOpenPose(input: string | unknown, fps = 30): OpenPoseData {
  const rate = Number.isFinite(fps) && fps > 0 ? clamp(fps, 0.01, 1000) : 30;
  const result: OpenPoseData = { width: 0, height: 0, fps: rate, tracks: [] };
  let parsed: unknown = input;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input) as unknown;
    } catch {
      return result;
    }
  }

  const readCanvas = (record: Record<string, unknown>): void => {
    const width = finiteOr(record.canvas_width ?? record.width, 0);
    const height = finiteOr(record.canvas_height ?? record.height, 0);
    if (width > 0 && result.width === 0) result.width = width;
    if (height > 0 && result.height === 0) result.height = height;
  };

  const peopleOf = (frame: unknown): OpenPosePerson[] => {
    if (!frame || typeof frame !== 'object') return [];
    const record = frame as Record<string, unknown>;
    readCanvas(record);
    const people: OpenPosePerson[] = [];
    const collect = (person: unknown): void => {
      if (!person || typeof person !== 'object') return;
      const keypoints = (person as Record<string, unknown>).pose_keypoints_2d;
      if (Array.isArray(keypoints)) {
        people.push({
          keypoints: keypoints.map((v) => (typeof v === 'number' ? v : Number.NaN)),
        });
      }
    };
    if (Array.isArray(record.people)) record.people.forEach(collect);
    else collect(record);
    return people;
  };

  let frames: unknown[];
  if (Array.isArray(parsed)) frames = parsed;
  else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as Record<string, unknown>).frames)
  ) {
    readCanvas(parsed as Record<string, unknown>);
    frames = (parsed as Record<string, unknown>).frames as unknown[];
  } else {
    frames = [parsed];
  }

  const trackByName = new Map<string, OpenPoseTrack>();
  const trackFor = (name: string): OpenPoseTrack => {
    let track = trackByName.get(name);
    if (!track) {
      track = { name, samples: [] };
      trackByName.set(name, track);
      result.tracks.push(track);
    }
    return track;
  };

  frames.forEach((frame, frameIndex) => {
    const time = frameIndex / rate;
    peopleOf(frame).forEach((person, personIndex) => {
      const suffix = personIndex === 0 ? '' : ` #${personIndex + 1}`;
      const count = Math.min(
        OPENPOSE_BODY25_NAMES.length,
        Math.floor(person.keypoints.length / 3),
      );
      for (let k = 0; k < count; k++) {
        const x = person.keypoints[k * 3] as number;
        const y = person.keypoints[k * 3 + 1] as number;
        const confidence = person.keypoints[k * 3 + 2] as number;
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (!Number.isFinite(confidence) || confidence <= 0) continue;
        trackFor(`${OPENPOSE_BODY25_NAMES[k] as string}${suffix}`).samples.push({
          time,
          x,
          y,
          confidence,
        });
      }
    });
  });
  // Drop tracks that never got a detected sample.
  result.tracks = result.tracks.filter((track) => track.samples.length > 0);
  return result;
}

// ---------------------------------------------------------------------------
// 10. Audio waveform peaks and onset (sync marker) detection
// ---------------------------------------------------------------------------

export interface WaveformPeak {
  min: number;
  max: number;
  /** Largest absolute sample in the bucket. */
  peak: number;
}

/**
 * Reduce audio samples to per-bucket min/max/peak for waveform display.
 * Buckets beyond the sample count (or empty input) yield zeros.
 */
export function waveformPeaks(
  samples: Float32Array | readonly number[],
  buckets: number,
): WaveformPeak[] {
  const count = Math.round(clamp(finiteOr(buckets, 0), 0, 100000));
  const result: WaveformPeak[] = [];
  const length = samples?.length ?? 0;
  for (let bucket = 0; bucket < count; bucket++) {
    const start = Math.floor((bucket * length) / count);
    const end = Math.floor(((bucket + 1) * length) / count);
    let min = 0;
    let max = 0;
    let peak = 0;
    for (let i = start; i < end; i++) {
      const value = samples[i] as number;
      if (!Number.isFinite(value)) continue;
      if (value < min) min = value;
      if (value > max) max = value;
      const abs = Math.abs(value);
      if (abs > peak) peak = abs;
    }
    result.push({ min, max, peak });
  }
  return result;
}

export interface OnsetOptions {
  /** Minimum buckets between two reported onsets (default 1). */
  minDistanceBuckets?: number;
}

/**
 * Bucket indices where the peak level crosses `threshold` upward —
 * candidate sync markers (e.g. a clap or ball contact in two clips).
 */
export function findOnsets(
  peaks: readonly (WaveformPeak | number)[],
  threshold: number,
  options: OnsetOptions = {},
): number[] {
  const minDistance = Math.max(
    1,
    Math.floor(finiteOr(options.minDistanceBuckets, 1)),
  );
  const level = (entry: WaveformPeak | number | undefined): number => {
    if (typeof entry === 'number') return Number.isFinite(entry) ? entry : 0;
    return entry && Number.isFinite(entry.peak) ? entry.peak : 0;
  };
  const onsets: number[] = [];
  let previous = 0;
  for (let i = 0; i < peaks.length; i++) {
    const current = level(peaks[i]);
    if (previous < threshold && current >= threshold) {
      const last = onsets[onsets.length - 1];
      if (last === undefined || i - last >= minDistance) onsets.push(i);
    }
    previous = current;
  }
  return onsets;
}

// ---------------------------------------------------------------------------
// 11. Capture triggers (motion / audio level, hysteresis state machine)
// ---------------------------------------------------------------------------

/**
 * Mean absolute difference between two grayscale frames, normalized to
 * 0..1. Uses the shorter length when sizes differ; empty input is 0.
 */
export function motionLevel(
  prevGray: Uint8Array | Uint8ClampedArray,
  currGray: Uint8Array | Uint8ClampedArray,
): number {
  const length = Math.min(prevGray?.length ?? 0, currGray?.length ?? 0);
  if (length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < length; i++) {
    sum += Math.abs((currGray[i] as number) - (prevGray[i] as number));
  }
  return sum / length / 255;
}

/** Root-mean-square level of audio samples (0 for silence/empty). */
export function audioLevel(samples: Float32Array | readonly number[]): number {
  const length = samples?.length ?? 0;
  if (length === 0) return 0;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < length; i++) {
    const value = samples[i] as number;
    if (!Number.isFinite(value)) continue;
    sum += value * value;
    count++;
  }
  return count === 0 ? 0 : Math.sqrt(sum / count);
}

export interface TriggerState {
  active: boolean;
  /** When the current recording logically started (after pre-roll). */
  startedAt: number | null;
  /** Since when the level has been continuously above threshold. */
  candidateSince: number | null;
  /** Since when the level has been continuously below the stop level. */
  quietSince: number | null;
}

export function createTriggerState(): TriggerState {
  return { active: false, startedAt: null, candidateSince: null, quietSince: null };
}

export interface TriggerOptions {
  /**
   * Stop level is threshold - hysteresis (absolute, same units as the
   * level). Default: 20% of threshold. Prevents start/stop flapping
   * when the level hovers near the threshold.
   */
  hysteresis?: number;
  /** Level must stay at/above threshold this long before starting. */
  minDurationSec?: number;
  /** Recording cannot stop before this long after it started. */
  minActiveSec?: number;
  /** Level must stay below the stop level this long before stopping. */
  holdSec?: number;
  /** Reported start time is shifted back by this many seconds. */
  preRollSec?: number;
}

export interface TriggerDecision {
  state: TriggerState;
  action: 'start' | 'stop' | 'none';
  /** Set on 'start': logical start time including pre-roll (>= 0). */
  startTime?: number;
  /** Set on 'stop': time the recording ended. */
  stopTime?: number;
}

/**
 * One step of the capture-trigger state machine. Pure: pass the state
 * returned by the previous call. `now` is in seconds (any monotonic
 * clock). Start requires level >= threshold sustained for
 * minDurationSec; stop requires level < threshold - hysteresis
 * sustained for holdSec and at least minActiveSec of recording.
 */
export function triggerDecision(
  state: TriggerState,
  level: number,
  threshold: number,
  now: number,
  options: TriggerOptions = {},
): TriggerDecision {
  const next: TriggerState = { ...state };
  const safeLevel = Number.isFinite(level) ? level : 0;
  const safeThreshold = Number.isFinite(threshold) ? threshold : 0;
  const hysteresis = Math.max(
    0,
    finiteOr(options.hysteresis, Math.abs(safeThreshold) * 0.2),
  );
  const stopLevel = safeThreshold - hysteresis;
  const minDuration = Math.max(0, finiteOr(options.minDurationSec, 0));
  const minActive = Math.max(0, finiteOr(options.minActiveSec, 0));
  const hold = Math.max(0, finiteOr(options.holdSec, 0));
  const preRoll = Math.max(0, finiteOr(options.preRollSec, 0));

  if (!next.active) {
    if (safeLevel >= safeThreshold) {
      if (next.candidateSince === null) next.candidateSince = now;
      if (now - next.candidateSince >= minDuration) {
        const startTime = Math.max(0, next.candidateSince - preRoll);
        next.active = true;
        next.startedAt = startTime;
        next.candidateSince = null;
        next.quietSince = null;
        return { state: next, action: 'start', startTime };
      }
    } else {
      next.candidateSince = null;
    }
    return { state: next, action: 'none' };
  }

  // Active: wait for a sustained drop below the stop level.
  if (safeLevel < stopLevel) {
    if (next.quietSince === null) next.quietSince = now;
    const activeFor = now - (next.startedAt ?? now);
    if (now - next.quietSince >= hold && activeFor >= minActive) {
      next.active = false;
      next.startedAt = null;
      next.quietSince = null;
      next.candidateSince = null;
      return { state: next, action: 'stop', stopTime: now };
    }
  } else {
    next.quietSince = null;
  }
  return { state: next, action: 'none' };
}

/** Stateful convenience wrapper around triggerDecision. */
export class CaptureTrigger {
  private state: TriggerState = createTriggerState();

  constructor(
    private readonly threshold: number,
    private readonly options: TriggerOptions = {},
  ) {}

  get active(): boolean {
    return this.state.active;
  }

  update(level: number, now: number): TriggerDecision {
    const decision = triggerDecision(
      this.state,
      level,
      this.threshold,
      now,
      this.options,
    );
    this.state = decision.state;
    return decision;
  }

  reset(): void {
    this.state = createTriggerState();
  }
}

// ---------------------------------------------------------------------------
// 12. Circle tracker (radial edge scoring around a seed)
// ---------------------------------------------------------------------------

export interface RadiusRange {
  min: number;
  max: number;
}

export interface CircleDetection {
  x: number;
  y: number;
  radius: number;
  /** 0..1; combines edge strength, radial alignment and coverage. */
  confidence: number;
}

export interface DetectCircleOptions {
  /** How far from the seed the centre may move, px (default bounded). */
  searchRadius?: number;
  /** Minimum confidence to report a detection (default 0.15). */
  minConfidence?: number;
  /** Angular samples per candidate circle (default 64, capped). */
  angularSamples?: number;
}

/**
 * Find a circle (ball) near `seed` in a grayscale frame by scoring
 * candidate circles on gradient magnitude along their circumference,
 * weighted by how well the gradient direction aligns with the radial
 * direction (a real circular edge has radial gradients) and by angular
 * coverage. Coarse-to-fine bounded search: centre offsets and radii
 * are stepped so the candidate count stays CPU-friendly regardless of
 * the requested range. Returns null when nothing scores confidently.
 */
export function detectCircle(
  gray: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  seed: Point,
  radiusRange: RadiusRange | readonly [number, number],
  options: DetectCircleOptions = {},
): CircleDetection | null {
  if (
    !gray ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 8 ||
    height < 8 ||
    width * height > 16_777_216 ||
    gray.length < width * height ||
    !Number.isFinite(seed?.x) ||
    !Number.isFinite(seed?.y)
  ) {
    return null;
  }
  const rangeMin = 'min' in radiusRange ? radiusRange.min : radiusRange[0];
  const rangeMax = 'max' in radiusRange ? radiusRange.max : radiusRange[1];
  const maxPossible = Math.floor(Math.min(width, height) / 2);
  const minRadius = clamp(finiteOr(rangeMin, 4), 3, maxPossible);
  const maxRadius = clamp(finiteOr(rangeMax, minRadius), minRadius, maxPossible);
  const searchRadius = clamp(
    finiteOr(options.searchRadius, Math.min(24, Math.max(6, minRadius))),
    0,
    128,
  );
  const minConfidence = clamp(finiteOr(options.minConfidence, 0.15), 0, 1);
  const angularSamples = Math.round(
    clamp(finiteOr(options.angularSamples, 64), 16, 256),
  );

  // Gradient field (central differences), magnitude + direction.
  const gradX = new Float32Array(width * height);
  const gradY = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      gradX[i] = ((gray[i + 1] as number) - (gray[i - 1] as number)) / 2;
      gradY[i] = ((gray[i + width] as number) - (gray[i - width] as number)) / 2;
    }
  }
  const sampleBilinear = (field: Float32Array, x: number, y: number): number => {
    const cx = clamp(x, 0, width - 1.001);
    const cy = clamp(y, 0, height - 1.001);
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const fx = cx - x0;
    const fy = cy - y0;
    const i = y0 * width + x0;
    const top = (field[i] as number) * (1 - fx) + (field[i + 1] as number) * fx;
    const bottom =
      (field[i + width] as number) * (1 - fx) +
      (field[i + width + 1] as number) * fx;
    return top * (1 - fy) + bottom * fy;
  };

  const score = (cx: number, cy: number, radius: number): number => {
    let alignedSum = 0;
    let covered = 0;
    for (let s = 0; s < angularSamples; s++) {
      const angle = (s / angularSamples) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const px = cx + cos * radius;
      const py = cy + sin * radius;
      if (px < 1 || py < 1 || px > width - 2 || py > height - 2) continue;
      const gx = sampleBilinear(gradX, px, py);
      const gy = sampleBilinear(gradY, px, py);
      const magnitude = Math.hypot(gx, gy);
      if (magnitude < 1) continue;
      // |cos| between gradient and radial direction: 1 for a circle edge.
      const alignment = Math.abs((gx * cos + gy * sin) / magnitude);
      alignedSum += magnitude * alignment;
      if (magnitude >= 24 && alignment >= 0.6) covered++;
    }
    const meanAligned = alignedSum / angularSamples;
    const coverage = covered / angularSamples;
    // A filled disc edge gives meanAligned ~64..128; normalize softly.
    return clamp(meanAligned / 96, 0, 1) * (0.35 + 0.65 * coverage);
  };

  let best: CircleDetection = {
    x: seed.x,
    y: seed.y,
    radius: minRadius,
    confidence: 0,
  };
  const consider = (cx: number, cy: number, radius: number): void => {
    const confidence = score(cx, cy, radius);
    if (confidence > best.confidence) {
      best = { x: cx, y: cy, radius, confidence };
    }
  };

  // Coarse pass with bounded candidate counts.
  const centreStep = Math.max(1, Math.ceil((searchRadius * 2 + 1) / 25));
  const radiusStep = Math.max(1, Math.ceil((maxRadius - minRadius + 1) / 40));
  for (let dy = -searchRadius; dy <= searchRadius; dy += centreStep) {
    for (let dx = -searchRadius; dx <= searchRadius; dx += centreStep) {
      for (let r = minRadius; r <= maxRadius; r += radiusStep) {
        consider(seed.x + dx, seed.y + dy, r);
      }
    }
  }
  // Refine around the coarse winner at 1px, then half-pixel radius.
  const refine = (centreSpan: number, centreStepSize: number, radiusSpan: number, radiusStepSize: number): void => {
    const { x: bx, y: by, radius: br } = best;
    for (let dy = -centreSpan; dy <= centreSpan; dy += centreStepSize) {
      for (let dx = -centreSpan; dx <= centreSpan; dx += centreStepSize) {
        for (
          let r = Math.max(minRadius, br - radiusSpan);
          r <= Math.min(maxRadius, br + radiusSpan);
          r += radiusStepSize
        ) {
          consider(bx + dx, by + dy, r);
        }
      }
    }
  };
  refine(centreStep, 1, radiusStep, 1);
  refine(1, 0.5, 1, 0.5);

  if (best.confidence < minConfidence) return null;
  return best;
}

// ---------------------------------------------------------------------------
// 13. Image overlays
// ---------------------------------------------------------------------------

/**
 * An image placed over the video. `x`/`y` are the normalized (0..1)
 * top-left corner inside the frame; `width`/`height` are the image's
 * natural pixels, drawn at width*scale by height*scale frame pixels.
 * Visible for time <= t < endTime (endTime may be Infinity).
 */
export interface ImageOverlay {
  id: string;
  name: string;
  dataUrl: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  time: number;
  endTime: number;
}

export const MAX_IMAGE_OVERLAYS = 20;
/** Cap on the stored data URL length (~1.5 MB of image data). */
export const MAX_OVERLAY_DATA_URL_LENGTH = 2_000_000;

const OVERLAY_DATA_URL = /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml)[;,]/i;

function sanitizeImageOverlay(value: unknown): ImageOverlay | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim().slice(0, 128) : '';
  const dataUrl = typeof record.dataUrl === 'string' ? record.dataUrl : '';
  if (!id) return null;
  if (
    dataUrl.length === 0 ||
    dataUrl.length > MAX_OVERLAY_DATA_URL_LENGTH ||
    !OVERLAY_DATA_URL.test(dataUrl)
  ) {
    return null;
  }
  const time = Math.max(0, finiteOr(record.time, 0));
  const rawEnd = finiteOr(record.endTime, Number.POSITIVE_INFINITY);
  return {
    id,
    name:
      typeof record.name === 'string'
        ? record.name.trim().slice(0, 128)
        : 'overlay',
    dataUrl,
    width: clamp(finiteOr(record.width, 100), 1, 8192),
    height: clamp(finiteOr(record.height, 100), 1, 8192),
    x: clamp(finiteOr(record.x, 0), -1, 2),
    y: clamp(finiteOr(record.y, 0), -1, 2),
    scale: clamp(finiteOr(record.scale, 1), 0.01, 10),
    opacity: clamp(finiteOr(record.opacity, 1), 0, 1),
    time,
    endTime: Math.max(time, rawEnd),
  };
}

/**
 * Parse stored image overlays defensively: only data:image/* URLs
 * (raster or SVG) up to the size cap survive, numeric fields are
 * clamped, the list is capped and de-duplicated by id. Never throws.
 */
export function parseImageOverlays(value: unknown): ImageOverlay[] {
  let list: unknown = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (list && typeof list === 'object' && !Array.isArray(list)) {
    list = (list as Record<string, unknown>).overlays;
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const result: ImageOverlay[] = [];
  for (const entry of list) {
    const overlay = sanitizeImageOverlay(entry);
    if (!overlay || seen.has(overlay.id)) continue;
    seen.add(overlay.id);
    result.push(overlay);
    if (result.length >= MAX_IMAGE_OVERLAYS) break;
  }
  return result;
}

export interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
}

/** Destination rectangle (frame pixels) for an overlay. */
export function overlayRect(
  overlay: ImageOverlay,
  frameWidth: number,
  frameHeight: number,
): OverlayRect {
  const clean = sanitizeImageOverlay(overlay) ?? overlay;
  return {
    x: clean.x * Math.max(0, finiteOr(frameWidth, 0)),
    y: clean.y * Math.max(0, finiteOr(frameHeight, 0)),
    width: clean.width * clean.scale,
    height: clean.height * clean.scale,
    opacity: clean.opacity,
  };
}

/** True when the overlay is visible at `time` seconds. */
export function overlayVisibleAt(overlay: ImageOverlay, time: number): boolean {
  return time >= overlay.time && time < overlay.endTime;
}

// ---------------------------------------------------------------------------
// 14. Aspect-ratio override
// ---------------------------------------------------------------------------

export type AspectOverride = 'native' | '4:3' | '16:9' | '1:1' | '9:16';

const ASPECT_RATIOS: Record<Exclude<AspectOverride, 'native'>, number> = {
  '4:3': 4 / 3,
  '16:9': 16 / 9,
  '1:1': 1,
  '9:16': 9 / 16,
};

/**
 * Output size for an aspect override: the largest even-dimensioned
 * rectangle of the requested ratio fitting inside the native frame
 * (never upscales). 'native' returns the even-floored native size.
 */
export function aspectSize(
  nativeWidth: number,
  nativeHeight: number,
  override: AspectOverride,
): Size {
  const width = clamp(finiteOr(nativeWidth, 2), 2, 16384);
  const height = clamp(finiteOr(nativeHeight, 2), 2, 16384);
  if (override === 'native' || !(override in ASPECT_RATIOS)) {
    return { width: evenAtLeast2(width), height: evenAtLeast2(height) };
  }
  const ratio = ASPECT_RATIOS[override];
  if (width / height > ratio) {
    const outHeight = evenAtLeast2(height);
    return { width: evenAtLeast2(outHeight * ratio), height: outHeight };
  }
  const outWidth = evenAtLeast2(width);
  return { width: outWidth, height: evenAtLeast2(outWidth / ratio) };
}
