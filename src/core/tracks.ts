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
  invertHomography,
  type Homography,
  type Point,
} from './homography';
import type { PlaneSpec } from './plane';

export type SampleSource = 'manual' | 'auto' | 'interpolated';

export interface TrackSample {
  /** Time in seconds. */
  time: number;
  /** Normalized image position. */
  point: Point;
  source: SampleSource;
  /** Matcher similarity 0..1 for auto samples; 1 for manual clicks. */
  confidence: number;
  /** Detection box (normalized center + size), when known. */
  box?: { x: number; y: number; width: number; height: number };
}

export type TrackKind = 'ball' | 'person' | 'generic';

/**
 * When a track is drawn on the video (maintainer, 2026-12-23):
 * previous tracks are sometimes wanted in full, sometimes only
 * inside the chosen A-B interval, sometimes only around the
 * playhead. 'hidden' draws nothing. A track without an explicit
 * mode follows the global mode; the legacy `visible` boolean is
 * kept in sync (false only for 'hidden') for older project files
 * and export paths.
 */
export type TrackVisibilityMode = 'always' | 'interval' | 'near' | 'hidden';

export const TRACK_VISIBILITY_MODES: readonly TrackVisibilityMode[] = [
  'always', 'interval', 'near', 'hidden',
];

/** Half-window (seconds) drawn around the playhead in 'near' mode. */
export const NEAR_VISIBILITY_SECONDS = 2;

export function parseTrackVisibilityMode(
  value: unknown,
): TrackVisibilityMode | null {
  return TRACK_VISIBILITY_MODES.includes(value as TrackVisibilityMode)
    ? (value as TrackVisibilityMode)
    : null;
}

/** Explicit per-track mode wins; legacy invisible tracks stay hidden. */
export function effectiveVisibilityMode(
  track: Pick<Track, 'visible' | 'visibilityMode'>,
  globalMode: TrackVisibilityMode,
): TrackVisibilityMode {
  if (track.visibilityMode) return track.visibilityMode;
  return track.visible ? globalMode : 'hidden';
}

export interface VisibilityContext {
  /** Current playhead time, seconds. */
  time: number;
  /** Chosen A-B interval, or null when none is set. */
  interval: { start: number; end: number } | null;
  nearSeconds?: number;
}

/**
 * Samples actually drawn for a mode. 'interval' without a chosen
 * interval falls back to the full track (hiding everything because
 * no A-B is set would look like data loss); the UI declares this.
 */
export function visibleSamplesForMode(
  samples: readonly TrackSample[],
  mode: TrackVisibilityMode,
  context: VisibilityContext,
): TrackSample[] {
  switch (mode) {
    case 'hidden':
      return [];
    case 'interval': {
      if (!context.interval) return [...samples];
      const start = Math.min(context.interval.start, context.interval.end);
      const end = Math.max(context.interval.start, context.interval.end);
      return samples.filter((s) => s.time >= start && s.time <= end);
    }
    case 'near': {
      const half = context.nearSeconds ?? NEAR_VISIBILITY_SECONDS;
      return samples.filter((s) => Math.abs(s.time - context.time) <= half);
    }
    case 'always':
      return [...samples];
  }
}

/** Fit diagnostics of a motion-detector ball flight, shown in the UI. */
export interface BallFlightInfo {
  /** Measured (source 'auto') points in the flight. */
  measuredPoints: number;
  durationSeconds: number;
  /** RMS parabola fit residual in original-frame pixels. */
  residualPx: number;
  meanConfidence: number;
  /** Fitted gravity coefficient a in y = a t^2 + b t + c (px/s^2). */
  gravityPx: number;
  /**
   * Per-flight diagnostics when several parabolic segments (one
   * per touch) are stitched into a single Ball track; the fields
   * above are then the measured-point-weighted aggregate.
   */
  segments?: BallFlightInfo[];
}

export interface Track {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  /** Per-track visibility override; absent = follow the global mode. */
  visibilityMode?: TrackVisibilityMode;
  /** Sorted by time, at most one sample per time (see upsertSample). */
  samples: TrackSample[];
  /**
   * Semantic kind for detected tracks. Ball tracks are pinned first
   * in the track list and drawn with a halo so a flight is never
   * lost among person trajectories (maintainer, 2026-12-21).
   */
  kind?: TrackKind;
  /** Present on motion-detector ball flights. */
  flight?: BallFlightInfo;
}

/**
 * Ball tracks use colors outside the person palette: hot pink first,
 * then saturated cyan/violet variants a person track never gets.
 */
export const BALL_TRACK_COLORS = ['#ff2fb3', '#00e5ff', '#b388ff'] as const;

/**
 * True for ball tracks, including legacy projects saved before
 * `kind` existed, where the localized name is the only marker
 * ("Palla (movimento) 1", "Ball (detected) 1", ...).
 */
export function isBallTrack(track: Track): boolean {
  if (track.kind) return track.kind === 'ball';
  return /^(palla|ball)\b/i.test(track.name.trim());
}

/** Ball tracks first (stable), everything else in original order. */
export function pinBallTracksFirst(tracks: readonly Track[]): Track[] {
  return [
    ...tracks.filter(isBallTrack),
    ...tracks.filter((track) => !isBallTrack(track)),
  ];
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
  /**
   * Plane-kinematics validity: 'invalid' when the sample maps beyond
   * the plane horizon or far outside the calibrated rectangle (an
   * airborne ball, typically) — velocity/speed/acceleration are NaN
   * then, never absurd extrapolated numbers. Null without plane
   * calibration (image/line kinematics are always defined).
   */
  planeValidity: 'valid' | 'invalid' | null;
  /** Image-plane velocity, normalized units/s; always available. */
  imageVelocity: Point;
  /** Image-plane speed magnitude, normalized units/s. */
  imageSpeed: number;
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
  /**
   * Calibrated plane size (oriented frame), enabling validity
   * classification of plane-mapped samples. Callers with a homography
   * should always pass it.
   */
  planeSize?: PlaneSpec | null;
}

/**
 * Margin beyond the calibrated rectangle still treated as on-plane:
 * samples may sit up to half the plane extent past each edge (run-off
 * areas, a player just outside the lines) before plane kinematics is
 * declared invalid. Beyond that — or across the horizon, where the
 * homography denominator flips sign — the point is not on the ground
 * plane (typically airborne) and extrapolated metres are meaningless.
 */
export const PLANE_VALIDITY_MARGIN = 0.5;

export function classifyPlanePoint(
  homography: Homography,
  imagePoint: Point,
  planePoint: Point | null,
  planeSize: PlaneSpec | null | undefined,
): 'valid' | 'invalid' {
  if (!planePoint || !Number.isFinite(planePoint.x) || !Number.isFinite(planePoint.y)) {
    return 'invalid';
  }
  if (!planeSize || planeSize.width <= 0 || planeSize.height <= 0) {
    // No declared extent: only reject wild extrapolation.
    return Math.abs(planePoint.x) > 500 || Math.abs(planePoint.y) > 500
      ? 'invalid'
      : 'valid';
  }
  const mx = planeSize.width * PLANE_VALIDITY_MARGIN;
  const my = planeSize.height * PLANE_VALIDITY_MARGIN;
  if (
    planePoint.x < -mx || planePoint.x > planeSize.width + mx ||
    planePoint.y < -my || planePoint.y > planeSize.height + my
  ) {
    return 'invalid';
  }
  // Horizon check: denominator sign must match its sign at the image
  // point that maps to the plane centre; a flip means the point is
  // beyond the horizon even if mirrored coordinates land in bounds.
  const inverse = invertHomography(homography);
  const centreImage = inverse
    ? applyHomography(inverse, { x: planeSize.width / 2, y: planeSize.height / 2 })
    : null;
  if (centreImage) {
    const w = homography[6] * imagePoint.x + homography[7] * imagePoint.y + homography[8];
    const wCentre =
      homography[6] * centreImage.x + homography[7] * centreImage.y + homography[8];
    if (w === 0 || Math.sign(w) !== Math.sign(wCentre)) return 'invalid';
  }
  return 'valid';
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
  const validity: ('valid' | 'invalid' | null)[] = samples.map((s, i) =>
    homography
      ? classifyPlanePoint(homography, s.point, positions[i] ?? null, options.planeSize)
      : null,
  );
  const difference = (
    values: readonly (Point | null)[],
    valid: readonly boolean[],
  ): Point[] =>
    samples.map((sample, i) => {
      const prev = samples[i - 1];
      const next = samples[i + 1];
      const pPrev = values[i - 1];
      const pNext = values[i + 1];
      const pHere = values[i];
      const invalid = { x: Number.NaN, y: Number.NaN };
      if (!pHere || !valid[i]) return invalid;
      if (prev && next && pPrev && pNext && next.time > prev.time) {
        if (!valid[i - 1] || !valid[i + 1]) return invalid;
        const dt = next.time - prev.time;
        return { x: (pNext.x - pPrev.x) / dt, y: (pNext.y - pPrev.y) / dt };
      }
      if (next && pNext && next.time > sample.time) {
        if (!valid[i + 1]) return invalid;
        const dt = next.time - sample.time;
        return { x: (pNext.x - pHere.x) / dt, y: (pNext.y - pHere.y) / dt };
      }
      if (prev && pPrev && sample.time > prev.time) {
        if (!valid[i - 1]) return invalid;
        const dt = sample.time - prev.time;
        return { x: (pHere.x - pPrev.x) / dt, y: (pHere.y - pPrev.y) / dt };
      }
      return { x: 0, y: 0 };
    });
  const velocities = difference(
    positions,
    validity.map((v) => v !== 'invalid'),
  );
  const imageVelocities = difference(
    samples.map((s) => s.point),
    samples.map(() => true),
  );
  return samples.map((sample, i) => {
    const velocity = velocities[i] as Point;
    const prev = samples[i - 1];
    const next = samples[i + 1];
    let acceleration = 0;
    const accelFrom = (a: Point, b: Point, dt: number): number =>
      Number.isFinite(a.x) && Number.isFinite(b.x)
        ? Math.hypot(b.x - a.x, b.y - a.y) / dt
        : Number.NaN;
    if (prev && next && next.time > prev.time) {
      acceleration = accelFrom(
        velocities[i - 1] as Point,
        velocities[i + 1] as Point,
        next.time - prev.time,
      );
    } else if (next && next.time > sample.time) {
      acceleration = accelFrom(velocity, velocities[i + 1] as Point, next.time - sample.time);
    } else if (prev && sample.time > prev.time) {
      acceleration = accelFrom(velocities[i - 1] as Point, velocity, sample.time - prev.time);
    }
    const imageVelocity = imageVelocities[i] as Point;
    return {
      time: sample.time,
      image: sample.point,
      plane:
        homography || options.lineScale
          ? validity[i] === 'invalid'
            ? null
            : positions[i] ?? null
          : null,
      velocity,
      speed: Math.hypot(velocity.x, velocity.y),
      acceleration,
      source: sample.source,
      confidence: sample.confidence,
      planeValidity: validity[i] ?? null,
      imageVelocity,
      imageSpeed: Math.hypot(imageVelocity.x, imageVelocity.y),
    };
  });
}

/** Total path length in plane meters (calibrated) or normalized units. */
export function trackPathLength(
  track: Track,
  homography: Homography | null,
  smoothingWindow = 5,
  lineScale?: LineScaleOptions | null,
  planeSize?: PlaneSpec | null,
): number {
  const samples = smoothSamples(track.samples, smoothingWindow);
  let total = 0;
  let previous: Point | null = null;
  for (const sample of samples) {
    const p = measuredPosition(sample.point, homography, lineScale);
    const valid =
      !homography ||
      classifyPlanePoint(homography, sample.point, p, planeSize) === 'valid';
    if (!p || !valid) {
      // Invalid (airborne) samples break the path: never add the
      // extrapolated jump across them.
      previous = null;
      continue;
    }
    if (previous) total += Math.hypot(p.x - previous.x, p.y - previous.y);
    previous = p;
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
  planeSize?: PlaneSpec | null,
): string {
  const header = [
    'track_id', 'track_name', 'time_s', 'frame', 'source', 'confidence',
    'image_x', 'image_y', 'plane_x_m', 'plane_y_m',
    'velocity_x', 'velocity_y', 'speed', 'acceleration',
    // Appended in phase 8b so existing column positions stay stable.
    'calibration',
    // Plane validity + always-defined image-plane speed (airborne fix):
    // invalid rows leave plane/velocity/speed/acceleration empty.
    'plane_validity', 'image_speed',
  ];
  const calibration = homography ? 'plane' : lineScale ? 'line' : 'none';
  const lines = [header.join(',')];
  for (const track of tracks) {
    for (const point of trackKinematics(track, homography, { smoothingWindow, lineScale, planeSize })) {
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
          point.planeValidity ?? '',
          fmt(point.imageSpeed, 4),
        ].join(','),
      );
    }
  }
  return lines.join('\n') + '\n';
}
