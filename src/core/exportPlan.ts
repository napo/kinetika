// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure export planning and tabular data (phase 7a): filenames,
 * image-sequence sampling, contact-sheet layout, text wrapping for
 * captions/report, and the spreadsheet rows shared by XLSX export
 * and the PDF summary. Rendering/downloading lives in platform/.
 */

import {
  measureAnnotation,
  visibleAnnotations,
  type Annotation,
} from './annotations';
import type { Homography } from './homography';
import { sortKeyframes, type Keyframe } from './keyframes';
import { angleSeries, type TrackedAngle } from './angles';
import { segmentSeries, type TrackedSegment } from './segments';
import {
  measureCustomTool,
  type PlacedCustomTool,
} from './customTools';
import { formatTimecode } from './playback';
import {
  trackKinematics,
  trackPathLength,
  type LineScaleOptions,
  type Track,
} from './tracks';
import type { CellValue, XlsxSheet } from './xlsx';
import type { PlaneSpec } from './plane';

export { visibleAnnotations };

/** Filesystem-safe base name from a video/project name. */
export function exportBaseName(videoName: string | null | undefined): string {
  const withoutExtension = (videoName ?? '').replace(/\.[^.]+$/, '');
  const cleaned = withoutExtension
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : 'kinetika';
}

/** `20261218-103045` local timestamp for export filenames. */
export function exportTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/** `base-kind-YYYYMMDD-HHMMSS.ext` export filename. */
export function exportFilename(
  videoName: string | null | undefined,
  kind: string,
  extension: string,
  date: Date,
): string {
  return `${exportBaseName(videoName)}-${kind}-${exportTimestamp(date)}.${extension}`;
}

/** Timecode safe for filenames: `00-00-02.000`. */
export function filenameTimecode(seconds: number): string {
  return formatTimecode(seconds).replace(/:/g, '-');
}

export interface SequencePlan {
  /** Sample times in seconds, ascending, endpoints included. */
  times: number[];
  /** Effective sampling rate after bounding. */
  fps: number;
  /** True when the requested rate was lowered to respect the cap. */
  capped: boolean;
  /** Count the user asked for before bounding. */
  requestedCount: number;
}

/** Hard bound for one sequence export (frames). */
export const MAX_SEQUENCE_FRAMES = 600;

/**
 * Plan image-sequence sampling over [start, end] at most `fpsCap`
 * frames per second (and never above the video fps). When the plan
 * would exceed MAX_SEQUENCE_FRAMES the rate is lowered to fit and
 * `capped` reports it, so the UI can warn honestly.
 */
export function planSequence(
  start: number,
  end: number,
  videoFps: number,
  fpsCap: number,
  maxFrames = MAX_SEQUENCE_FRAMES,
): SequencePlan {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(from, Math.max(start, end));
  const span = to - from;
  const requestedFps = Math.max(
    0.01,
    Math.min(fpsCap > 0 ? fpsCap : videoFps, videoFps > 0 ? videoFps : fpsCap),
  );
  const requestedCount =
    span === 0 ? 1 : Math.floor(span * requestedFps) + 1;
  const capped = requestedCount > maxFrames;
  const count = capped ? maxFrames : requestedCount;
  const times: number[] = [];
  if (count === 1 || span === 0) {
    times.push(from);
  } else if (capped) {
    for (let i = 0; i < count; i++) times.push(from + (span * i) / (count - 1));
  } else {
    const step = 1 / requestedFps;
    for (let i = 0; i < count; i++) times.push(Math.min(to, from + i * step));
  }
  return {
    times,
    fps: span > 0 && times.length > 1 ? (times.length - 1) / span : requestedFps,
    capped,
    requestedCount,
  };
}

export interface ContactSheetLayout {
  columns: number;
  rows: number;
  cellWidth: number;
  imageHeight: number;
  captionHeight: number;
  headerHeight: number;
  gap: number;
  width: number;
  height: number;
}

/**
 * Contact-sheet geometry: 2 columns up to 4 keyframes, 3 up to 9,
 * 4 beyond. Cells are 480 px wide; image height follows the video
 * aspect; captions get a fixed band under each image.
 */
export function contactSheetLayout(
  count: number,
  aspect: number,
): ContactSheetLayout {
  const columns = count <= 1 ? 1 : count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(count / columns));
  const cellWidth = 480;
  const imageHeight = Math.round(cellWidth / Math.max(0.2, aspect));
  const captionHeight = 88;
  const headerHeight = 72;
  const gap = 16;
  return {
    columns,
    rows,
    cellWidth,
    imageHeight,
    captionHeight,
    headerHeight,
    gap,
    width: columns * cellWidth + (columns + 1) * gap,
    height: headerHeight + rows * (imageHeight + captionHeight) + (rows + 1) * gap,
  };
}

/**
 * Greedy word wrap by approximate character width. `measure` returns
 * the rendered width of a string in the same unit as `maxWidth`
 * (canvas measureText in the UI, a fixed estimate in tests/PDF).
 */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (s: string) => number,
  maxLines = Number.POSITIVE_INFINITY,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxWidth || line === '') {
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[kept.length - 1] as string;
  kept[kept.length - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : '…';
  return kept;
}

/** Rough Helvetica text width in points (for PDF wrapping). */
export function estimateTextWidth(text: string, fontSize: number, bold = false): number {
  const factor = bold ? 0.56 : 0.52;
  let width = 0;
  for (const char of text) {
    if (char === ' ') width += fontSize * 0.28;
    else if ('ilj.,:;|!'.includes(char)) width += fontSize * 0.3;
    else if ('mwMW'.includes(char)) width += fontSize * 0.85;
    else width += fontSize * factor;
  }
  return width;
}

const round = (value: number, digits = 3): number =>
  Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : 0;
/** Round, or empty cell for non-finite (invalid plane kinematics). */
const roundOrNull = (value: number, digits = 3): number | null =>
  Number.isFinite(value) ? round(value, digits) : null;

export interface ExportDataInput {
  annotations: readonly Annotation[];
  keyframes: readonly Keyframe[];
  tracks: readonly Track[];
  /** Tracked angles (phase 8a); absent = no angle sheet rows. */
  angles?: readonly TrackedAngle[];
  /** Stick-figure segments (phase 8b); absent = no segment rows. */
  segments?: readonly TrackedSegment[];
  /** Placed custom tools (phase 9b); absent = no custom-tool rows. */
  customTools?: readonly PlacedCustomTool[];
  homography: Homography | null;
  /** Line-calibration scale, used only without a homography. */
  lineScale?: LineScaleOptions | null;
  /** Calibrated plane size for airborne-point validity. */
  planeSize?: PlaneSpec | null;
  imageWidth: number;
  imageHeight: number;
  fps: number;
  smoothingWindow: number;
  /** Localized sheet names. */
  sheetNames: { annotations: string; keyframes: string; tracks: string; angles: string; segments: string; customTools?: string };
}

/**
 * Spreadsheet sheets mirroring the CSV exports (same columns), with
 * numbers as numbers so they can be computed on directly.
 */
export function buildSpreadsheetSheets(input: ExportDataInput): XlsxSheet[] {
  const annotationRows: CellValue[][] = [
    [
      'time_s', 'end_time_s', 'type', 'id', 'label', 'point_index',
      'image_x', 'image_y', 'measure', 'unit', 'measure2',
      'stopwatch_start_s', 'stopwatch_end_s', 'counter_value',
    ],
  ];
  const sorted = [...input.annotations].sort((a, b) => a.time - b.time);
  for (const annotation of sorted) {
    const measurement = measureAnnotation(
      annotation, input.homography, input.imageWidth, input.imageHeight,
      input.lineScale?.metersPerPixel ?? null,
    );
    annotation.points.forEach((point, index) => {
      annotationRows.push([
        round(annotation.time),
        annotation.endTime === null ? null : round(annotation.endTime),
        annotation.type,
        annotation.id,
        annotation.text ?? '',
        index,
        round(point.x, 4),
        round(point.y, 4),
        index === 0 && measurement ? round(measurement.value) : null,
        index === 0 && measurement ? measurement.unit : null,
        index === 0 && measurement?.secondaryValue !== undefined
          ? round(measurement.secondaryValue)
          : null,
        index === 0 && annotation.stopwatchStart !== undefined
          ? round(annotation.stopwatchStart)
          : null,
        index === 0 && annotation.stopwatchEnd != null
          ? round(annotation.stopwatchEnd)
          : null,
        index === 0 && annotation.counterValue !== undefined
          ? annotation.counterValue
          : null,
      ]);
    });
  }

  const keyframeRows: CellValue[][] = [
    ['time_s', 'timecode', 'comment'],
    ...sortKeyframes([...input.keyframes]).map((keyframe) => [
      round(keyframe.time),
      formatTimecode(keyframe.time),
      keyframe.comment,
    ]),
  ];

  const trackRows: CellValue[][] = [
    [
      'track_id', 'track_name', 'time_s', 'frame', 'source', 'confidence',
      'image_x', 'image_y', 'plane_x_m', 'plane_y_m',
      'velocity_x', 'velocity_y', 'speed', 'acceleration', 'calibration', 'plane_validity', 'image_speed',
    ],
  ];
  const trackCalibration = input.homography
    ? 'plane'
    : input.lineScale
      ? 'line'
      : 'none';
  for (const track of input.tracks) {
    for (const point of trackKinematics(track, input.homography, {
      smoothingWindow: input.smoothingWindow,
      lineScale: input.lineScale,
      planeSize: input.planeSize,
    })) {
      trackRows.push([
        track.id,
        track.name,
        round(point.time),
        input.fps > 0 ? Math.round(point.time * input.fps) : null,
        point.source,
        round(point.confidence),
        round(point.image.x, 4),
        round(point.image.y, 4),
        point.plane ? round(point.plane.x) : null,
        point.plane ? round(point.plane.y) : null,
        roundOrNull(point.velocity.x),
        roundOrNull(point.velocity.y),
        roundOrNull(point.speed),
        roundOrNull(point.acceleration),
        trackCalibration,
        point.planeValidity ?? '',
        round(point.imageSpeed, 4),
      ]);
    }
  }

  const angleRows: CellValue[][] = [
    [
      'angle_id', 'angle_name', 'time_s', 'frame', 'angle_deg',
      'angular_velocity_deg_s', 'angular_acceleration_deg_s2',
      'reflex', 'calibrated',
      'vertex_track_id', 'arm_a_track_id', 'arm_b_track_id', 'plane_validity',
    ],
  ];
  for (const angle of input.angles ?? []) {
    const samples = angleSeries(angle, input.tracks, input.homography, {
      smoothingWindow: input.smoothingWindow,
      imageWidth: input.imageWidth,
      imageHeight: input.imageHeight,
      planeSize: input.planeSize,
    });
    for (const sample of samples) {
      angleRows.push([
        angle.id,
        angle.name,
        round(sample.time),
        input.fps > 0 ? Math.round(sample.time * input.fps) : null,
        round(sample.degrees, 2),
        round(sample.angularVelocity, 2),
        round(sample.angularAcceleration, 2),
        angle.reflex ? 1 : 0,
        sample.calibrated ? 1 : 0,
        angle.vertexTrackId,
        angle.armATrackId,
        angle.armBTrackId,
        sample.planeValidity ?? '',
      ]);
    }
  }

  const segmentRows: CellValue[][] = [
    [
      'segment_id', 'segment_name', 'time_s', 'frame',
      'length', 'unit', 'calibration', 'angle_deg',
      'from_track_id', 'to_track_id', 'mass_fraction', 'com_fraction', 'plane_validity',
    ],
  ];
  for (const segment of input.segments ?? []) {
    const samples = segmentSeries(segment, input.tracks, input.homography, {
      smoothingWindow: input.smoothingWindow,
      imageWidth: input.imageWidth,
      imageHeight: input.imageHeight,
      lineMetersPerPixel: input.lineScale?.metersPerPixel ?? null,
      planeSize: input.planeSize,
    });
    for (const sample of samples) {
      segmentRows.push([
        segment.id,
        segment.name,
        round(sample.time),
        input.fps > 0 ? Math.round(sample.time * input.fps) : null,
        round(sample.length, 4),
        sample.unit,
        sample.calibration,
        round(sample.angleDeg, 2),
        segment.fromTrackId,
        segment.toTrackId,
        segment.massFraction !== undefined ? round(segment.massFraction, 4) : null,
        segment.comFraction !== undefined ? round(segment.comFraction, 4) : null,
        sample.planeValidity ?? '',
      ]);
    }
  }

  const customToolRows: CellValue[][] = [
    [
      'time_s', 'end_time_s', 'tool', 'id', 'kind', 'label',
      'value', 'unit', 'calibration',
    ],
  ];
  for (const placed of input.customTools ?? []) {
    for (const m of measureCustomTool(
      placed, input.homography, input.imageWidth, input.imageHeight,
      input.lineScale?.metersPerPixel ?? null,
    )) {
      customToolRows.push([
        round(placed.time),
        placed.endTime === null ? null : round(placed.endTime),
        placed.definition.name,
        placed.id,
        m.kind,
        m.label,
        round(m.value, 4),
        m.unit,
        m.calibration,
      ]);
    }
  }

  return [
    { name: input.sheetNames.annotations, rows: annotationRows },
    { name: input.sheetNames.keyframes, rows: keyframeRows },
    { name: input.sheetNames.tracks, rows: trackRows },
    { name: input.sheetNames.angles, rows: angleRows },
    { name: input.sheetNames.segments, rows: segmentRows },
    { name: input.sheetNames.customTools ?? 'Custom tools', rows: customToolRows },
  ];
}

export interface TrackSummary {
  name: string;
  samples: number;
  durationSec: number;
  pathLength: number;
  maxSpeed: number;
  meanSpeed: number;
  /** 'm' / 'm/s' calibrated, 'img' / 'img/s' otherwise. */
  lengthUnit: string;
  speedUnit: string;
  /** Samples excluded from plane kinematics as airborne/off-plane. */
  invalidSamples: number;
}

/** Per-track summary numbers for the PDF report. */
export function summarizeTracks(
  tracks: readonly Track[],
  homography: Homography | null,
  smoothingWindow: number,
  lineScale?: LineScaleOptions | null,
  planeSize?: PlaneSpec | null,
): TrackSummary[] {
  return tracks
    .filter((track) => track.samples.length > 0)
    .map((track) => {
      const kinematics = trackKinematics(track, homography, { smoothingWindow, lineScale, planeSize });
      const speeds = kinematics.map((k) => k.speed).filter(Number.isFinite);
      const first = track.samples[0] as (typeof track.samples)[number];
      const last = track.samples[track.samples.length - 1] as typeof first;
      return {
        name: track.name,
        samples: track.samples.length,
        durationSec: Math.max(0, last.time - first.time),
        pathLength: trackPathLength(track, homography, smoothingWindow, lineScale, planeSize),
        maxSpeed: speeds.length > 0 ? Math.max(...speeds) : 0,
        meanSpeed:
          speeds.length > 0
            ? speeds.reduce((sum, s) => sum + s, 0) / speeds.length
            : 0,
        lengthUnit: homography || lineScale ? 'm' : 'img',
        speedUnit: homography || lineScale ? 'm/s' : 'img/s',
        invalidSamples: kinematics.filter((k) => k.planeValidity === 'invalid').length,
      };
    });
}
