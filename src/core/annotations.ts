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
 *
 * Phase 6b adds arrow, cross, ellipse, rectangle, polygon, stopwatch
 * and counter tools plus per-annotation style (line width, opacity).
 * Ellipse/rectangle points are opposite bounding-box corners; polygon
 * points are vertices in click order (closed implicitly).
 */

import {
  applyHomography,
  type Homography,
  type Point,
} from './homography';

export type AnnotationType =
  | 'marker'
  | 'line'
  | 'arrow'
  | 'cross'
  | 'angle'
  | 'ellipse'
  | 'rectangle'
  | 'polygon'
  | 'freehand'
  | 'text'
  | 'stopwatch'
  | 'counter'
  | 'spotlight'
  | 'grid';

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
  /** Stroke width in CSS pixels at 1x zoom (phase 6b style). */
  lineWidth?: number;
  /** Opacity 0..1 (phase 6b style). */
  opacity?: number;
  /** Stopwatch: start time in seconds (defaults to `time`). */
  stopwatchStart?: number;
  /** Stopwatch: stop time in seconds; null/absent = still running. */
  stopwatchEnd?: number | null;
  /** Counter: current value (defaults to 0). */
  counterValue?: number;
  /** Fade-in duration in seconds from `time` (drawing fade). */
  fadeInSec?: number;
  /** Fade-out duration in seconds before `endTime`. */
  fadeOutSec?: number;
  /** Stopwatch calibration: displayed seconds per video second. */
  stopwatchFactor?: number;
  /** Grid: number of columns/rows inside the rectangle. */
  gridCols?: number;
  gridRows?: number;
}

/** Points needed to complete each tool. Freehand/polygon are open-ended. */
export const TOOL_POINT_COUNT: Record<AnnotationType, number> = {
  marker: 1,
  line: 2,
  arrow: 2,
  cross: 1,
  angle: 3,
  ellipse: 2,
  rectangle: 2,
  polygon: Number.POSITIVE_INFINITY,
  freehand: Number.POSITIVE_INFINITY,
  text: 1,
  stopwatch: 1,
  counter: 1,
  spotlight: 2,
  grid: 2,
};

export const ANNOTATION_COLORS = [
  '#f5a623', // amber (brand accent)
  '#ff5252', // red
  '#40c4ff', // light blue
  '#69f0ae', // green
  '#ffffff', // white
  '#e040fb', // magenta
] as const;

export const DEFAULT_LINE_WIDTH = 2.5;
export const MIN_LINE_WIDTH = 1;
export const MAX_LINE_WIDTH = 10;
export const DEFAULT_OPACITY = 1;

export interface AnnotationStyle {
  color: string;
  lineWidth: number;
  opacity: number;
}

/** Effective style with defaults applied and values clamped. */
export function annotationStyle(annotation: Annotation): AnnotationStyle {
  const width = annotation.lineWidth;
  const opacity = annotation.opacity;
  return {
    color: annotation.color,
    lineWidth:
      typeof width === 'number' && Number.isFinite(width)
        ? Math.min(MAX_LINE_WIDTH, Math.max(MIN_LINE_WIDTH, width))
        : DEFAULT_LINE_WIDTH,
    opacity:
      typeof opacity === 'number' && Number.isFinite(opacity)
        ? Math.min(1, Math.max(0.05, opacity))
        : DEFAULT_OPACITY,
  };
}

/** Stopwatch elapsed seconds at `time`, frozen after the stop time. */
export function stopwatchElapsed(annotation: Annotation, time: number): number {
  const start = annotation.stopwatchStart ?? annotation.time;
  const end = annotation.stopwatchEnd ?? null;
  const effective = end === null ? time : Math.min(time, end);
  const factor =
    typeof annotation.stopwatchFactor === 'number' &&
    Number.isFinite(annotation.stopwatchFactor) &&
    annotation.stopwatchFactor > 0
      ? annotation.stopwatchFactor
      : 1;
  return Math.max(0, effective - start) * factor;
}

/** `MM:SS.mmm` display for the stopwatch tool. */
export function formatStopwatch(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  const whole = Math.floor(rest);
  const millis = Math.floor((rest - whole) * 1000);
  const pad = (value: number, width: number) => String(value).padStart(width, '0');
  return `${pad(minutes, 2)}:${pad(whole, 2)}.${pad(millis, 3)}`;
}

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


/**
 * Effective opacity at `time`, applying drawing fade in/out on top
 * of the style opacity. Zero outside the visible window.
 */
export function annotationOpacityAt(annotation: Annotation, time: number): number {
  if (!isVisibleAt(annotation, time)) return 0;
  let factor = 1;
  const fadeIn = annotation.fadeInSec ?? 0;
  if (fadeIn > 0) factor = Math.min(factor, (time - annotation.time) / fadeIn);
  const fadeOut = annotation.fadeOutSec ?? 0;
  if (fadeOut > 0 && annotation.endTime !== null) {
    factor = Math.min(factor, (annotation.endTime - time) / fadeOut);
  }
  return annotationStyle(annotation).opacity * Math.min(1, Math.max(0, factor));
}

/**
 * Angle of a segment against horizontal and vertical, degrees in
 * [0, 90], aspect-corrected (goniometer reference readout).
 */
export function segmentReferenceAngles(
  a: Point,
  b: Point,
  aspect: number,
): { toHorizontal: number; toVertical: number } {
  const dx = Math.abs(b.x - a.x) * (aspect > 0 ? aspect : 1);
  const dy = Math.abs(b.y - a.y);
  const toHorizontal = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { toHorizontal, toVertical: 90 - toHorizontal };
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

/** Ray-casting point-in-polygon test (normalized coordinates). */
export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i] as Point;
    const b = polygon[j] as Point;
    const crosses =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** Bounding box of two opposite corners, normalized min/max. */
export function boundingBox(a: Point, b: Point): { min: Point; max: Point } {
  return {
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
    max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
  };
}

function annotationDistance(
  annotation: Annotation,
  target: Point,
  scaled: (p: Point) => Point,
): number {
  const pts = annotation.points.map(scaled);
  const first = pts[0] as Point;
  switch (annotation.type) {
    case 'marker':
    case 'text':
    case 'cross':
    case 'stopwatch':
    case 'counter':
      return distance(target, first);
    case 'angle': {
      if (pts.length < 2) return distance(target, first);
      const vertex = pts[1] as Point;
      let dist = pointSegmentDistance(target, first, vertex);
      if (pts[2]) dist = Math.min(dist, pointSegmentDistance(target, vertex, pts[2]));
      return Math.min(dist, distance(target, vertex));
    }
    case 'grid':
    case 'rectangle': {
      if (pts.length < 2) return distance(target, first);
      const { min, max } = boundingBox(first, pts[1] as Point);
      const inside =
        target.x >= min.x && target.x <= max.x &&
        target.y >= min.y && target.y <= max.y;
      if (inside) return 0;
      const corners = [
        min,
        { x: max.x, y: min.y },
        max,
        { x: min.x, y: max.y },
      ];
      return Math.min(
        ...corners.map((corner, i) =>
          pointSegmentDistance(target, corner, corners[(i + 1) % 4] as Point),
        ),
      );
    }
    case 'spotlight':
    case 'ellipse': {
      if (pts.length < 2) return distance(target, first);
      const { min, max } = boundingBox(first, pts[1] as Point);
      const center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 };
      const rx = Math.max(1e-9, (max.x - min.x) / 2);
      const ry = Math.max(1e-9, (max.y - min.y) / 2);
      const normalized = Math.hypot(
        (target.x - center.x) / rx,
        (target.y - center.y) / ry,
      );
      // Inside counts as a hit; outside approximates distance to the rim.
      return normalized <= 1 ? 0 : (normalized - 1) * Math.min(rx, ry);
    }
    case 'polygon': {
      if (pts.length < 3) {
        return pts.length === 2
          ? pointSegmentDistance(target, first, pts[1] as Point)
          : distance(target, first);
      }
      if (pointInPolygon(target, pts)) return 0;
      let dist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < pts.length; i++) {
        dist = Math.min(
          dist,
          pointSegmentDistance(target, pts[i] as Point, pts[(i + 1) % pts.length] as Point),
        );
      }
      return dist;
    }
    default: {
      // line, arrow, freehand: polyline segments.
      if (pts.length === 1) return distance(target, first);
      let dist = Number.POSITIVE_INFINITY;
      for (let i = 0; i + 1 < pts.length; i++) {
        dist = Math.min(dist, pointSegmentDistance(target, pts[i] as Point, pts[i + 1] as Point));
      }
      return dist;
    }
  }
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
    if (annotation.points.length === 0) continue;
    const dist = annotationDistance(annotation, target, scaled);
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
  /** True when the value comes from plane or line calibration. */
  calibrated: boolean;
  /** Which calibration produced the value (phase 8b). */
  calibration: 'plane' | 'line' | 'none';
  /**
   * Second dimension for rectangle/ellipse (depth / vertical diameter),
   * same unit as `value`. Absent for single-value measurements.
   */
  secondaryValue?: number;
}

/**
 * Measure an annotation: line/arrow length, freehand/polygon perimeter,
 * angle at the vertex, rectangle width x depth, ellipse diameters.
 * With a homography, points are mapped to plane meters first; with a
 * line-calibration scale (metres per pixel, phase 8b) image pixels
 * are scaled to metres; otherwise normalized points are scaled to
 * image pixels. Angles stay image-plane under line calibration (the
 * scale cancels). Markers, crosses, text, stopwatches and counters
 * have no measurement.
 */
export function measureAnnotation(
  annotation: Annotation,
  homography: Homography | null,
  imageWidth: number,
  imageHeight: number,
  lineMetersPerPixel?: number | null,
): Measurement | null {
  const lineScale =
    !homography && lineMetersPerPixel && lineMetersPerPixel > 0
      ? lineMetersPerPixel
      : null;
  const mapPoint = (p: Point): Point | null => {
    if (homography) return applyHomography(homography, p);
    const factor = lineScale ?? 1;
    return { x: p.x * imageWidth * factor, y: p.y * imageHeight * factor };
  };
  const pts: Point[] = [];
  for (const p of annotation.points) {
    const mapped = mapPoint(p);
    if (!mapped) return null;
    pts.push(mapped);
  }
  const unit = homography || lineScale ? 'm' : 'px';
  const calibrated = homography !== null || lineScale !== null;
  const calibration = homography ? 'plane' : lineScale ? 'line' : 'none';
  switch (annotation.type) {
    case 'line':
    case 'arrow':
      if (pts.length < 2) return null;
      return { value: distance(pts[0] as Point, pts[1] as Point), unit, calibrated, calibration };
    case 'freehand': {
      if (pts.length < 2) return null;
      let total = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        total += distance(pts[i] as Point, pts[i + 1] as Point);
      }
      return { value: total, unit, calibrated, calibration };
    }
    case 'polygon': {
      if (pts.length < 3) return null;
      let total = 0;
      for (let i = 0; i < pts.length; i++) {
        total += distance(pts[i] as Point, pts[(i + 1) % pts.length] as Point);
      }
      return { value: total, unit, calibrated, calibration };
    }
    case 'angle': {
      if (pts.length < 3) return null;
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
        calibrated,
        calibration,
      };
    }
    case 'rectangle':
    case 'spotlight':
    case 'ellipse': {
      if (annotation.points.length < 2) return null;
      // Map all four bounding-box corners so perspective is honored:
      // width/depth are the mean lengths of opposite sides. For an
      // ellipse these are the horizontal/vertical diameters of its box.
      const { min, max } = boundingBox(
        annotation.points[0] as Point,
        annotation.points[1] as Point,
      );
      const corners: Point[] = [];
      for (const corner of [
        min,
        { x: max.x, y: min.y },
        max,
        { x: min.x, y: max.y },
      ]) {
        const mapped = mapPoint(corner);
        if (!mapped) return null;
        corners.push(mapped);
      }
      const [tl, tr, br, bl] = corners as [Point, Point, Point, Point];
      return {
        value: (distance(tl, tr) + distance(bl, br)) / 2,
        secondaryValue: (distance(tl, bl) + distance(tr, br)) / 2,
        unit,
        calibrated,
        calibration,
      };
    }
    default:
      return null;
  }
}
