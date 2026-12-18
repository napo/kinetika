// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Custom drawing tools (phase 9b): user-defined sets of named points,
 * segments between points and angles at vertices, placed on the video
 * as a unit by clicking the points in order. This is Kinetika's own
 * design for the same job Kinovea's custom tools do; definitions are
 * stored locally (bounded) and each placement embeds a snapshot of the
 * definition in the project file, so projects stay self-contained.
 * Placements are static annotations anchored at a time with a
 * visibility window, not tracked over time.
 */

import {
  applyHomography,
  type Homography,
  type Point,
} from './homography';

export interface CustomToolPoint {
  id: string;
  name: string;
}

export interface CustomToolSegment {
  fromId: string;
  toId: string;
}

export interface CustomToolAngle {
  vertexId: string;
  armAId: string;
  armBId: string;
}

export interface CustomToolDef {
  id: string;
  name: string;
  points: CustomToolPoint[];
  segments: CustomToolSegment[];
  angles: CustomToolAngle[];
  color: string;
  lineWidth: number;
  opacity: number;
}

/** One placement of a custom tool on a pane at a time. */
export interface PlacedCustomTool {
  id: string;
  /** Snapshot of the definition at placement time. */
  definition: CustomToolDef;
  /** Normalized image points, parallel to definition.points. */
  points: Point[];
  time: number;
  endTime: number | null;
}

export const MAX_CUSTOM_TOOL_DEFS = 32;
export const MAX_CUSTOM_TOOL_POINTS = 16;

let customCounter = 0;

export function newCustomToolId(prefix = 'ctool', now = Date.now()): string {
  customCounter += 1;
  return `${prefix}-${now.toString(36)}-${customCounter.toString(36)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

/** Defensive parse of a definition; null when it cannot be placed. */
export function parseCustomToolDef(value: unknown): CustomToolDef | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  if (typeof value.name !== 'string' || value.name.trim().length === 0) return null;
  if (!Array.isArray(value.points)) return null;
  const points: CustomToolPoint[] = [];
  const seen = new Set<string>();
  for (const entry of value.points) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== 'string' || entry.id.length === 0) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    points.push({
      id: entry.id,
      name:
        typeof entry.name === 'string' && entry.name.trim().length > 0
          ? entry.name.trim().slice(0, 40)
          : entry.id,
    });
    if (points.length >= MAX_CUSTOM_TOOL_POINTS) break;
  }
  if (points.length < 2) return null;
  const ids = new Set(points.map((p) => p.id));
  const segments: CustomToolSegment[] = [];
  if (Array.isArray(value.segments)) {
    for (const entry of value.segments) {
      if (!isRecord(entry)) continue;
      const { fromId, toId } = entry;
      if (
        typeof fromId === 'string' && typeof toId === 'string' &&
        ids.has(fromId) && ids.has(toId) && fromId !== toId
      ) {
        segments.push({ fromId, toId });
      }
    }
  }
  const angles: CustomToolAngle[] = [];
  if (Array.isArray(value.angles)) {
    for (const entry of value.angles) {
      if (!isRecord(entry)) continue;
      const { vertexId, armAId, armBId } = entry;
      if (
        typeof vertexId === 'string' && typeof armAId === 'string' &&
        typeof armBId === 'string' &&
        ids.has(vertexId) && ids.has(armAId) && ids.has(armBId) &&
        vertexId !== armAId && vertexId !== armBId && armAId !== armBId
      ) {
        angles.push({ vertexId, armAId, armBId });
      }
    }
  }
  return {
    id: value.id,
    name: value.name.trim().slice(0, 60),
    points,
    segments,
    angles,
    color: typeof value.color === 'string' ? value.color : '#f5a623',
    lineWidth: clamp(value.lineWidth, 1, 10, 2.5),
    opacity: clamp(value.opacity, 0.05, 1, 1),
  };
}

export function parseCustomToolDefs(value: unknown): CustomToolDef[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const defs: CustomToolDef[] = [];
  for (const entry of value) {
    const def = parseCustomToolDef(entry);
    if (!def || seen.has(def.id)) continue;
    seen.add(def.id);
    defs.push(def);
    if (defs.length >= MAX_CUSTOM_TOOL_DEFS) break;
  }
  return defs;
}

export function upsertCustomToolDef(
  defs: CustomToolDef[],
  def: CustomToolDef,
): CustomToolDef[] {
  return [def, ...defs.filter((d) => d.id !== def.id)].slice(
    0,
    MAX_CUSTOM_TOOL_DEFS,
  );
}

/** Defensive parse of a placement (project file). */
export function parsePlacedCustomTool(value: unknown): PlacedCustomTool | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  const definition = parseCustomToolDef(value.definition);
  if (!definition) return null;
  if (!Array.isArray(value.points)) return null;
  const points: Point[] = [];
  for (const entry of value.points) {
    if (!isRecord(entry)) return null;
    const { x, y } = entry;
    if (typeof x !== 'number' || typeof y !== 'number') return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    points.push({ x, y });
  }
  if (points.length !== definition.points.length) return null;
  if (typeof value.time !== 'number' || !Number.isFinite(value.time) || value.time < 0) {
    return null;
  }
  const endTime =
    value.endTime === null || value.endTime === undefined
      ? null
      : typeof value.endTime === 'number' && Number.isFinite(value.endTime)
        ? value.endTime
        : undefined;
  if (endTime === undefined) return null;
  return { id: value.id, definition, points, time: value.time, endTime };
}

export function parsePlacedCustomTools(value: unknown): PlacedCustomTool[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(parsePlacedCustomTool)
    .filter((p): p is PlacedCustomTool => p !== null);
}

export function isCustomToolVisibleAt(placed: PlacedCustomTool, time: number): boolean {
  if (time < placed.time) return false;
  return placed.endTime === null || time <= placed.endTime;
}

export function translatePlacedCustomTool(
  placed: PlacedCustomTool,
  dx: number,
  dy: number,
): PlacedCustomTool {
  return {
    ...placed,
    points: placed.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
  };
}

/** Point lookup by definition id. */
export function placedPoint(placed: PlacedCustomTool, pointId: string): Point | null {
  const index = placed.definition.points.findIndex((p) => p.id === pointId);
  return index >= 0 ? (placed.points[index] as Point) : null;
}

export interface CustomToolMeasurement {
  kind: 'segment' | 'angle';
  /** Human label from point names, e.g. "hip-knee" or "hip-knee-ankle". */
  label: string;
  value: number;
  unit: 'm' | 'px' | 'deg';
  calibrated: boolean;
  calibration: 'plane' | 'line' | 'none';
  /** Normalized midpoint (segment) or vertex (angle) for the label. */
  at: Point;
}

/**
 * Segment lengths and angle values of a placement. Plane metres with a
 * homography, line-calibration metres with a scale, image pixels
 * otherwise; angles are plane degrees or aspect-corrected image
 * degrees (the line scale cancels for angles).
 */
export function measureCustomTool(
  placed: PlacedCustomTool,
  homography: Homography | null,
  imageWidth: number,
  imageHeight: number,
  lineMetersPerPixel?: number | null,
): CustomToolMeasurement[] {
  const lineScale =
    !homography && lineMetersPerPixel && lineMetersPerPixel > 0
      ? lineMetersPerPixel
      : null;
  const mapPoint = (p: Point): Point | null => {
    if (homography) return applyHomography(homography, p);
    const factor = lineScale ?? 1;
    return { x: p.x * imageWidth * factor, y: p.y * imageHeight * factor };
  };
  const calibration = homography ? 'plane' : lineScale ? 'line' : 'none';
  const nameOf = (id: string) =>
    placed.definition.points.find((p) => p.id === id)?.name ?? id;
  const measurements: CustomToolMeasurement[] = [];
  for (const segment of placed.definition.segments) {
    const from = placedPoint(placed, segment.fromId);
    const to = placedPoint(placed, segment.toId);
    if (!from || !to) continue;
    const a = mapPoint(from);
    const b = mapPoint(to);
    if (!a || !b) continue;
    measurements.push({
      kind: 'segment',
      label: `${nameOf(segment.fromId)}-${nameOf(segment.toId)}`,
      value: Math.hypot(a.x - b.x, a.y - b.y),
      unit: homography || lineScale ? 'm' : 'px',
      calibrated: calibration !== 'none',
      calibration,
      at: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
    });
  }
  for (const angle of placed.definition.angles) {
    const vertex = placedPoint(placed, angle.vertexId);
    const armA = placedPoint(placed, angle.armAId);
    const armB = placedPoint(placed, angle.armBId);
    if (!vertex || !armA || !armB) continue;
    const v = mapPoint(vertex);
    const a = mapPoint(armA);
    const b = mapPoint(armB);
    if (!v || !a || !b) continue;
    const v1 = { x: a.x - v.x, y: a.y - v.y };
    const v2 = { x: b.x - v.x, y: b.y - v.y };
    const n1 = Math.hypot(v1.x, v1.y);
    const n2 = Math.hypot(v2.x, v2.y);
    if (n1 === 0 || n2 === 0) continue;
    const cos = Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (n1 * n2)));
    measurements.push({
      kind: 'angle',
      label: `${nameOf(angle.armAId)}-${nameOf(angle.vertexId)}-${nameOf(angle.armBId)}`,
      value: (Math.acos(cos) * 180) / Math.PI,
      unit: 'deg',
      calibrated: calibration !== 'none',
      calibration,
      at: vertex,
    });
  }
  return measurements;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV rows: one per segment/angle measurement of every placement. */
export function customToolsToCsv(
  placedTools: PlacedCustomTool[],
  homography: Homography | null,
  imageWidth: number,
  imageHeight: number,
  lineMetersPerPixel?: number | null,
): string {
  const lines = [
    'time_s,end_time_s,tool,id,kind,label,value,unit,calibration',
  ];
  const sorted = [...placedTools].sort((a, b) => a.time - b.time);
  for (const placed of sorted) {
    for (const m of measureCustomTool(
      placed, homography, imageWidth, imageHeight, lineMetersPerPixel,
    )) {
      lines.push(
        [
          placed.time.toFixed(3),
          placed.endTime === null ? '' : placed.endTime.toFixed(3),
          csvCell(placed.definition.name),
          csvCell(placed.id),
          m.kind,
          csvCell(m.label),
          m.value.toFixed(3),
          m.unit,
          m.calibration,
        ].join(','),
      );
    }
  }
  return lines.join('\n') + '\n';
}

export interface BuiltinCustomToolNames {
  goniometer: string;
  sideView: string;
  archery: string;
  /** Point display names by point id; English defaults otherwise. */
  points: Record<string, string>;
}

/**
 * Built-in example definitions, offered as editable copies. Names can
 * be localized by the caller; users rename freely in the editor.
 */
export function builtinCustomTools(
  names?: BuiltinCustomToolNames,
): CustomToolDef[] {
  const point = (id: string, fallback: string) => ({
    id,
    name: names?.points[id] ?? fallback,
  });
  return [
    {
      id: 'builtin-goniometer',
      name: names?.goniometer ?? 'Goniometer',
      points: [
        point('a', 'arm A'),
        point('v', 'vertex'),
        point('b', 'arm B'),
      ],
      segments: [
        { fromId: 'a', toId: 'v' },
        { fromId: 'v', toId: 'b' },
      ],
      angles: [{ vertexId: 'v', armAId: 'a', armBId: 'b' }],
      color: '#40c4ff',
      lineWidth: 2.5,
      opacity: 1,
    },
    {
      id: 'builtin-side-view',
      name: names?.sideView ?? 'Side view chain',
      points: [
        point('shoulder', 'shoulder'),
        point('hip', 'hip'),
        point('knee', 'knee'),
        point('ankle', 'ankle'),
        point('toe', 'toe'),
      ],
      segments: [
        { fromId: 'shoulder', toId: 'hip' },
        { fromId: 'hip', toId: 'knee' },
        { fromId: 'knee', toId: 'ankle' },
        { fromId: 'ankle', toId: 'toe' },
      ],
      angles: [
        { vertexId: 'hip', armAId: 'shoulder', armBId: 'knee' },
        { vertexId: 'knee', armAId: 'hip', armBId: 'ankle' },
        { vertexId: 'ankle', armAId: 'knee', armBId: 'toe' },
      ],
      color: '#69f0ae',
      lineWidth: 2.5,
      opacity: 1,
    },
    {
      id: 'builtin-archery',
      name: names?.archery ?? 'Archery draw',
      points: [
        point('bow', 'bow hand'),
        point('bowShoulder', 'bow shoulder'),
        point('chin', 'chin'),
        point('elbow', 'draw elbow'),
      ],
      segments: [
        { fromId: 'bow', toId: 'bowShoulder' },
        { fromId: 'bowShoulder', toId: 'chin' },
        { fromId: 'chin', toId: 'elbow' },
      ],
      angles: [
        { vertexId: 'bowShoulder', armAId: 'bow', armBId: 'chin' },
        { vertexId: 'chin', armAId: 'bowShoulder', armBId: 'elbow' },
      ],
      color: '#e040fb',
      lineWidth: 2.5,
      opacity: 1,
    },
  ];
}
