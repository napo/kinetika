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
  /** Vertical marking lines at these x positions (meters), if trivial. */
  markingLinesX: readonly number[];
  /** Horizontal marking lines at these y positions (meters), if trivial. */
  markingLinesY: readonly number[];
}

/** Common playing surfaces; dimensions are editable after choosing one. */
export const PLANE_PRESETS: readonly PlanePreset[] = [
  { id: 'volleyball', width: 18, height: 9, markingLinesX: [6, 9, 12], markingLinesY: [] },
  { id: 'basketball', width: 28, height: 15, markingLinesX: [14], markingLinesY: [] },
  { id: 'futsal', width: 40, height: 20, markingLinesX: [20], markingLinesY: [] },
  { id: 'tennis-doubles', width: 23.77, height: 10.97, markingLinesX: [11.885], markingLinesY: [] },
  { id: 'soccer', width: 105, height: 68, markingLinesX: [52.5], markingLinesY: [] },
  { id: 'custom', width: 10, height: 10, markingLinesX: [], markingLinesY: [] },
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
  kind: 'boundary' | 'marking' | 'grid';
}

/** Strong lines: plane boundary plus preset markings. */
export function planeLines(spec: PlaneSpec, preset?: PlanePreset): PlaneSegment[] {
  const { width: w, height: h } = spec;
  const segments: PlaneSegment[] = [
    { from: { x: 0, y: 0 }, to: { x: w, y: 0 }, kind: 'boundary' },
    { from: { x: w, y: 0 }, to: { x: w, y: h }, kind: 'boundary' },
    { from: { x: w, y: h }, to: { x: 0, y: h }, kind: 'boundary' },
    { from: { x: 0, y: h }, to: { x: 0, y: 0 }, kind: 'boundary' },
  ];
  // Markings only make sense at the preset's own size.
  if (preset && preset.width === w && preset.height === h) {
    for (const x of preset.markingLinesX) {
      segments.push({ from: { x, y: 0 }, to: { x, y: h }, kind: 'marking' });
    }
    for (const y of preset.markingLinesY) {
      segments.push({ from: { x: 0, y }, to: { x: w, y }, kind: 'marking' });
    }
  }
  return segments;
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
