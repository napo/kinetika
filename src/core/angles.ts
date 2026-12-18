// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure tracked-angle model (phase 8a): a joint angle defined by three
 * existing point tracks (vertex + two arms, referenced by track id),
 * so manual and semi-automatic tracking, smoothing and editing of the
 * underlying points are reused as-is. The angle is computed per
 * instant by interpolating the three tracks; with a plane homography
 * the points are mapped to plane meters first (true ground-plane
 * angle), otherwise pixel coordinates are used (image-plane angle,
 * aspect-corrected but not perspective-corrected — the UI labels it
 * honestly). Angular velocity/acceleration use the same central
 * differences as linear track kinematics.
 */

import {
  applyHomography,
  type Homography,
  type Point,
} from './homography';
import {
  classifyPlanePoint,
  interpolateAt,
  smoothSamples,
  type Track,
} from './tracks';
import type { PlaneSpec } from './plane';

export interface TrackedAngle {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  /** Track id of the joint (vertex) point. */
  vertexTrackId: string;
  /** Track ids of the two arm endpoints. */
  armATrackId: string;
  armBTrackId: string;
  /** Report the reflex angle (360 - angle) instead of 0..180. */
  reflex: boolean;
}

let angleCounter = 0;

export function newAngleId(now = Date.now()): string {
  angleCounter += 1;
  return `ang-${now.toString(36)}-${angleCounter.toString(36)}`;
}

export function emptyTrackedAngle(
  name: string,
  color: string,
  vertexTrackId: string,
  armATrackId: string,
  armBTrackId: string,
): TrackedAngle {
  return {
    id: newAngleId(),
    name,
    color,
    visible: true,
    vertexTrackId,
    armATrackId,
    armBTrackId,
    reflex: false,
  };
}

/**
 * Smaller angle at `vertex` between the arms to `a` and `b`, in
 * degrees 0..180; with `reflex` the complementary 180..360 value.
 * Null when an arm has zero length.
 */
export function angleDegrees(
  vertex: Point,
  a: Point,
  b: Point,
  reflex = false,
): number | null {
  const v1 = { x: a.x - vertex.x, y: a.y - vertex.y };
  const v2 = { x: b.x - vertex.x, y: b.y - vertex.y };
  const n1 = Math.hypot(v1.x, v1.y);
  const n2 = Math.hypot(v2.x, v2.y);
  if (n1 === 0 || n2 === 0) return null;
  const cos = Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (n1 * n2)));
  const degrees = (Math.acos(cos) * 180) / Math.PI;
  return reflex ? 360 - degrees : degrees;
}

export interface AngleSample {
  time: number;
  /** Joint angle in degrees (reflex applied when configured). */
  degrees: number;
  /** Angular velocity in degrees per second (central differences). */
  angularVelocity: number;
  /** Angular acceleration in degrees per second squared. */
  angularAcceleration: number;
  /** Interpolated image positions, for overlay drawing. */
  vertex: Point;
  armA: Point;
  armB: Point;
  /** True when computed on the calibrated plane, false for image px. */
  calibrated: boolean;
  /** 'invalid' when a point is airborne/off-plane: image angle shown. */
  planeValidity: 'valid' | 'invalid' | null;
}

export interface AngleOptions {
  /** Smoothing window applied to each track first; default 5. */
  smoothingWindow?: number;
  /** Image size for aspect-correct image-plane angles. */
  imageWidth?: number;
  imageHeight?: number;
  /** Calibrated plane size for airborne-point validity. */
  planeSize?: PlaneSpec | null;
}

function findTrack(tracks: readonly Track[], id: string): Track | null {
  return tracks.find((track) => track.id === id) ?? null;
}

/** The three referenced tracks, or null when any reference is broken. */
export function resolveAngleTracks(
  angle: TrackedAngle,
  tracks: readonly Track[],
): { vertex: Track; armA: Track; armB: Track } | null {
  const vertex = findTrack(tracks, angle.vertexTrackId);
  const armA = findTrack(tracks, angle.armATrackId);
  const armB = findTrack(tracks, angle.armBTrackId);
  if (!vertex || !armA || !armB) return null;
  return { vertex, armA, armB };
}

/**
 * Angle at one instant, interpolating each track (smoothed). Null
 * outside the common sampled range of the three tracks or when a
 * mapped point is degenerate.
 */
export function angleAtTime(
  angle: TrackedAngle,
  tracks: readonly Track[],
  homography: Homography | null,
  time: number,
  options: AngleOptions = {},
): AngleSample | null {
  const resolved = resolveAngleTracks(angle, tracks);
  if (!resolved) return null;
  const window = options.smoothingWindow ?? 5;
  const imageWidth = options.imageWidth && options.imageWidth > 0 ? options.imageWidth : 1920;
  const imageHeight =
    options.imageHeight && options.imageHeight > 0 ? options.imageHeight : 1080;
  const points: Point[] = [];
  for (const track of [resolved.vertex, resolved.armA, resolved.armB]) {
    const point = interpolateAt(smoothSamples(track.samples, window), time);
    if (!point) return null;
    points.push(point);
  }
  const [vertex, armA, armB] = points as [Point, Point, Point];
  const planePoints = homography
    ? points.map((p) => applyHomography(homography, p))
    : null;
  const planeValidity = homography
    ? points.every(
        (p, i) =>
          classifyPlanePoint(homography, p, planePoints?.[i] ?? null, options.planeSize) ===
          'valid',
      )
      ? ('valid' as const)
      : ('invalid' as const)
    : null;
  const usePlane = homography !== null && planeValidity === 'valid';
  const map = (p: Point, i: number): Point | null =>
    usePlane
      ? (planePoints?.[i] ?? null)
      : { x: p.x * imageWidth, y: p.y * imageHeight };
  const mappedVertex = map(vertex, 0);
  const mappedA = map(armA, 1);
  const mappedB = map(armB, 2);
  if (!mappedVertex || !mappedA || !mappedB) return null;
  const degrees = angleDegrees(mappedVertex, mappedA, mappedB, angle.reflex);
  if (degrees === null) return null;
  return {
    time,
    degrees,
    angularVelocity: 0,
    angularAcceleration: 0,
    vertex,
    armA,
    armB,
    calibrated: usePlane,
    planeValidity,
  };
}

/**
 * Angle series over the common sampled range of the three tracks:
 * evaluated at the union of their sample times inside the overlap,
 * with angular velocity/acceleration by central differences (same
 * scheme as trackKinematics).
 */
export function angleSeries(
  angle: TrackedAngle,
  tracks: readonly Track[],
  homography: Homography | null,
  options: AngleOptions = {},
): AngleSample[] {
  const resolved = resolveAngleTracks(angle, tracks);
  if (!resolved) return [];
  const trio = [resolved.vertex, resolved.armA, resolved.armB];
  if (trio.some((track) => track.samples.length === 0)) return [];
  const start = Math.max(...trio.map((t) => (t.samples[0] as { time: number }).time));
  const end = Math.min(
    ...trio.map((t) => (t.samples[t.samples.length - 1] as { time: number }).time),
  );
  if (end < start) return [];
  const times = new Set<number>();
  for (const track of trio) {
    for (const sample of track.samples) {
      if (sample.time >= start && sample.time <= end) times.add(sample.time);
    }
  }
  const samples: AngleSample[] = [];
  for (const time of [...times].sort((a, b) => a - b)) {
    const sample = angleAtTime(angle, tracks, homography, time, options);
    if (sample) samples.push(sample);
  }
  const velocities = samples.map((sample, i) => {
    const prev = samples[i - 1];
    const next = samples[i + 1];
    if (prev && next && next.time > prev.time) {
      return (next.degrees - prev.degrees) / (next.time - prev.time);
    }
    if (next && next.time > sample.time) {
      return (next.degrees - sample.degrees) / (next.time - sample.time);
    }
    if (prev && sample.time > prev.time) {
      return (sample.degrees - prev.degrees) / (sample.time - prev.time);
    }
    return 0;
  });
  return samples.map((sample, i) => {
    const velocity = velocities[i] as number;
    const prev = samples[i - 1];
    const next = samples[i + 1];
    let acceleration = 0;
    if (prev && next && next.time > prev.time) {
      acceleration =
        ((velocities[i + 1] as number) - (velocities[i - 1] as number)) /
        (next.time - prev.time);
    } else if (next && next.time > sample.time) {
      acceleration =
        ((velocities[i + 1] as number) - velocity) / (next.time - sample.time);
    } else if (prev && sample.time > prev.time) {
      acceleration =
        (velocity - (velocities[i - 1] as number)) / (sample.time - prev.time);
    }
    return { ...sample, angularVelocity: velocity, angularAcceleration: acceleration };
  });
}

/** Interpolated angle value at a time from a computed series. */
export function angleValueAt(
  series: readonly AngleSample[],
  time: number,
): number | null {
  if (series.length === 0) return null;
  const first = series[0] as AngleSample;
  const last = series[series.length - 1] as AngleSample;
  if (time < first.time || time > last.time) return null;
  for (let i = 0; i + 1 < series.length; i++) {
    const a = series[i] as AngleSample;
    const b = series[i + 1] as AngleSample;
    if (time >= a.time && time <= b.time) {
      if (b.time === a.time) return a.degrees;
      const f = (time - a.time) / (b.time - a.time);
      return a.degrees + (b.degrees - a.degrees) * f;
    }
  }
  return last.degrees;
}

export interface AngleAnglePoint {
  time: number;
  x: number;
  y: number;
}

/**
 * Angle-angle diagram data: both angles evaluated at the union of
 * their series times inside the common range.
 */
export function angleAnglePoints(
  seriesX: readonly AngleSample[],
  seriesY: readonly AngleSample[],
): AngleAnglePoint[] {
  if (seriesX.length === 0 || seriesY.length === 0) return [];
  const start = Math.max(
    (seriesX[0] as AngleSample).time,
    (seriesY[0] as AngleSample).time,
  );
  const end = Math.min(
    (seriesX[seriesX.length - 1] as AngleSample).time,
    (seriesY[seriesY.length - 1] as AngleSample).time,
  );
  if (end < start) return [];
  const times = new Set<number>();
  for (const sample of [...seriesX, ...seriesY]) {
    if (sample.time >= start && sample.time <= end) times.add(sample.time);
  }
  const points: AngleAnglePoint[] = [];
  for (const time of [...times].sort((a, b) => a - b)) {
    const x = angleValueAt(seriesX, time);
    const y = angleValueAt(seriesY, time);
    if (x !== null && y !== null) points.push({ time, x, y });
  }
  return points;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function fmt(value: number, digits = 3): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '';
}

/**
 * CSV for tracked angles: one row per series sample with angle,
 * angular velocity/acceleration and whether the value is a
 * calibrated plane angle or an image-plane angle.
 */
export function anglesToCsv(
  angles: readonly TrackedAngle[],
  tracks: readonly Track[],
  homography: Homography | null,
  fps: number,
  options: AngleOptions = {},
): string {
  const header = [
    'angle_id', 'angle_name', 'time_s', 'frame', 'angle_deg',
    'angular_velocity_deg_s', 'angular_acceleration_deg_s2',
    'reflex', 'calibrated',
    'vertex_track_id', 'arm_a_track_id', 'arm_b_track_id', 'plane_validity',
  ];
  const lines = [header.join(',')];
  for (const angle of angles) {
    for (const sample of angleSeries(angle, tracks, homography, options)) {
      lines.push(
        [
          csvCell(angle.id),
          csvCell(angle.name),
          fmt(sample.time),
          fps > 0 ? Math.round(sample.time * fps) : '',
          fmt(sample.degrees, 2),
          fmt(sample.angularVelocity, 2),
          fmt(sample.angularAcceleration, 2),
          angle.reflex ? 1 : 0,
          sample.calibrated ? 1 : 0,
          csvCell(angle.vertexTrackId),
          csvCell(angle.armATrackId),
          csvCell(angle.armBTrackId),
          sample.planeValidity ?? '',
        ].join(','),
      );
    }
  }
  return lines.join('\n') + '\n';
}
