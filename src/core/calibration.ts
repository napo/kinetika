// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure calibration models beyond the plane homography (phase 8b):
 * line (1D) calibration — one known distance in the image gives a
 * metres-per-pixel scale — and plane-calibration quality feedback
 * (per-point reprojection residuals, coverage, degeneracy warnings).
 *
 * Line calibration assumes the measured motion happens parallel to
 * the image plane at roughly the depth of the reference distance;
 * it cannot correct perspective. The UI states this honestly.
 */

import {
  applyHomography,
  invertHomography,
  type Homography,
  type Point,
} from './homography';

/** Which calibration drives measurements for a pane. */
export type CalibrationMode = 'none' | 'line' | 'plane';

export function isCalibrationMode(value: unknown): value is CalibrationMode {
  return value === 'none' || value === 'line' || value === 'plane';
}

/** One known distance: two normalized image points and its length. */
export interface LineCalibration {
  a: Point;
  b: Point;
  /** Known distance between a and b, metres. */
  meters: number;
}

export interface LineScale {
  /** Reference distance in image pixels. */
  pixelLength: number;
  metersPerPixel: number;
  pixelsPerMeter: number;
}

/** Below this reference length, click error dominates the scale. */
export const MIN_RELIABLE_LINE_PIXELS = 80;

/** Pixel distance between two normalized points at a given image size. */
export function pixelDistance(
  a: Point,
  b: Point,
  imageWidth: number,
  imageHeight: number,
): number {
  return Math.hypot((b.x - a.x) * imageWidth, (b.y - a.y) * imageHeight);
}

/** Scale implied by a line calibration; null when degenerate. */
export function lineCalibrationScale(
  line: LineCalibration | null,
  imageWidth: number,
  imageHeight: number,
): LineScale | null {
  if (!line || !(line.meters > 0) || !(imageWidth > 0) || !(imageHeight > 0)) {
    return null;
  }
  const pixelLength = pixelDistance(line.a, line.b, imageWidth, imageHeight);
  if (!(pixelLength > 0) || !Number.isFinite(pixelLength)) return null;
  return {
    pixelLength,
    metersPerPixel: line.meters / pixelLength,
    pixelsPerMeter: pixelLength / line.meters,
  };
}

export type LineCalibrationWarning = 'invalid' | 'tooShort';

export interface LineCalibrationQuality {
  scale: LineScale | null;
  warnings: LineCalibrationWarning[];
}

export function assessLineCalibration(
  line: LineCalibration | null,
  imageWidth: number,
  imageHeight: number,
): LineCalibrationQuality {
  const scale = lineCalibrationScale(line, imageWidth, imageHeight);
  if (!scale) return { scale: null, warnings: line ? ['invalid'] : [] };
  return {
    scale,
    warnings: scale.pixelLength < MIN_RELIABLE_LINE_PIXELS ? ['tooShort'] : [],
  };
}

/** Structural shape of a plane calibration point (see project.ts). */
export interface CalibrationPointLike {
  targetId: string;
  image: Point;
  plane: Point;
}

export interface CalibrationResidual {
  targetId: string;
  /** |mapped plane point - known plane point|, metres. */
  planeErrorM: number;
  /**
   * |reprojected image point - clicked point| in image pixels,
   * null when the inverse mapping is degenerate.
   */
  imageErrorPx: number | null;
}

/** Per-point reprojection residuals of a plane calibration. */
export function calibrationResiduals(
  points: readonly CalibrationPointLike[],
  homography: Homography,
  imageWidth: number,
  imageHeight: number,
): CalibrationResidual[] {
  const inverse = invertHomography(homography);
  const residuals: CalibrationResidual[] = [];
  for (const point of points) {
    const mapped = applyHomography(homography, point.image);
    if (!mapped) continue;
    const reprojected = inverse ? applyHomography(inverse, point.plane) : null;
    residuals.push({
      targetId: point.targetId,
      planeErrorM: Math.hypot(mapped.x - point.plane.x, mapped.y - point.plane.y),
      imageErrorPx: reprojected
        ? pixelDistance(reprojected, point.image, imageWidth, imageHeight)
        : null,
    });
  }
  return residuals;
}

/** Convex hull (Andrew monotone chain), points in counter-clockwise order. */
export function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const cross = (o: Point, a: Point, b: Point): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2] as Point, lower[lower.length - 1] as Point, point) <= 0
    ) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const point = sorted[i] as Point;
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2] as Point, upper[upper.length - 1] as Point, point) <= 0
    ) {
      upper.pop();
    }
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Polygon area (absolute), same squared units as the points. */
export function polygonArea(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as Point;
    const b = points[(i + 1) % points.length] as Point;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

export type PlaneCalibrationWarning =
  | 'tooFewPoints'
  | 'degenerate'
  | 'nearCollinear'
  | 'tinyCoverage'
  | 'highResidual';

export interface PlaneCalibrationQuality {
  residuals: CalibrationResidual[];
  /** Mean / max / RMS plane residual in metres (null without a fit). */
  meanM: number | null;
  maxM: number | null;
  rmsM: number | null;
  /** Convex-hull area of clicked points as a fraction of the image. */
  coverage: number;
  warnings: PlaneCalibrationWarning[];
}

/** Hull coverage below this fraction of the image extrapolates badly. */
export const MIN_PLANE_COVERAGE = 0.03;
/** PCA variance ratio below this means the points hug a line. */
export const MIN_COLLINEARITY_RATIO = 0.01;

/**
 * Quality assessment of a plane calibration: residuals when a
 * homography exists, plus geometric warnings that hold even before
 * the fit succeeds. `planeDiagonalM` scales the residual warning.
 */
export function assessPlaneCalibration(
  points: readonly CalibrationPointLike[],
  homography: Homography | null,
  imageWidth: number,
  imageHeight: number,
  planeDiagonalM = 0,
): PlaneCalibrationQuality {
  const warnings: PlaneCalibrationWarning[] = [];
  const imagePoints = points.map((p) => p.image);
  const coverage = polygonArea(convexHull(imagePoints));
  if (points.length < 4) warnings.push('tooFewPoints');
  else if (!homography) warnings.push('degenerate');
  if (points.length >= 3) {
    // PCA on aspect-corrected coordinates: a tiny minor/major
    // variance ratio means near-collinear clicks.
    const aspect = imageHeight > 0 ? imageWidth / imageHeight : 1;
    const corrected = imagePoints.map((p) => ({ x: p.x, y: p.y / Math.max(aspect, 1e-6) }));
    const cx = corrected.reduce((s, p) => s + p.x, 0) / corrected.length;
    const cy = corrected.reduce((s, p) => s + p.y, 0) / corrected.length;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const p of corrected) {
      sxx += (p.x - cx) ** 2;
      syy += (p.y - cy) ** 2;
      sxy += (p.x - cx) * (p.y - cy);
    }
    const trace = sxx + syy;
    const det = sxx * syy - sxy * sxy;
    const discriminant = Math.sqrt(Math.max(0, trace * trace / 4 - det));
    const major = trace / 2 + discriminant;
    const minor = trace / 2 - discriminant;
    if (major > 0 && minor / major < MIN_COLLINEARITY_RATIO) {
      warnings.push('nearCollinear');
    }
    if (coverage < MIN_PLANE_COVERAGE) warnings.push('tinyCoverage');
  }
  const residuals = homography
    ? calibrationResiduals(points, homography, imageWidth, imageHeight)
    : [];
  let meanM: number | null = null;
  let maxM: number | null = null;
  let rmsM: number | null = null;
  if (residuals.length > 0) {
    meanM = residuals.reduce((s, r) => s + r.planeErrorM, 0) / residuals.length;
    maxM = Math.max(...residuals.map((r) => r.planeErrorM));
    rmsM = Math.sqrt(
      residuals.reduce((s, r) => s + r.planeErrorM ** 2, 0) / residuals.length,
    );
    const threshold = Math.max(0.15, planeDiagonalM * 0.01);
    if (maxM > threshold) warnings.push('highResidual');
  }
  return { residuals, meanM, maxM, rmsM, coverage, warnings };
}
