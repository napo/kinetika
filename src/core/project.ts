// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure project file model: JSON serialization, defensive parsing and CSV
 * export. The homography itself is not stored: calibration points are,
 * and the matrix is recomputed on load (single source of truth).
 */

import {
  measureAnnotation,
  type Annotation,
  type AnnotationType,
} from './annotations';
import { parseTrackVisibilityMode, type Track, type TrackSample } from './tracks';
import type { TrackedAngle } from './angles';
import type { TrackedSegment } from './segments';
import {
  parsePlacedCustomTools,
  type PlacedCustomTool,
} from './customTools';
import {
  isPlaneOrientation,
  type PlaneOrientation,
} from './plane';
import {
  isCalibrationMode,
  type CalibrationMode,
  type LineCalibration,
} from './calibration';
import {
  MAX_COMMENT_CHARS,
  MAX_THUMBNAIL_CHARS,
  boundKeyframes,
  sortKeyframes,
  type Keyframe,
} from './keyframes';
import {
  isCompareLayout,
  normalizeSync,
  type CompareLayout,
  type SyncModel,
} from './sync';
import {
  parseImageOverlays,
  type ImageOverlay,
  type LensDistortion,
} from './parityFeatures';
import {
  applyHomography,
  computeHomography,
  type Correspondence,
  type Homography,
  type Point,
} from './homography';

export interface CalibrationPoint {
  /** Calibration target id (see calibrationTargets). */
  targetId: string;
  /** Clicked position, normalized image coordinates. */
  image: Point;
  /** Known plane position in meters. */
  plane: Point;
}

export interface PlaneSettings {
  presetId: string;
  /** Canonical length along x, metres (before orientation). */
  width: number;
  /** Canonical depth along y, metres (before orientation). */
  height: number;
  /**
   * Court rotation in the image (0/90/180/270); absent in older
   * files = 0. Calibration points are stored in the oriented frame.
   */
  orientation?: PlaneOrientation;
}

/** Per-video analysis data (phase 5: one set per compare pane). */
export interface PaneProject {
  video: { name: string; path: string | null; url?: string | null };
  annotations: Annotation[];
  calibration: CalibrationPoint[];
  plane: PlaneSettings;
  tracks: Track[];
  /** Tracked joint angles over this pane's tracks (phase 8a). */
  angles: TrackedAngle[];
  /** Stick-figure segments over this pane's tracks (phase 8b). */
  segments: TrackedSegment[];
  /** Placed custom tools (phase 9b). */
  customTools: PlacedCustomTool[];
  /** Which calibration drives measurements (phase 8b). */
  calibrationMode: CalibrationMode;
  /** Line (1D) calibration data, kept across mode switches. */
  lineCalibration: LineCalibration | null;
  /** Deinterlace this video in the FFmpeg engine (phase 7b). */
  deinterlace: boolean;
  /** Lens distortion correction (parity); absent = none. */
  lens?: LensDistortion | null;
  /** Imported bitmap/SVG overlays (parity); absent = none. */
  imageOverlays?: ImageOverlay[];
  /** Camera-motion compensation reference (parity). */
  cameraMotion?: { enabled: boolean; trackId: string | null } | null;
}

/** Two-video comparison state (phase 5); absent in older project files. */
export interface CompareProject {
  layout: CompareLayout;
  sync: SyncModel;
  /** Overlay layout: opacity of video B over A, 0..1. */
  overlayOpacity: number;
  /** Overlay layout: difference blend instead of plain alpha. */
  blend: boolean;
  /** Second video (pane B) with its own analysis data. */
  second: PaneProject | null;
}

export interface ProjectFile {
  app: 'kinetika';
  formatVersion: 1;
  video: { name: string; path: string | null; url?: string | null };
  annotations: Annotation[];
  calibration: CalibrationPoint[];
  /** Calibrated ground plane: preset id plus editable size in meters. */
  plane: PlaneSettings;
  /** Point tracks (phase 4); absent in older project files. */
  tracks: Track[];
  /** Tracked joint angles (phase 8a); absent in older project files. */
  angles: TrackedAngle[];
  /** Stick-figure segments (phase 8b); absent in older files. */
  segments: TrackedSegment[];
  /** Placed custom tools (phase 9b); absent in older files. */
  customTools: PlacedCustomTool[];
  /** Calibration mode (phase 8b); absent = infer from plane points. */
  calibrationMode: CalibrationMode;
  /** Line (1D) calibration (phase 8b); absent/null = none set. */
  lineCalibration: LineCalibration | null;
  /** Comparison state (phase 5); null in single-video projects. */
  compare: CompareProject | null;
  /** Key images on the pane A timeline (phase 6b); absent in older files. */
  keyframes: Keyframe[];
  /** Deinterlace video A in the FFmpeg engine (phase 7b); absent = off. */
  deinterlace: boolean;
  lens?: LensDistortion | null;
  imageOverlays?: ImageOverlay[];
  cameraMotion?: { enabled: boolean; trackId: string | null } | null;
  /** Chosen A-B interval (maintainer 2026-12-21: lost on restart);
   * absent in older files. Seconds, null = point not set. */
  interval?: { a: number | null; b: number | null; loopOn: boolean; useForTracking: boolean } | null;
}

export function emptyPaneProject(
  videoName = '',
  videoPath: string | null = null,
): PaneProject {
  return {
    video: { name: videoName, path: videoPath },
    annotations: [],
    calibration: [],
    plane: { presetId: 'volleyball', width: 18, height: 9, orientation: 0 },
    tracks: [],
    angles: [],
    segments: [],
    customTools: [],
    calibrationMode: 'none',
    lineCalibration: null,
    deinterlace: false,
    lens: null,
    imageOverlays: [],
    cameraMotion: null,
  };
}

export function emptyProject(videoName = '', videoPath: string | null = null): ProjectFile {
  return {
    app: 'kinetika',
    formatVersion: 1,
    video: { name: videoName, path: videoPath },
    annotations: [],
    calibration: [],
    plane: { presetId: 'volleyball', width: 18, height: 9, orientation: 0 },
    tracks: [],
    angles: [],
    segments: [],
    customTools: [],
    calibrationMode: 'none',
    lineCalibration: null,
    compare: null,
    keyframes: [],
    deinterlace: false,
    lens: null,
    imageOverlays: [],
    cameraMotion: null,
    interval: null,
  };
}

export function serializeProject(project: ProjectFile): string {
  return JSON.stringify(project, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parsePoint(value: unknown): Point | null {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

const ANNOTATION_TYPES: readonly AnnotationType[] = [
  'marker', 'line', 'arrow', 'cross', 'angle', 'ellipse', 'rectangle',
  'polygon', 'freehand', 'text', 'stopwatch', 'counter', 'spotlight', 'grid',
];

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseAnnotation(value: unknown): Annotation | null {
  if (!isRecord(value)) return null;
  const { id, type, points, time, endTime, color, text } = value;
  const lineWidth = optionalNumber(value.lineWidth);
  const opacity = optionalNumber(value.opacity);
  const stopwatchStart = optionalNumber(value.stopwatchStart);
  const counterValue = optionalNumber(value.counterValue);
  if (typeof id !== 'string' || id.length === 0) return null;
  if (typeof type !== 'string' || !ANNOTATION_TYPES.includes(type as AnnotationType)) {
    return null;
  }
  if (!Array.isArray(points)) return null;
  const parsedPoints = points.map(parsePoint);
  if (parsedPoints.some((p) => p === null) || parsedPoints.length === 0) return null;
  if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) return null;
  if (endTime !== null && (typeof endTime !== 'number' || !Number.isFinite(endTime))) {
    return null;
  }
  return {
    id,
    type: type as AnnotationType,
    points: parsedPoints as Point[],
    time,
    endTime: endTime as number | null,
    color: typeof color === 'string' ? color : '#f5a623',
    ...(typeof text === 'string' ? { text } : {}),
    ...(lineWidth !== undefined ? { lineWidth } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(stopwatchStart !== undefined ? { stopwatchStart } : {}),
    ...(value.stopwatchEnd === null ||
    optionalNumber(value.stopwatchEnd) !== undefined
      ? { stopwatchEnd: optionalNumber(value.stopwatchEnd) ?? null }
      : {}),
    ...(counterValue !== undefined ? { counterValue } : {}),
    ...(optionalNumber(value.fadeInSec) !== undefined
      ? { fadeInSec: Math.max(0, optionalNumber(value.fadeInSec) as number) }
      : {}),
    ...(optionalNumber(value.fadeOutSec) !== undefined
      ? { fadeOutSec: Math.max(0, optionalNumber(value.fadeOutSec) as number) }
      : {}),
    ...(optionalNumber(value.stopwatchFactor) !== undefined &&
    (optionalNumber(value.stopwatchFactor) as number) > 0
      ? { stopwatchFactor: optionalNumber(value.stopwatchFactor) }
      : {}),
    ...(optionalNumber(value.gridCols) !== undefined
      ? { gridCols: Math.max(1, Math.round(optionalNumber(value.gridCols) as number)) }
      : {}),
    ...(optionalNumber(value.gridRows) !== undefined
      ? { gridRows: Math.max(1, Math.round(optionalNumber(value.gridRows) as number)) }
      : {}),
  };
}

function parseKeyframe(value: unknown): Keyframe | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  if (typeof value.time !== 'number' || !Number.isFinite(value.time) || value.time < 0) {
    return null;
  }
  const thumbnail =
    typeof value.thumbnail === 'string' &&
    value.thumbnail.startsWith('data:image/') &&
    value.thumbnail.length <= MAX_THUMBNAIL_CHARS
      ? value.thumbnail
      : undefined;
  return {
    id: value.id,
    time: value.time,
    comment:
      typeof value.comment === 'string'
        ? value.comment.slice(0, MAX_COMMENT_CHARS)
        : '',
    ...(thumbnail ? { thumbnail } : {}),
  };
}

function parseCalibrationPoint(value: unknown): CalibrationPoint | null {
  if (!isRecord(value)) return null;
  const image = parsePoint(value.image);
  const plane = parsePoint(value.plane ?? value.court);
  if (!image || !plane) return null;
  return {
    targetId: typeof value.targetId === 'string' ? value.targetId : 'custom',
    image,
    plane,
  };
}

function parseTrackSample(value: unknown): TrackSample | null {
  if (!isRecord(value)) return null;
  const point = parsePoint(value.point);
  if (!point) return null;
  if (typeof value.time !== 'number' || !Number.isFinite(value.time) || value.time < 0) {
    return null;
  }
  return {
    time: value.time,
    point,
    source:
      value.source === 'auto' || value.source === 'interpolated'
        ? value.source
        : 'manual',
    confidence:
      typeof value.confidence === 'number' && Number.isFinite(value.confidence)
        ? Math.min(1, Math.max(0, value.confidence))
        : 1,
    ...(isRecord(value.box) &&
    typeof value.box.x === 'number' && typeof value.box.y === 'number' &&
    typeof value.box.width === 'number' && typeof value.box.height === 'number'
      ? { box: { x: value.box.x, y: value.box.y, width: value.box.width, height: value.box.height } }
      : {}),
  };
}

function parseTrack(value: unknown): Track | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  const samples = Array.isArray(value.samples)
    ? value.samples
        .map(parseTrackSample)
        .filter((s): s is TrackSample => s !== null)
        .sort((a, b) => a.time - b.time)
    : [];
  const flight = isRecord(value.flight) &&
      typeof value.flight.measuredPoints === 'number' &&
      typeof value.flight.durationSeconds === 'number' &&
      typeof value.flight.residualPx === 'number' &&
      typeof value.flight.meanConfidence === 'number' &&
      typeof value.flight.gravityPx === 'number'
    ? {
        measuredPoints: value.flight.measuredPoints,
        durationSeconds: value.flight.durationSeconds,
        residualPx: value.flight.residualPx,
        meanConfidence: Math.min(1, Math.max(0, value.flight.meanConfidence)),
        gravityPx: value.flight.gravityPx,
        ...(Array.isArray(value.flight.segments)
          ? {
              segments: value.flight.segments
                .filter(
                  (seg): seg is Record<string, unknown> =>
                    isRecord(seg) &&
                    typeof seg.measuredPoints === 'number' &&
                    typeof seg.durationSeconds === 'number' &&
                    typeof seg.residualPx === 'number' &&
                    typeof seg.meanConfidence === 'number' &&
                    typeof seg.gravityPx === 'number',
                )
                .map((seg) => ({
                  measuredPoints: seg.measuredPoints as number,
                  durationSeconds: seg.durationSeconds as number,
                  residualPx: seg.residualPx as number,
                  meanConfidence: Math.min(1, Math.max(0, seg.meanConfidence as number)),
                  gravityPx: seg.gravityPx as number,
                })),
            }
          : {}),
      }
    : undefined;
  return {
    id: value.id,
    name: typeof value.name === 'string' ? value.name : value.id,
    color: typeof value.color === 'string' ? value.color : '#f5a623',
    visible: parseTrackVisibilityMode(value.visibilityMode) !== 'hidden'
      && value.visible !== false,
    ...(parseTrackVisibilityMode(value.visibilityMode)
      ? { visibilityMode: parseTrackVisibilityMode(value.visibilityMode) as NonNullable<Track['visibilityMode']> }
      : {}),
    samples,
    ...(value.kind === 'ball' || value.kind === 'person' || value.kind === 'generic'
      ? { kind: value.kind }
      : {}),
    ...(flight ? { flight } : {}),
  };
}

function parseTrackedAngle(value: unknown): TrackedAngle | null {
  if (!isRecord(value)) return null;
  const { id, vertexTrackId, armATrackId, armBTrackId } = value;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (
    typeof vertexTrackId !== 'string' || vertexTrackId.length === 0 ||
    typeof armATrackId !== 'string' || armATrackId.length === 0 ||
    typeof armBTrackId !== 'string' || armBTrackId.length === 0
  ) {
    return null;
  }
  return {
    id,
    name: typeof value.name === 'string' ? value.name : id,
    color: typeof value.color === 'string' ? value.color : '#f5a623',
    visible: value.visible !== false,
    vertexTrackId,
    armATrackId,
    armBTrackId,
    reflex: value.reflex === true,
  };
}

/** Angles whose referenced tracks all exist (broken refs dropped). */
function parseAngles(value: unknown, tracks: Track[]): TrackedAngle[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set(tracks.map((track) => track.id));
  return value
    .map(parseTrackedAngle)
    .filter((angle): angle is TrackedAngle => angle !== null)
    .filter(
      (angle) =>
        ids.has(angle.vertexTrackId) &&
        ids.has(angle.armATrackId) &&
        ids.has(angle.armBTrackId),
    );
}

function parseTrackedSegment(value: unknown): TrackedSegment | null {
  if (!isRecord(value)) return null;
  const { id, fromTrackId, toTrackId } = value;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (
    typeof fromTrackId !== 'string' || fromTrackId.length === 0 ||
    typeof toTrackId !== 'string' || toTrackId.length === 0
  ) {
    return null;
  }
  const massFraction = optionalNumber(value.massFraction);
  const comFraction = optionalNumber(value.comFraction);
  return {
    id,
    name: typeof value.name === 'string' ? value.name : id,
    color: typeof value.color === 'string' ? value.color : '#f5a623',
    visible: value.visible !== false,
    fromTrackId,
    toTrackId,
    ...(massFraction !== undefined && massFraction > 0 && massFraction <= 1
      ? { massFraction }
      : {}),
    ...(comFraction !== undefined
      ? { comFraction: Math.min(1, Math.max(0, comFraction)) }
      : {}),
  };
}

/** Segments whose referenced tracks both exist (broken refs dropped). */
function parseSegments(value: unknown, tracks: Track[]): TrackedSegment[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set(tracks.map((track) => track.id));
  return value
    .map(parseTrackedSegment)
    .filter((segment): segment is TrackedSegment => segment !== null)
    .filter(
      (segment) => ids.has(segment.fromTrackId) && ids.has(segment.toTrackId),
    );
}

function parseLineCalibration(value: unknown): LineCalibration | null {
  if (!isRecord(value)) return null;
  const a = parsePoint(value.a);
  const b = parsePoint(value.b);
  if (!a || !b) return null;
  if (typeof value.meters !== 'number' || !(value.meters > 0)) return null;
  return { a, b, meters: value.meters };
}

/**
 * Stored calibration mode, inferred for older files: plane points
 * present means the plane calibration was in use.
 */
function parseCalibrationMode(
  value: unknown,
  calibration: CalibrationPoint[],
): CalibrationMode {
  if (isCalibrationMode(value)) return value;
  return calibration.length > 0 ? 'plane' : 'none';
}

/**
 * Parse a project file defensively: unknown fields are ignored, broken
 * entries dropped. Returns null only when the payload is not a Kinetika
 * project at all.
 */
function parsePlane(value: unknown): PlaneSettings {
  const plane = isRecord(value) ? value : {};
  return {
    presetId: typeof plane.presetId === 'string' ? plane.presetId : 'custom',
    width: typeof plane.width === 'number' && plane.width > 0 ? plane.width : 18,
    height: typeof plane.height === 'number' && plane.height > 0 ? plane.height : 9,
    orientation: isPlaneOrientation(plane.orientation) ? plane.orientation : 0,
  };
}

function parseLens(value: unknown): LensDistortion | null {
  if (!isRecord(value)) return null;
  const k1 = optionalNumber(value.k1);
  const k2 = optionalNumber(value.k2);
  if (k1 === undefined && k2 === undefined) return null;
  return {
    k1: Math.min(1, Math.max(-1, k1 ?? 0)),
    k2: Math.min(1, Math.max(-1, k2 ?? 0)),
    cx: Math.min(1, Math.max(0, optionalNumber(value.cx) ?? 0.5)),
    cy: Math.min(1, Math.max(0, optionalNumber(value.cy) ?? 0.5)),
    enabled: value.enabled === true,
  };
}

function parseCameraMotion(
  value: unknown,
): { enabled: boolean; trackId: string | null } | null {
  if (!isRecord(value)) return null;
  return {
    enabled: value.enabled === true,
    trackId: typeof value.trackId === 'string' ? value.trackId : null,
  };
}

function parsePane(value: unknown): PaneProject | null {
  if (!isRecord(value)) return null;
  const video = isRecord(value.video) ? value.video : {};
  const paneTracks = Array.isArray(value.tracks)
    ? value.tracks.map(parseTrack).filter((t): t is Track => t !== null)
    : [];
  const paneCalibration = Array.isArray(value.calibration)
    ? value.calibration
        .map(parseCalibrationPoint)
        .filter((c): c is CalibrationPoint => c !== null)
    : [];
  return {
    video: {
      name: typeof video.name === 'string' ? video.name : '',
      path: typeof video.path === 'string' ? video.path : null,
      ...(typeof video.url === 'string' ? { url: video.url } : {}),
    },
    annotations: Array.isArray(value.annotations)
      ? value.annotations
          .map(parseAnnotation)
          .filter((a): a is Annotation => a !== null)
      : [],
    calibration: paneCalibration,
    plane: parsePlane(value.plane),
    tracks: paneTracks,
    angles: parseAngles(value.angles, paneTracks),
    segments: parseSegments(value.segments, paneTracks),
    customTools: parsePlacedCustomTools(value.customTools),
    calibrationMode: parseCalibrationMode(value.calibrationMode, paneCalibration),
    lineCalibration: parseLineCalibration(value.lineCalibration),
    deinterlace: value.deinterlace === true,
    lens: parseLens(value.lens),
    imageOverlays: parseImageOverlays(value.imageOverlays),
    cameraMotion: parseCameraMotion(value.cameraMotion),
  };
}

function parseCompare(value: unknown): CompareProject | null {
  if (!isRecord(value)) return null;
  const opacity = value.overlayOpacity;
  return {
    layout: isCompareLayout(value.layout) ? value.layout : 'side',
    sync: normalizeSync(isRecord(value.sync) ? value.sync : null),
    overlayOpacity:
      typeof opacity === 'number' && Number.isFinite(opacity)
        ? Math.min(1, Math.max(0, opacity))
        : 0.5,
    blend: value.blend === true,
    second: parsePane(value.second),
  };
}

export function parseProject(json: string): ProjectFile | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.app !== 'kinetika') return null;
  const video = isRecord(data.video) ? data.video : {};
  const annotations = Array.isArray(data.annotations)
    ? data.annotations
        .map(parseAnnotation)
        .filter((a): a is Annotation => a !== null)
    : [];
  const calibration = Array.isArray(data.calibration)
    ? data.calibration
        .map(parseCalibrationPoint)
        .filter((c): c is CalibrationPoint => c !== null)
    : [];
  const tracks = Array.isArray(data.tracks)
    ? data.tracks.map(parseTrack).filter((t): t is Track => t !== null)
    : [];
  return {
    app: 'kinetika',
    formatVersion: 1,
    plane: parsePlane(data.plane),
    video: {
      name: typeof video.name === 'string' ? video.name : '',
      path: typeof video.path === 'string' ? video.path : null,
      ...(typeof video.url === 'string' ? { url: video.url } : {}),
    },
    annotations,
    calibration,
    tracks,
    angles: parseAngles(data.angles, tracks),
    segments: parseSegments(data.segments, tracks),
    customTools: parsePlacedCustomTools(data.customTools),
    calibrationMode: parseCalibrationMode(data.calibrationMode, calibration),
    lineCalibration: parseLineCalibration(data.lineCalibration),
    compare: parseCompare(data.compare),
    deinterlace: data.deinterlace === true,
    lens: parseLens(data.lens),
    imageOverlays: parseImageOverlays(data.imageOverlays),
    cameraMotion: parseCameraMotion(data.cameraMotion),
    interval: (() => {
      if (!isRecord(data.interval)) return null;
      const point = (v: unknown) =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
      return {
        a: point(data.interval.a),
        b: point(data.interval.b),
        loopOn: data.interval.loopOn === true,
        useForTracking: data.interval.useForTracking !== false,
      };
    })(),
    keyframes: boundKeyframes(
      sortKeyframes(
        Array.isArray(data.keyframes)
          ? data.keyframes
              .map(parseKeyframe)
              .filter((k): k is Keyframe => k !== null)
          : [],
      ),
    ),
  };
}

/** Image -> plane homography from calibration points (null if < 4/degenerate). */
export function calibrationHomography(
  calibration: CalibrationPoint[],
): Homography | null {
  const pairs: Correspondence[] = calibration.map((c) => ({
    from: c.image,
    to: c.plane,
  }));
  return computeHomography(pairs);
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function fmt(value: number, digits = 4): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '';
}

/**
 * CSV export: one row per annotation point, with image coordinates,
 * plane meters (when calibrated) and the annotation measurement, plus
 * one row per keyframe (type `keyframe`, comment in the label column).
 * Phase 6b columns are appended so existing column positions are stable.
 */
export function annotationsToCsv(
  annotations: Annotation[],
  homography: Homography | null,
  imageWidth: number,
  imageHeight: number,
  keyframes: Keyframe[] = [],
  lineMetersPerPixel?: number | null,
): string {
  const header = [
    'time_s', 'end_time_s', 'type', 'id', 'label', 'point_index',
    'image_x', 'image_y', 'plane_x_m', 'plane_y_m', 'measure', 'unit',
    'measure2', 'stopwatch_start_s', 'stopwatch_end_s', 'counter_value',
  ];
  const lines = [header.join(',')];
  const sorted = [...annotations].sort((a, b) => a.time - b.time);
  for (const annotation of sorted) {
    const measurement = measureAnnotation(annotation, homography, imageWidth, imageHeight, lineMetersPerPixel);
    annotation.points.forEach((point, index) => {
      const plane = homography ? applyHomography(homography, point) : null;
      lines.push(
        [
          fmt(annotation.time, 3),
          annotation.endTime === null ? '' : fmt(annotation.endTime, 3),
          annotation.type,
          csvCell(annotation.id),
          csvCell(annotation.text ?? ''),
          index,
          fmt(point.x),
          fmt(point.y),
          plane ? fmt(plane.x, 3) : '',
          plane ? fmt(plane.y, 3) : '',
          index === 0 && measurement ? fmt(measurement.value, 3) : '',
          index === 0 && measurement ? measurement.unit : '',
          index === 0 && measurement?.secondaryValue !== undefined
            ? fmt(measurement.secondaryValue, 3)
            : '',
          index === 0 && annotation.stopwatchStart !== undefined
            ? fmt(annotation.stopwatchStart, 3)
            : '',
          index === 0 &&
          annotation.stopwatchEnd !== null &&
          annotation.stopwatchEnd !== undefined
            ? fmt(annotation.stopwatchEnd, 3)
            : '',
          index === 0 && annotation.counterValue !== undefined
            ? annotation.counterValue
            : '',
        ].join(','),
      );
    });
  }
  for (const keyframe of sortKeyframes(keyframes)) {
    lines.push(
      [
        fmt(keyframe.time, 3),
        '',
        'keyframe',
        csvCell(keyframe.id),
        csvCell(keyframe.comment),
        '', '', '', '', '', '', '', '', '', '', '',
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}
