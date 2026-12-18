// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure point-track model: samples over time, interpolation, smoothing and
 * kinematics. Positions are normalized image coordinates (0..1); when a
 * plane homography is available they are converted to plane meters for
 * velocity/acceleration, otherwise kinematics falls back to normalized
 * image units per second (still useful for relative comparison).
 */

import {
  applyHomography,
  type Homography,
  type Point,
} from './homography';

export type SampleSource = 'manual' | 'auto' | 'interpolated';

export interface TrackSample {
  /** Time in seconds. */
  time: number;
  /** Normalized image position. */
  point: Point;
  source: SampleSource;
  /** Matcher similarity 0..1 for auto samples; 1 for manual clicks. */
  confidence: number;
}

export interface Track {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  /** Sorted by time, at most one sample per time (see upsertSample). */
  samples: TrackSample[];
}

export const TRACK_COLORS = [
  '#f5a623', '#40c4ff', '#69f0ae', '#ff5252',
  '#e040fb', '#ffffff', '#ffd740', '#64ffda',
] as const;

let trackCounter = 0;

export function newTrackId(now = Date.now()): string {
  trackCounter += 1;
  return `trk-${now.toString(36)}-${trackCounter.toString(36)}`;
}

export function emptyTrack(name: string, color: string): Track {
  return { id: newTrackId(), name, color, visible: true, samples: [] };
}

const TIME_EPSILON = 1e-6;

/**
 * Insert a sample keeping time order; a sample at (nearly) the same time
 * replaces the existing one, so re-clicking a frame corrects it.
 */
export function upsertSample(track: Track, sample: TrackSample): Track {
  const samples = track.samples.filter(
    (s) => Math.abs(s.time - sample.time) > TIME_EPSILON,
  );
  samples.push(sample);
  samples.sort((a, b) => a.time - b.time);
  return { ...track, samples };
}

export function removeLastSample(track: Track): Track {
  return { ...track, samples: track.samples.slice(0, -1) };
}

/** Nudge the most recent sample by a normalized delta (keyboard fine tune). */
export function nudgeLastSample(track: Track, dx: number, dy: number): Track {
  if (track.samples.length === 0) return track;
  const samples = track.samples.map((s, i) =>
    i === track.samples.length - 1
      ? {
          ...s,
          point: {
            x: Math.min(1, Math.max(0, s.point.x + dx)),
            y: Math.min(1, Math.max(0, s.point.y + dy)),
          },
        }
      : s,
  );
  return { ...track, samples };
}

/**
 * Linear interpolation between samples. Outside the sampled range the
 * nearest endpoint is returned only when `clamp` is true, else null.
 */
export function interpolateAt(
  samples: readonly TrackSample[],
  time: number,
  clamp = false,
): Point | null {
  if (samples.length === 0) return null;
  const first = samples[0] as TrackSample;
  const last = samples[samples.length - 1] as TrackSample;
  if (time <= first.time) return clamp || time === first.time ? { ...first.point } : null;
  if (time >= last.time) return clamp || time === last.time ? { ...last.point } : null;
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((samples[mid] as TrackSample).time <= time) lo = mid;
    else hi = mid;
  }
  const a = samples[lo] as TrackSample;
  const b = samples[hi] as TrackSample;
  const span = b.time - a.time;
  if (span <= 0) return { ...a.point };
  const f = (time - a.time) / span;
  return {
    x: a.point.x + (b.point.x - a.point.x) * f,
    y: a.point.y + (b.point.y - a.point.y) * f,
  };
}

/**
 * Savitzky-Golay smoothing (quadratic, window 5 or 7) over sample
 * positions; smaller inputs fall back to a moving average. Times and
 * metadata are preserved. Window is forced odd and >= 3; window <= 1
 * returns the samples unchanged.
 */
export function smoothSamples(
  samples: readonly TrackSample[],
  window: number,
): TrackSample[] {
  if (window <= 1 || samples.length < 3) return samples.map((s) => ({ ...s }));
  const requested = window % 2 === 0 ? window + 1 : window;
  const w = Math.min(requested, samples.length % 2 === 0
    ? samples.length - 1
    : samples.length);
  if (w < 3) return samples.map((s) => ({ ...s }));
  const half = Math.floor(w / 2);
  // Local quadratic least squares (Savitzky-Golay). The window slides at
  // the edges instead of clamping indices, and the fitted polynomial is
  // evaluated at the sample itself, so linear/parabolic motion is
  // preserved exactly everywhere, edges included.
  return samples.map((sample, i) => {
    const start = Math.max(0, Math.min(i - half, samples.length - w));
    // Normal equations for [1, u, u^2] with u = j - i.
    const sums = [0, 0, 0, 0, 0]; // S0..S4 of u powers
    let bx = [0, 0, 0];
    let by = [0, 0, 0];
    for (let j = start; j < start + w; j++) {
      const u = j - i;
      const powers = [1, u, u * u, u ** 3, u ** 4];
      for (let k = 0; k < 5; k++) sums[k] = (sums[k] as number) + (powers[k] as number);
      const p = (samples[j] as TrackSample).point;
      bx = bx.map((v, k) => v + (powers[k] as number) * p.x);
      by = by.map((v, k) => v + (powers[k] as number) * p.y);
    }
    const matrix = [
      [sums[0], sums[1], sums[2]],
      [sums[1], sums[2], sums[3]],
      [sums[2], sums[3], sums[4]],
    ] as number[][];
    const solveIntercept = (rhs: number[]): number => {
      // Gaussian elimination with partial pivoting on a 3x3 system;
      // only the intercept (value at u=0) is needed.
      const a = matrix.map((row, r) => [...row, rhs[r] as number]);
      for (let col = 0; col < 3; col++) {
        let pivot = col;
        for (let r = col + 1; r < 3; r++) {
          if (Math.abs(a[r]?.[col] ?? 0) > Math.abs(a[pivot]?.[col] ?? 0)) pivot = r;
        }
        const tmp = a[col] as number[];
        a[col] = a[pivot] as number[];
        a[pivot] = tmp;
        const divisor = a[col]?.[col] ?? 0;
        if (Math.abs(divisor) < 1e-12) return sample.point.x;
        for (let r = col + 1; r < 3; r++) {
          const factor = ((a[r] as number[])[col] as number) / divisor;
          for (let c = col; c < 4; c++) {
            (a[r] as number[])[c] =
              ((a[r] as number[])[c] as number) - factor * ((a[col] as number[])[c] as number);
          }
        }
      }
      const coef = [0, 0, 0];
      for (let r = 2; r >= 0; r--) {
        let value = (a[r] as number[])[3] as number;
        for (let c = r + 1; c < 3; c++) {
          value -= ((a[r] as number[])[c] as number) * (coef[c] as number);
        }
        coef[r] = value / ((a[r] as number[])[r] as number);
      }
      return coef[0] as number;
    };
    return {
      ...sample,
      point: { x: solveIntercept(bx), y: solveIntercept(by) },
    };
  });
}

export interface KinematicsPoint {
  time: number;
  /** Normalized image position (smoothed if requested). */
  image: Point;
  /**
   * Measured coordinates in metres when calibrated (plane meters, or
   * line-scaled image axes), else null.
   */
  plane: Point | null;
  /** Velocity vector in plane m/s (or normalized units/s uncalibrated). */
  velocity: Point;
  /** Speed magnitude, same unit as velocity. */
  speed: number;
  /** Acceleration magnitude, same unit per second squared. */
  acceleration: number;
  source: SampleSource;
  confidence: number;
}

export interface LineScaleOptions {
  /** Line-calibration scale, metres per image pixel (phase 8b). */
  metersPerPixel: number;
  imageWidth: number;
  imageHeight: number;
}

export interface KinematicsOptions {
  /** Smoothing window (odd); 0/1 disables. Default 5. */
  smoothingWindow?: number;
  /**
   * Line (1D) calibration scale, used only without a homography:
   * positions become metres in image axes (origin at the image
   * corner), so speed/distance are metric. Assumes motion parallel
   * to the image plane at the reference depth.
   */
  lineScale?: LineScaleOptions | null;
}

function measuredPosition(
  point: Point,
  homography: Homography | null,
  lineScale: LineScaleOptions | null | undefined,
): Point | null {
  if (homography) return applyHomography(homography, point);
  if (lineScale && lineScale.metersPerPixel > 0) {
    return {
      x: point.x * lineScale.imageWidth * lineScale.metersPerPixel,
      y: point.y * lineScale.imageHeight * lineScale.metersPerPixel,
    };
  }
  return { ...point };
}

/**
 * Per-sample kinematics via central differences on (optionally smoothed)
 * positions. With a homography positions are plane meters; without one
 * they stay in normalized image coordinates. Acceleration is the central
 * difference of the velocity series.
 */
export function trackKinematics(
  track: Track,
  homography: Homography | null,
  options: KinematicsOptions = {},
): KinematicsPoint[] {
  const window = options.smoothingWindow ?? 5;
  const samples = smoothSamples(track.samples, window);
  const positions: (Point | null)[] = samples.map((s) =>
    measuredPosition(s.point, homography, options.lineScale),
  );
  const velocities: Point[] = samples.map((sample, i) => {
    const prev = samples[i - 1];
    const next = samples[i + 1];
    const pPrev = positions[i - 1];
    const pNext = positions[i + 1];
    const pHere = positions[i];
    if (!pHere) return { x: 0, y: 0 };
    if (prev && next && pPrev && pNext && next.time > prev.time) {
      const dt = next.time - prev.time;
      return { x: (pNext.x - pPrev.x) / dt, y: (pNext.y - pPrev.y) / dt };
    }
    if (next && pNext && next.time > sample.time) {
      const dt = next.time - sample.time;
      return { x: (pNext.x - pHere.x) / dt, y: (pNext.y - pHere.y) / dt };
    }
    if (prev && pPrev && sample.time > prev.time) {
      const dt = sample.time - prev.time;
      return { x: (pHere.x - pPrev.x) / dt, y: (pHere.y - pPrev.y) / dt };
    }
    return { x: 0, y: 0 };
  });
  return samples.map((sample, i) => {
    const velocity = velocities[i] as Point;
    const prev = samples[i - 1];
    const next = samples[i + 1];
    let acceleration = 0;
    if (prev && next && next.time > prev.time) {
      const vPrev = velocities[i - 1] as Point;
      const vNext = velocities[i + 1] as Point;
      const dt = next.time - prev.time;
      acceleration = Math.hypot(vNext.x - vPrev.x, vNext.y - vPrev.y) / dt;
    } else if (next && next.time > sample.time) {
      const vNext = velocities[i + 1] as Point;
      acceleration =
        Math.hypot(vNext.x - velocity.x, vNext.y - velocity.y) /
        (next.time - sample.time);
    } else if (prev && sample.time > prev.time) {
      const vPrev = velocities[i - 1] as Point;
      acceleration =
        Math.hypot(velocity.x - vPrev.x, velocity.y - vPrev.y) /
        (sample.time - prev.time);
    }
    return {
      time: sample.time,
      image: sample.point,
      plane: homography || options.lineScale ? positions[i] ?? null : null,
      velocity,
      speed: Math.hypot(velocity.x, velocity.y),
      acceleration,
      source: sample.source,
      confidence: sample.confidence,
    };
  });
}

/** Total path length in plane meters (calibrated) or normalized units. */
export function trackPathLength(
  track: Track,
  homography: Homography | null,
  smoothingWindow = 5,
  lineScale?: LineScaleOptions | null,
): number {
  const samples = smoothSamples(track.samples, smoothingWindow);
  let total = 0;
  let previous: Point | null = null;
  for (const sample of samples) {
    const p = measuredPosition(sample.point, homography, lineScale);
    if (p && previous) total += Math.hypot(p.x - previous.x, p.y - previous.y);
    if (p) previous = p;
  }
  return total;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function fmt(value: number, digits = 4): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '';
}

/**
 * CSV for one or more tracks: one row per sample with frame number,
 * image coordinates, plane meters (when calibrated), speed and
 * acceleration. Speed/acceleration units follow the calibration state:
 * m/s and m/s2 calibrated, normalized units per second otherwise.
 */
export function tracksToCsv(
  tracks: readonly Track[],
  homography: Homography | null,
  fps: number,
  smoothingWindow = 5,
  lineScale?: LineScaleOptions | null,
): string {
  const header = [
    'track_id', 'track_name', 'time_s', 'frame', 'source', 'confidence',
    'image_x', 'image_y', 'plane_x_m', 'plane_y_m',
    'velocity_x', 'velocity_y', 'speed', 'acceleration',
    // Appended in phase 8b so existing column positions stay stable.
    'calibration',
  ];
  const calibration = homography ? 'plane' : lineScale ? 'line' : 'none';
  const lines = [header.join(',')];
  for (const track of tracks) {
    for (const point of trackKinematics(track, homography, { smoothingWindow, lineScale })) {
      lines.push(
        [
          csvCell(track.id),
          csvCell(track.name),
          fmt(point.time, 3),
          fps > 0 ? Math.round(point.time * fps) : '',
          point.source,
          fmt(point.confidence, 3),
          fmt(point.image.x),
          fmt(point.image.y),
          point.plane ? fmt(point.plane.x, 3) : '',
          point.plane ? fmt(point.plane.y, 3) : '',
          fmt(point.velocity.x, 3),
          fmt(point.velocity.y, 3),
          fmt(point.speed, 3),
          fmt(point.acceleration, 3),
          calibration,
        ].join(','),
      );
    }
  }
  return lines.join('\n') + '\n';
}
