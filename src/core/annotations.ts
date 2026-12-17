// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure annotation model and measurements.
 *
 * Points are normalized image coordinates (0..1). Each annotation is
 * anchored at a keyframe time and stays visible until `endTime`
 * (null = visible from its time onward). When a plane homography is
 * available, measurements are real meters/degrees on the calibrated plane;
 * otherwise they fall back to image pixels (aspect-corrected).
 */

import {
  applyHomography,
  type Homography,
  type Point,
} from './homography';

export type AnnotationType = 'marker' | 'line' | 'angle' | 'freehand' | 'text';

export interface Annotation {
  id: string;
  type: AnnotationType;
  /** Normalized image points. Angle: [armA, vertex, armB]. */
  points: Point[];
  /** Keyframe time in seconds. */
  time: number;
  /** Visible until this time (seconds); null = from `time` onward. */
  endTime: number | null;
  color: string;
  /** Label for text annotations (and optional name for the others). */
  text?: string;
}

/** Points needed to complete each tool. Freehand is open-ended. */
export const TOOL_POINT_COUNT: Record<AnnotationType, number> = {
  marker: 1,
  line: 2,
  angle: 3,
  freehand: Number.POSITIVE_INFINITY,
  text: 1,
};

export const ANNOTATION_COLORS = [
  '#f5a623', // amber (brand accent)
  '#ff5252', // red
  '#40c4ff', // light blue
  '#69f0ae', // green
  '#ffffff', // white
  '#e040fb', // magenta
] as const;

let idCounter = 0;

/** Monotonic, collision-safe-enough local id (no server, no uploads). */
export function newAnnotationId(now = Date.now()): string {
  idCounter += 1;
  return `ann-${now.toString(36)}-${idCounter.toString(36)}`;
}

export function isVisibleAt(annotation: Annotation, time: number): boolean {
  if (time < annotation.time) return false;
  return annotation.endTime === null || time <= annotation.endTime;
}

export function visibleAnnotations(
  annotations: Annotation[],
  time: number,
): Annotation[] {
  return annotations.filter((a) => isVisibleAt(a, time));
}

/** Translate every point by a normalized delta (select/move tool). */
export function translateAnnotation(
  annotation: Annotation,
  dx: number,
  dy: number,
): Annotation {
  return {
    ...annotation,
    points: annotation.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
  };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Distance from a point to a segment, all in the same coordinate space. */
export function pointSegmentDistance(p: Point, a: Point, b: Point): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lengthSq = abx * abx + aby * aby;
  if (lengthSq === 0) return distance(p, a);
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lengthSq),
  );
  return distance(p, { x: a.x + t * abx, y: a.y + t * aby });
}

/**
 * Hit test in normalized coordinates. `tolerance` is in normalized units
 * of the x axis; y is scaled by `aspect` (width/height) so the tolerance
 * feels circular on screen. Returns the closest annotation within range.
 */
export function hitTestAnnotation(
  annotations: Annotation[],
  point: Point,
  tolerance: number,
  aspect: number,
): Annotation | null {
  const scaled = (p: Point): Point => ({ x: p.x, y: p.y / Math.max(aspect, 1e-6) });
  const target = scaled(point);
  let best: Annotation | null = null;
  let bestDist = tolerance;
  for (const annotation of annotations) {
    const pts = annotation.points.map(scaled);
    let dist: number;
    if (pts.length === 1) {
      dist = distance(target, pts[0] as Point);
    } else {
      dist = Number.POSITIVE_INFINITY;
      for (let i = 0; i + 1 < pts.length; i++) {
        dist = Math.min(dist, pointSegmentDistance(target, pts[i] as Point, pts[i + 1] as Point));
      }
      // Angle arms are vertex-centered: also test the closing segment.
      if (annotation.type === 'angle' && pts.length === 3) {
        dist = Math.min(dist, distance(target, pts[1] as Point));
      }
    }
    if (dist <= bestDist) {
      bestDist = dist;
      best = annotation;
    }
  }
  return best;
}

/** Index of the annotation point nearest to `point`, or -1 when far. */
export function nearestPointIndex(
  annotation: Annotation,
  point: Point,
  tolerance: number,
  aspect: number,
): number {
  const scaleY = 1 / Math.max(aspect, 1e-6);
  let best = -1;
  let bestDist = tolerance;
  annotation.points.forEach((p, index) => {
    const dist = Math.hypot(p.x - point.x, (p.y - point.y) * scaleY);
    if (dist <= bestDist) {
      bestDist = dist;
      best = index;
    }
  });
  return best;
}

export interface Measurement {
  value: number;
  unit: 'm' | 'px' | 'deg';
  /** True when the value comes from the calibrated calibrated plane. */
  calibrated: boolean;
}

/**
 * Measure an annotation: line/freehand length, angle at the vertex.
 * With a homography, points are mapped to plane meters first; without
 * one, normalized points are scaled to image pixels. Markers/text have
 * no measurement.
 */
export function measureAnnotation(
  annotation: Annotation,
  homography: Homography | null,
  imageWidth: number,
  imageHeight: number,
): Measurement | null {
  const pts: Point[] = [];
  for (const p of annotation.points) {
    if (homography) {
      const plane = applyHomography(homography, p);
      if (!plane) return null;
      pts.push(plane);
    } else {
      pts.push({ x: p.x * imageWidth, y: p.y * imageHeight });
    }
  }
  const unit = homography ? 'm' : 'px';
  if (annotation.type === 'line' && pts.length >= 2) {
    return { value: distance(pts[0] as Point, pts[1] as Point), unit, calibrated: homography !== null };
  }
  if (annotation.type === 'freehand' && pts.length >= 2) {
    let total = 0;
    for (let i = 0; i + 1 < pts.length; i++) total += distance(pts[i] as Point, pts[i + 1] as Point);
    return { value: total, unit, calibrated: homography !== null };
  }
  if (annotation.type === 'angle' && pts.length >= 3) {
    const [a, vertex, b] = pts as [Point, Point, Point];
    const v1 = { x: a.x - vertex.x, y: a.y - vertex.y };
    const v2 = { x: b.x - vertex.x, y: b.y - vertex.y };
    const n1 = Math.hypot(v1.x, v1.y);
    const n2 = Math.hypot(v2.x, v2.y);
    if (n1 === 0 || n2 === 0) return null;
    const cos = Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (n1 * n2)));
    return {
      value: (Math.acos(cos) * 180) / Math.PI,
      unit: 'deg',
      calibrated: homography !== null,
    };
  }
  return null;
}
