// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Generic ground-plane model for calibration. Kinetika is a general
 * sports motion-analysis app (like Kinovea), not tied to one sport: a
 * plane is just a rectangle of known size in meters, with optional
 * preset markings. Coordinates: x along the length (0..width), y along
 * the depth (0..height), origin at one corner.
 */

import type { Point } from './homography';

export interface PlaneSpec {
  /** Length along x, meters. */
  width: number;
  /** Depth along y, meters. */
  height: number;
}

export interface PlanePreset extends PlaneSpec {
  id: string;
}

/**
 * Court orientation in the image (maintainer feedback 2026-12-18):
 * the camera is often behind a baseline, so the field's long axis
 * runs vertically in frame instead of horizontally. Orientation is
 * the rotation, in degrees, of the canonical plane frame (length
 * along x) into the oriented frame calibration points are stored
 * in: 90/270 swap the width/height roles. Absent in older project
 * files = 0 (horizontal).
 */
export type PlaneOrientation = 0 | 90 | 180 | 270;

export function isPlaneOrientation(value: unknown): value is PlaneOrientation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

export function nextOrientation(
  orientation: PlaneOrientation,
): PlaneOrientation {
  return ((orientation + 90) % 360) as PlaneOrientation;
}

/** Plane size in the oriented frame (width/height swap at 90/270). */
export function orientedPlaneSpec(
  spec: PlaneSpec,
  orientation: PlaneOrientation,
): PlaneSpec {
  return orientation === 90 || orientation === 270
    ? { width: spec.height, height: spec.width }
    : { width: spec.width, height: spec.height };
}

/** Canonical plane point -> oriented frame. */
export function rotatePlanePoint(
  point: Point,
  spec: PlaneSpec,
  orientation: PlaneOrientation,
): Point {
  const { width: w, height: h } = spec;
  switch (orientation) {
    case 90:
      return { x: h - point.y, y: point.x };
    case 180:
      return { x: w - point.x, y: h - point.y };
    case 270:
      return { x: point.y, y: w - point.x };
    default:
      return { x: point.x, y: point.y };
  }
}

/** Oriented-frame point -> canonical plane point. */
export function unrotatePlanePoint(
  point: Point,
  spec: PlaneSpec,
  orientation: PlaneOrientation,
): Point {
  const { width: w, height: h } = spec;
  switch (orientation) {
    case 90:
      return { x: point.y, y: h - point.x };
    case 180:
      return { x: w - point.x, y: h - point.y };
    case 270:
      return { x: w - point.y, y: point.x };
    default:
      return { x: point.x, y: point.y };
  }
}

/**
 * Remap a stored calibration point's plane coordinates when the
 * orientation changes: image position untouched, plane coordinates
 * rotated consistently so the homography fit (and every distance
 * measured through it) stays valid.
 */
export function remapPlanePoint(
  point: Point,
  spec: PlaneSpec,
  from: PlaneOrientation,
  to: PlaneOrientation,
): Point {
  return rotatePlanePoint(unrotatePlanePoint(point, spec, from), spec, to);
}

/** Common playing surfaces; dimensions are editable after choosing one. */
export const PLANE_PRESETS: readonly PlanePreset[] = [
  { id: 'volleyball', width: 18, height: 9 },
  { id: 'basketball', width: 28, height: 15 },
  { id: 'futsal', width: 40, height: 20 },
  { id: 'tennis-doubles', width: 23.77, height: 10.97 },
  { id: 'soccer', width: 105, height: 68 },
  { id: 'custom', width: 10, height: 10 },
];

export function planePreset(id: string): PlanePreset {
  return PLANE_PRESETS.find((p) => p.id === id) ?? (PLANE_PRESETS[PLANE_PRESETS.length - 1] as PlanePreset);
}

export interface CalibrationTarget {
  id: string;
  plane: Point;
  /** True for the 4 mandatory corners. */
  corner: boolean;
}

/**
 * Guided calibration targets in click order for a plane: the 4 corners,
 * then optional edge points (quarter and half positions on both long
 * edges) that improve the least-squares fit.
 */
export function calibrationTargets(spec: PlaneSpec): CalibrationTarget[] {
  const { width: w, height: h } = spec;
  const corners: CalibrationTarget[] = [
    { id: 'corner-0-0', plane: { x: 0, y: 0 }, corner: true },
    { id: 'corner-w-0', plane: { x: w, y: 0 }, corner: true },
    { id: 'corner-w-h', plane: { x: w, y: h }, corner: true },
    { id: 'corner-0-h', plane: { x: 0, y: h }, corner: true },
  ];
  const extras: CalibrationTarget[] = [];
  for (const fraction of [0.25, 0.5, 0.75]) {
    extras.push({
      id: `edge-top-${fraction}`,
      plane: { x: w * fraction, y: 0 },
      corner: false,
    });
    extras.push({
      id: `edge-bottom-${fraction}`,
      plane: { x: w * fraction, y: h },
      corner: false,
    });
  }
  return [...corners, ...extras];
}

export interface PlaneSegment {
  from: Point;
  to: Point;
  kind: 'boundary' | 'grid';
}

/**
 * Plane boundary segments. Internal court/field markings for sport
 * presets live in courts.ts (regulation templates).
 */
export function planeLines(spec: PlaneSpec): PlaneSegment[] {
  const { width: w, height: h } = spec;
  return [
    { from: { x: 0, y: 0 }, to: { x: w, y: 0 }, kind: 'boundary' },
    { from: { x: w, y: 0 }, to: { x: w, y: h }, kind: 'boundary' },
    { from: { x: w, y: h }, to: { x: 0, y: h }, kind: 'boundary' },
    { from: { x: 0, y: h }, to: { x: 0, y: 0 }, kind: 'boundary' },
  ];
}

/**
 * Faint grid lines. Step adapts to plane size so a soccer field does not
 * draw 170 lines: 1 m up to 30 m planes, then 5 m / 10 m.
 */
export function planeGridStep(spec: PlaneSpec): number {
  const longest = Math.max(spec.width, spec.height);
  if (longest <= 30) return 1;
  if (longest <= 60) return 5;
  return 10;
}

export function planeGridLines(spec: PlaneSpec): PlaneSegment[] {
  const step = planeGridStep(spec);
  const segments: PlaneSegment[] = [];
  for (let x = step; x < spec.width; x += step) {
    segments.push({ from: { x, y: 0 }, to: { x, y: spec.height }, kind: 'grid' });
  }
  for (let y = step; y < spec.height; y += step) {
    segments.push({ from: { x: 0, y }, to: { x: spec.width, y }, kind: 'grid' });
  }
  return segments;
}

export function isInsidePlane(spec: PlaneSpec, p: Point): boolean {
  return p.x >= 0 && p.x <= spec.width && p.y >= 0 && p.y <= spec.height;
}
