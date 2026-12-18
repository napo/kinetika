// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure segment model (phase 8b): a body/object segment connecting
 * two existing point tracks (referenced by id, like tracked angles),
 * drawn as a stick figure at the playhead. Length is measured on the
 * calibrated plane when a homography exists, scaled by line (1D)
 * calibration when that is active, and falls back to image pixels —
 * the unit and calibration kind travel with every sample so the UI
 * can label them honestly.
 *
 * Center of mass is an explicitly labeled ESTIMATE over the segments
 * that carry a mass fraction: each segment contributes its mass at
 * `comFraction` along from->to, normalized by the total assigned
 * mass (so a partial chain estimates the CoM of the included parts
 * only). The human preset uses the male segment parameters of
 * de Leva (1996), "Adjustments to Zatsiorsky-Seluyanov's segment
 * inertia parameters", J Biomech 29(9):1223-1230 — population
 * averages, not measurements of the person on video.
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

export interface TrackedSegment {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  fromTrackId: string;
  toTrackId: string;
  /**
   * Fraction of total body mass assigned to this segment (0..1),
   * for the CoM estimate. Absent = excluded from the estimate.
   */
  massFraction?: number;
  /** CoM position along from->to (0..1); default 0.5. */
  comFraction?: number;
}

let segmentCounter = 0;

export function newSegmentId(now = Date.now()): string {
  segmentCounter += 1;
  return `seg-${now.toString(36)}-${segmentCounter.toString(36)}`;
}

export function emptyTrackedSegment(
  name: string,
  color: string,
  fromTrackId: string,
  toTrackId: string,
): TrackedSegment {
  return {
    id: newSegmentId(),
    name,
    color,
    visible: true,
    fromTrackId,
    toTrackId,
  };
}

export type SegmentCalibration = 'plane' | 'line' | 'none';

export interface SegmentSample {
  time: number;
  /** Interpolated normalized image positions, for overlay drawing. */
  from: Point;
  to: Point;
  /** Segment length in `unit`. */
  length: number;
  unit: 'm' | 'px';
  calibration: SegmentCalibration;
  /**
   * Angle vs horizontal in degrees. Image/line: inclination above
   * the image horizontal (positive when `to` is higher on screen).
   * Plane: direction angle in plane coordinates, atan2(dy, dx).
   */
  angleDeg: number;
  /** 'invalid' when an endpoint is airborne/off-plane: image values. */
  planeValidity: 'valid' | 'invalid' | null;
}

export interface SegmentOptions {
  smoothingWindow?: number;
  imageWidth?: number;
  imageHeight?: number;
  /** Line-calibration scale; ignored when a homography is given. */
  lineMetersPerPixel?: number | null;
  /** Calibrated plane size for airborne-point validity. */
  planeSize?: PlaneSpec | null;
}

function findTrack(tracks: readonly Track[], id: string): Track | null {
  return tracks.find((track) => track.id === id) ?? null;
}

export function resolveSegmentTracks(
  segment: TrackedSegment,
  tracks: readonly Track[],
): { from: Track; to: Track } | null {
  const from = findTrack(tracks, segment.fromTrackId);
  const to = findTrack(tracks, segment.toTrackId);
  if (!from || !to) return null;
  return { from, to };
}

function mappedPoints(
  from: Point,
  to: Point,
  homography: Homography | null,
  options: SegmentOptions,
): {
  a: Point; b: Point; unit: 'm' | 'px'; calibration: SegmentCalibration;
  planeValidity: 'valid' | 'invalid' | null;
} | null {
  if (homography) {
    const a = applyHomography(homography, from);
    const b = applyHomography(homography, to);
    const valid =
      classifyPlanePoint(homography, from, a, options.planeSize) === 'valid' &&
      classifyPlanePoint(homography, to, b, options.planeSize) === 'valid';
    if (valid && a && b) {
      return { a, b, unit: 'm', calibration: 'plane', planeValidity: 'valid' };
    }
    // Airborne/off-plane endpoint: fall through to image pixels,
    // labeled invalid instead of extrapolated plane metres.
    const width = options.imageWidth && options.imageWidth > 0 ? options.imageWidth : 1920;
    const height = options.imageHeight && options.imageHeight > 0 ? options.imageHeight : 1080;
    return {
      a: { x: from.x * width, y: from.y * height },
      b: { x: to.x * width, y: to.y * height },
      unit: 'px', calibration: 'none', planeValidity: 'invalid',
    };
  }
  const width = options.imageWidth && options.imageWidth > 0 ? options.imageWidth : 1920;
  const height =
    options.imageHeight && options.imageHeight > 0 ? options.imageHeight : 1080;
  const scale = options.lineMetersPerPixel;
  const factor = scale && scale > 0 ? scale : 1;
  return {
    a: { x: from.x * width * factor, y: from.y * height * factor },
    b: { x: to.x * width * factor, y: to.y * height * factor },
    unit: scale && scale > 0 ? 'm' : 'px',
    calibration: scale && scale > 0 ? 'line' : 'none',
    planeValidity: null,
  };
}

/** Segment geometry at one instant; null outside the common range. */
export function segmentAtTime(
  segment: TrackedSegment,
  tracks: readonly Track[],
  homography: Homography | null,
  time: number,
  options: SegmentOptions = {},
): SegmentSample | null {
  const resolved = resolveSegmentTracks(segment, tracks);
  if (!resolved) return null;
  const window = options.smoothingWindow ?? 5;
  const from = interpolateAt(smoothSamples(resolved.from.samples, window), time);
  const to = interpolateAt(smoothSamples(resolved.to.samples, window), time);
  if (!from || !to) return null;
  const mapped = mappedPoints(from, to, homography, options);
  if (!mapped) return null;
  const dx = mapped.b.x - mapped.a.x;
  const dy = mapped.b.y - mapped.a.y;
  const angleDeg =
    mapped.calibration === 'plane'
      ? (Math.atan2(dy, dx) * 180) / Math.PI
      : (Math.atan2(-dy, dx) * 180) / Math.PI;
  return {
    time,
    from,
    to,
    length: Math.hypot(dx, dy),
    unit: mapped.unit,
    calibration: mapped.calibration,
    angleDeg,
    planeValidity: mapped.planeValidity,
  };
}

/** Segment series over the common sampled range of its two tracks. */
export function segmentSeries(
  segment: TrackedSegment,
  tracks: readonly Track[],
  homography: Homography | null,
  options: SegmentOptions = {},
): SegmentSample[] {
  const resolved = resolveSegmentTracks(segment, tracks);
  if (!resolved) return [];
  const pair = [resolved.from, resolved.to];
  if (pair.some((track) => track.samples.length === 0)) return [];
  const start = Math.max(...pair.map((t) => (t.samples[0] as { time: number }).time));
  const end = Math.min(
    ...pair.map((t) => (t.samples[t.samples.length - 1] as { time: number }).time),
  );
  if (end < start) return [];
  const times = new Set<number>();
  for (const track of pair) {
    for (const sample of track.samples) {
      if (sample.time >= start && sample.time <= end) times.add(sample.time);
    }
  }
  const samples: SegmentSample[] = [];
  for (const time of [...times].sort((a, b) => a - b)) {
    const sample = segmentAtTime(segment, tracks, homography, time, options);
    if (sample) samples.push(sample);
  }
  return samples;
}

export interface CenterOfMassEstimate {
  /** Estimated CoM in normalized image coordinates (overlay). */
  image: Point;
  /** Estimated CoM in plane metres, when plane-calibrated. */
  plane: Point | null;
  /** Total assigned mass fraction the estimate is normalized by. */
  totalMassFraction: number;
  /** Segments that contributed at this instant. */
  segmentCount: number;
}

/**
 * Mass-weighted CoM estimate over segments carrying a mass fraction,
 * normalized by their total assigned mass. Null when no segment
 * contributes at this instant. This is a population-average model,
 * not a measurement — label it as an estimate wherever shown.
 */
export function centerOfMassAtTime(
  segments: readonly TrackedSegment[],
  tracks: readonly Track[],
  homography: Homography | null,
  time: number,
  options: SegmentOptions = {},
): CenterOfMassEstimate | null {
  let totalMass = 0;
  let weightedX = 0;
  let weightedY = 0;
  let count = 0;
  for (const segment of segments) {
    const mass = segment.massFraction;
    if (!segment.visible || !mass || !(mass > 0)) continue;
    const sample = segmentAtTime(segment, tracks, homography, time, options);
    if (!sample) continue;
    const f = Math.min(1, Math.max(0, segment.comFraction ?? 0.5));
    const x = sample.from.x + (sample.to.x - sample.from.x) * f;
    const y = sample.from.y + (sample.to.y - sample.from.y) * f;
    weightedX += x * mass;
    weightedY += y * mass;
    totalMass += mass;
    count += 1;
  }
  if (count === 0 || totalMass <= 0) return null;
  const image = { x: weightedX / totalMass, y: weightedY / totalMass };
  return {
    image,
    plane: homography
      ? (() => {
          const mapped = applyHomography(homography, image);
          return classifyPlanePoint(homography, image, mapped, options.planeSize) === 'valid'
            ? mapped
            : null;
        })()
      : null,
    totalMassFraction: totalMass,
    segmentCount: count,
  };
}

/**
 * Side-view human chain definitions: joint name patterns (English +
 * Italian, matched case-insensitively as substrings) and de Leva
 * (1996) male mass fraction / CoM position from the proximal end.
 */
export const HUMAN_SIDE_VIEW_CHAIN: readonly {
  fromPatterns: readonly string[];
  toPatterns: readonly string[];
  massFraction: number;
  comFraction: number;
}[] = [
  // Trunk: shoulder -> hip.
  { fromPatterns: ['shoulder', 'spalla'], toPatterns: ['hip', 'anca'], massFraction: 0.4346, comFraction: 0.4486 },
  // Upper arm: shoulder -> elbow.
  { fromPatterns: ['shoulder', 'spalla'], toPatterns: ['elbow', 'gomito'], massFraction: 0.0271, comFraction: 0.5772 },
  // Forearm: elbow -> wrist.
  { fromPatterns: ['elbow', 'gomito'], toPatterns: ['wrist', 'polso'], massFraction: 0.0162, comFraction: 0.4574 },
  // Hand: wrist -> hand.
  { fromPatterns: ['wrist', 'polso'], toPatterns: ['hand', 'mano'], massFraction: 0.0061, comFraction: 0.79 },
  // Thigh: hip -> knee.
  { fromPatterns: ['hip', 'anca'], toPatterns: ['knee', 'ginocchio'], massFraction: 0.1416, comFraction: 0.4095 },
  // Shank: knee -> ankle.
  { fromPatterns: ['knee', 'ginocchio'], toPatterns: ['ankle', 'caviglia'], massFraction: 0.0433, comFraction: 0.4459 },
  // Foot: ankle -> toe.
  { fromPatterns: ['ankle', 'caviglia'], toPatterns: ['toe', 'piede', 'alluce'], massFraction: 0.0137, comFraction: 0.4415 },
];

function trackMatching(
  tracks: readonly Track[],
  patterns: readonly string[],
): Track | null {
  return (
    tracks.find((track) => {
      const name = track.name.toLowerCase();
      return patterns.some((pattern) => name.includes(pattern));
    }) ?? null
  );
}

/**
 * Build the human side-view stick figure from tracks whose names
 * match common joint names (EN/IT). Segments already present (same
 * ordered track pair) are not duplicated. Returns only the new
 * segments; empty when no joint names match.
 */
export function buildHumanSideViewSegments(
  tracks: readonly Track[],
  existing: readonly TrackedSegment[],
  colorFor: (index: number) => string,
): TrackedSegment[] {
  const created: TrackedSegment[] = [];
  const hasPair = (fromId: string, toId: string): boolean =>
    [...existing, ...created].some(
      (segment) => segment.fromTrackId === fromId && segment.toTrackId === toId,
    );
  for (const link of HUMAN_SIDE_VIEW_CHAIN) {
    const from = trackMatching(tracks, link.fromPatterns);
    const to = trackMatching(tracks, link.toPatterns);
    if (!from || !to || from.id === to.id || hasPair(from.id, to.id)) continue;
    created.push({
      ...emptyTrackedSegment(
        `${from.name}–${to.name}`,
        colorFor(existing.length + created.length),
        from.id,
        to.id,
      ),
      massFraction: link.massFraction,
      comFraction: link.comFraction,
    });
  }
  return created;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function fmt(value: number, digits = 3): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '';
}

/** CSV for segments: one row per series sample. */
export function segmentsToCsv(
  segments: readonly TrackedSegment[],
  tracks: readonly Track[],
  homography: Homography | null,
  fps: number,
  options: SegmentOptions = {},
): string {
  const header = [
    'segment_id', 'segment_name', 'time_s', 'frame',
    'length', 'unit', 'calibration', 'angle_deg',
    'from_track_id', 'to_track_id', 'mass_fraction', 'com_fraction', 'plane_validity',
  ];
  const lines = [header.join(',')];
  for (const segment of segments) {
    for (const sample of segmentSeries(segment, tracks, homography, options)) {
      lines.push(
        [
          csvCell(segment.id),
          csvCell(segment.name),
          fmt(sample.time),
          fps > 0 ? Math.round(sample.time * fps) : '',
          fmt(sample.length, 4),
          sample.unit,
          sample.calibration,
          fmt(sample.angleDeg, 2),
          csvCell(segment.fromTrackId),
          csvCell(segment.toTrackId),
          segment.massFraction !== undefined ? fmt(segment.massFraction, 4) : '',
          segment.comFraction !== undefined ? fmt(segment.comFraction, 4) : '',
          sample.planeValidity ?? '',
        ].join(','),
      );
    }
  }
  return lines.join('\n') + '\n';
}
