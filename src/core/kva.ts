// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Kinovea KVA import (phase 9b): read-only, best-effort conversion of
 * a `.kva` analysis file into Kinetika's model. Written from the
 * format's observable structure (XML elements/attributes); no Kinovea
 * code is used. A small tolerant XML parser lives here so the core
 * stays pure and node-testable (no DOMParser dependency).
 *
 * Format facts relied on: geometry is image pixels of the original
 * frame (header ImageSize, origin top-left); timestamps are integer
 * units of the video stream timebase, converted through
 * AverageTimeStampsPerFrame + FirstTimeStamp + VideoFramerate;
 * drawings hang off keyframes with InfosFading visibility; detached
 * Chrono/Counter/Track sections carry explicit windows. Both the
 * current (2.1) and older (2.0) field spellings are accepted.
 * Anything unmapped is counted in the import report, never dropped
 * silently.
 */

import { newAnnotationId, type Annotation } from './annotations';
import {
  newCustomToolId,
  type CustomToolDef,
  type PlacedCustomTool,
} from './customTools';
import type { Point } from './homography';
import { newKeyframeId, type Keyframe } from './keyframes';
import type { CalibrationPoint, PlaneSettings } from './project';
import type { LineCalibration } from './calibration';
import type { Track } from './tracks';

// ---------------------------------------------------------------------------
// Minimal tolerant XML parser (elements, attributes, text, CDATA)
// ---------------------------------------------------------------------------

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Parse XML into a light element tree; null when clearly not XML. */
export function parseXml(xml: string): XmlElement | null {
  let pos = 0;
  const length = xml.length;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const appendText = (raw: string) => {
    const current = stack[stack.length - 1];
    if (current) current.text += decodeEntities(raw);
  };

  while (pos < length) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      appendText(xml.slice(pos));
      break;
    }
    if (lt > pos) appendText(xml.slice(pos, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      pos = end === -1 ? length : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const inner = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      const current = stack[stack.length - 1];
      if (current) current.text += inner;
      pos = end === -1 ? length : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      pos = end === -1 ? length : end + 1;
      continue;
    }
    const gt = xml.indexOf('>', lt + 1);
    if (gt === -1) break;
    const inside = xml.slice(lt + 1, gt);
    pos = gt + 1;
    if (inside.startsWith('/')) {
      const name = inside.slice(1).trim();
      // Pop to the matching open element (tolerant of mismatches).
      for (let i = stack.length - 1; i >= 0; i--) {
        if ((stack[i] as XmlElement).name === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const selfClosing = inside.endsWith('/');
    const body = selfClosing ? inside.slice(0, -1) : inside;
    const nameMatch = /^([^\s/>]+)/.exec(body.trim());
    if (!nameMatch) continue;
    const element: XmlElement = {
      name: nameMatch[1] as string,
      attrs: {},
      children: [],
      text: '',
    };
    const attrPattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrPattern.exec(body)) !== null) {
      element.attrs[attrMatch[1] as string] = decodeEntities(
        attrMatch[2] ?? attrMatch[3] ?? '',
      );
    }
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(element);
    else if (!root) root = element;
    if (!selfClosing) stack.push(element);
  }
  return root;
}

function child(element: XmlElement | null, name: string): XmlElement | null {
  return element?.children.find((c) => c.name === name) ?? null;
}

function children(element: XmlElement | null, name: string): XmlElement[] {
  return element?.children.filter((c) => c.name === name) ?? [];
}

function childText(element: XmlElement | null, name: string): string | null {
  const found = child(element, name);
  return found ? found.text.trim() : null;
}

function parseFloatSafe(text: string | null): number | null {
  if (text === null) return null;
  const value = Number.parseFloat(text.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

function parseBool(text: string | null): boolean {
  if (text === null) return false;
  const lower = text.trim().toLowerCase();
  return lower !== 'false' && lower !== '0' && lower !== '';
}

/** "x;y" image-pixel point, normalized by the header image size. */
function parsePoint(
  text: string | null,
  imageWidth: number,
  imageHeight: number,
): Point | null {
  if (!text) return null;
  const [xRaw, yRaw] = text.split(';');
  const x = parseFloatSafe(xRaw ?? null);
  const y = parseFloatSafe(yRaw ?? null);
  if (x === null || y === null || imageWidth <= 0 || imageHeight <= 0) return null;
  return { x: x / imageWidth, y: y / imageHeight };
}

/** "A;R;G;B" (or legacy "R;G;B") to CSS hex + opacity. */
function parseColor(text: string | null): { color: string; opacity: number } | null {
  if (!text) return null;
  const parts = text.split(';').map((p) => Number.parseInt(p.trim(), 10));
  if (parts.some((p) => !Number.isFinite(p))) return null;
  const [a, r, g, b] =
    parts.length >= 4 ? parts : [255, parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  const hex = (v: number) =>
    Math.min(255, Math.max(0, v)).toString(16).padStart(2, '0');
  return {
    color: `#${hex(r as number)}${hex(g as number)}${hex(b as number)}`,
    opacity: Math.min(1, Math.max(0.05, (a as number) / 255)),
  };
}

/** Strip RTF markup from old keyframe comments, keeping the words. */
export function stripRtf(text: string): string {
  if (!text.trimStart().startsWith('{\\rtf')) return text;
  return text
    .replace(/\\par[d]?\b/g, '\n')
    .replace(/\\'[0-9a-fA-F]{2}/g, '')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Import model
// ---------------------------------------------------------------------------

export type KvaSkipReason =
  | 'unsupported'
  | 'noDefinition'
  | 'frozenTracked'
  | 'approximated'
  | 'invalid';

export interface KvaReportItem {
  /** KVA element/type name, e.g. "Line", "Spotlight". */
  type: string;
  count: number;
  reason: KvaSkipReason;
}

export interface KvaImport {
  formatVersion: string;
  producer: string;
  originalFilename: string;
  imageWidth: number;
  imageHeight: number;
  fps: number;
  annotations: Annotation[];
  keyframes: Keyframe[];
  tracks: Track[];
  customTools: PlacedCustomTool[];
  calibration: CalibrationPoint[];
  plane: PlaneSettings | null;
  lineCalibration: LineCalibration | null;
  /** Counts of successfully imported items by KVA type. */
  imported: Record<string, number>;
  skipped: KvaReportItem[];
}

const UNIT_TO_METERS: Record<string, number> = {
  millimeters: 0.001,
  centimeters: 0.01,
  meters: 1,
  inches: 0.0254,
  feet: 0.3048,
  yards: 0.9144,
};

interface StyleInfo {
  color: string;
  opacity: number;
  lineWidth: number;
  arrows: string;
  curved: boolean;
}

function readStyle(drawing: XmlElement): StyleInfo {
  const style: StyleInfo = {
    color: '#f5a623',
    opacity: 1,
    lineWidth: 2.5,
    arrows: '',
    curved: false,
  };
  const styleElement = child(drawing, 'DrawingStyle');
  if (!styleElement) return style;
  for (const entry of styleElement.children) {
    const key = (entry.attrs.Key ?? '').toLowerCase();
    const value = childText(entry, 'Value');
    if (entry.name === 'Color' && (key === 'color' || key === 'line color')) {
      const parsed = parseColor(value);
      if (parsed) {
        style.color = parsed.color;
        style.opacity = parsed.opacity;
      }
    } else if (
      (entry.name === 'PenSize' || entry.name === 'LineSize') &&
      value !== null
    ) {
      const size = parseFloatSafe(value);
      if (size !== null) style.lineWidth = Math.min(10, Math.max(1, size));
    } else if (entry.name === 'Arrows' && value !== null) {
      style.arrows = value;
    } else if (entry.name === 'Toggle' && key === 'curved') {
      style.curved = parseBool(value);
    }
  }
  return style;
}

/**
 * Parse a KVA document. `fallbackFps` (the open video's fps) wins over
 * the stored VideoFramerate when provided. Returns null when the file
 * is not a KVA analysis at all.
 */
export function parseKva(xml: string, fallbackFps?: number): KvaImport | null {
  const root = parseXml(xml);
  if (!root || root.name !== 'KinoveaVideoAnalysis') return null;

  const imageSize = (childText(root, 'ImageSize') ?? '').split(';');
  const imageWidth = parseFloatSafe(imageSize[0] ?? null) ?? 0;
  const imageHeight = parseFloatSafe(imageSize[1] ?? null) ?? 0;
  if (imageWidth <= 0 || imageHeight <= 0) return null;

  const avgPerFrame = parseFloatSafe(childText(root, 'AverageTimeStampsPerFrame')) ?? 0;
  const firstTimestamp = parseFloatSafe(childText(root, 'FirstTimeStamp')) ?? 0;
  const storedFps = parseFloatSafe(childText(root, 'VideoFramerate')) ?? 0;
  const fps =
    fallbackFps && fallbackFps > 0 ? fallbackFps : storedFps > 0 ? storedFps : 30;

  /** Stream timestamp -> seconds in the video. */
  const toSeconds = (timestamp: number | null): number | null => {
    if (timestamp === null || timestamp < 0) return null;
    const frame =
      avgPerFrame > 0
        ? Math.round((timestamp - firstTimestamp) / avgPerFrame)
        : timestamp;
    return Math.max(0, frame / fps);
  };
  const tsOf = (element: XmlElement | null, name: string): number | null =>
    toSeconds(parseFloatSafe(childText(element, name)));

  const imported: Record<string, number> = {};
  const skippedMap = new Map<string, KvaReportItem>();
  const countImported = (type: string) => {
    imported[type] = (imported[type] ?? 0) + 1;
  };
  const countSkipped = (type: string, reason: KvaSkipReason) => {
    const key = `${type}|${reason}`;
    const existing = skippedMap.get(key);
    if (existing) existing.count += 1;
    else skippedMap.set(key, { type, count: 1, reason });
  };

  const annotations: Annotation[] = [];
  const keyframes: Keyframe[] = [];
  const tracks: Track[] = [];
  const customTools: PlacedCustomTool[] = [];

  /** Visibility window of a keyframe drawing from InfosFading. */
  const fadingWindow = (
    drawing: XmlElement,
    keyframeTime: number,
  ): { time: number; endTime: number | null } => {
    const fading = child(drawing, 'InfosFading');
    if (!fading) {
      // No fading info: a short window around the keyframe, so
      // drawings do not pile up for the whole video.
      const half = 10 / fps;
      return { time: Math.max(0, keyframeTime - half), endTime: keyframeTime + half };
    }
    if (parseBool(childText(fading, 'AlwaysVisible'))) {
      return { time: keyframeTime, endTime: null };
    }
    const enabled = parseBool(childText(fading, 'Enabled'));
    const useDefault = parseBool(childText(fading, 'UseDefault'));
    if (!enabled && !useDefault) return { time: keyframeTime, endTime: null };
    const opaque = parseFloatSafe(childText(fading, 'OpaqueFrames')) ?? 0;
    const frames = useDefault
      ? 20
      : (parseFloatSafe(childText(fading, 'Frames')) ?? 20);
    const half = (opaque + frames) / fps;
    return { time: Math.max(0, keyframeTime - half), endTime: keyframeTime + half };
  };

  const baseAnnotation = (
    drawing: XmlElement,
    keyframeTime: number,
  ): Pick<Annotation, 'id' | 'time' | 'endTime' | 'color' | 'lineWidth' | 'opacity'> => {
    const style = readStyle(drawing);
    const window = fadingWindow(drawing, keyframeTime);
    return {
      id: newAnnotationId(),
      time: window.time,
      endTime: window.endTime,
      color: style.color,
      lineWidth: style.lineWidth,
      opacity: style.opacity,
    };
  };

  const pointOf = (drawing: XmlElement, name: string): Point | null =>
    parsePoint(childText(drawing, name), imageWidth, imageHeight);

  const pointList = (drawing: XmlElement): Point[] => {
    const list = child(drawing, 'PointList');
    if (!list) return [];
    const points = children(list, 'Point')
      .map((p) => parsePoint(p.text.trim(), imageWidth, imageHeight))
      .filter((p): p is Point => p !== null);
    // Bound dense pencil strokes for the project file.
    const MAX_POINTS = 500;
    if (points.length <= MAX_POINTS) return points;
    const stride = Math.ceil(points.length / MAX_POINTS);
    const sampled = points.filter((_, i) => i % stride === 0);
    const last = points[points.length - 1] as Point;
    if (sampled[sampled.length - 1] !== last) sampled.push(last);
    return sampled;
  };

  const importDrawing = (drawing: XmlElement, keyframeTime: number) => {
    const type = drawing.name;
    const style = readStyle(drawing);
    const push = (annotation: Annotation) => {
      annotations.push(annotation);
      countImported(type);
    };
    switch (type) {
      case 'Line': {
        const start = pointOf(drawing, 'Start');
        const end = pointOf(drawing, 'End');
        if (!start || !end) return countSkipped(type, 'invalid');
        const hasArrow = /arrow/i.test(style.arrows) && !/^none$/i.test(style.arrows);
        push({
          ...baseAnnotation(drawing, keyframeTime),
          type: hasArrow ? 'arrow' : 'line',
          points: [start, end],
        });
        return;
      }
      case 'Angle': {
        const vertex = pointOf(drawing, 'PointO');
        const a = pointOf(drawing, 'PointA');
        const b = pointOf(drawing, 'PointB');
        if (!vertex || !a || !b) return countSkipped(type, 'invalid');
        push({
          ...baseAnnotation(drawing, keyframeTime),
          type: 'angle',
          points: [a, vertex, b],
        });
        return;
      }
      case 'Circle': {
        const center = pointOf(drawing, 'Origin');
        const radius = parseFloatSafe(childText(drawing, 'Radius'));
        if (!center || radius === null) return countSkipped(type, 'invalid');
        push({
          ...baseAnnotation(drawing, keyframeTime),
          type: 'ellipse',
          points: [
            { x: center.x - radius / imageWidth, y: center.y - radius / imageHeight },
            { x: center.x + radius / imageWidth, y: center.y + radius / imageHeight },
          ],
        });
        return;
      }
      case 'CrossMark': {
        const center = pointOf(drawing, 'CenterPoint');
        if (!center) return countSkipped(type, 'invalid');
        push({
          ...baseAnnotation(drawing, keyframeTime),
          type: 'cross',
          points: [center],
        });
        return;
      }
      case 'Label': {
        const position = pointOf(drawing, 'Position');
        if (!position) return countSkipped(type, 'invalid');
        push({
          ...baseAnnotation(drawing, keyframeTime),
          type: 'text',
          points: [position],
          text: childText(drawing, 'Text') ?? '',
        });
        return;
      }
      case 'Pencil':
      case 'Polyline':
      case 'TimePolyline': {
        const points = pointList(drawing);
        if (points.length < 2) return countSkipped(type, 'invalid');
        push({
          ...baseAnnotation(drawing, keyframeTime),
          type: 'freehand',
          points,
        });
        if (style.curved) countSkipped(type, 'approximated');
        return;
      }
      case 'Rectangle': {
        const corners = [
          pointOf(drawing, 'PointUpperLeft'),
          pointOf(drawing, 'PointUpperRight'),
          pointOf(drawing, 'PointLowerRight'),
          pointOf(drawing, 'PointLowerLeft'),
        ].filter((p): p is Point => p !== null);
        if (corners.length < 2) return countSkipped(type, 'invalid');
        const xs = corners.map((p) => p.x);
        const ys = corners.map((p) => p.y);
        push({
          ...baseAnnotation(drawing, keyframeTime),
          type: 'rectangle',
          points: [
            { x: Math.min(...xs), y: Math.min(...ys) },
            { x: Math.max(...xs), y: Math.max(...ys) },
          ],
        });
        return;
      }
      case 'GenericPosture': {
        const positions = child(drawing, 'Positions');
        const points = positions
          ? children(positions, 'Point')
              .map((p) => parsePoint(p.text.trim(), imageWidth, imageHeight))
              .filter((p): p is Point => p !== null)
          : [];
        if (points.length < 2) return countSkipped(type, 'invalid');
        // The tool definition lives outside the KVA: import the
        // points as a custom tool without segments/angles.
        const definition: CustomToolDef = {
          id: newCustomToolId('kva-tool'),
          name: drawing.attrs.name?.trim() || 'Imported posture',
          points: points.map((_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}` })),
          segments: [],
          angles: [],
          color: style.color,
          lineWidth: style.lineWidth,
          opacity: style.opacity,
        };
        const window = fadingWindow(drawing, keyframeTime);
        customTools.push({
          id: newCustomToolId('kva-placed'),
          definition,
          points,
          time: window.time,
          endTime: window.endTime,
        });
        countImported(type);
        countSkipped(type, 'noDefinition');
        return;
      }
      default:
        countSkipped(type, 'unsupported');
    }
  };

  // Keyframes and their drawings.
  for (const keyframeElement of children(child(root, 'Keyframes'), 'Keyframe')) {
    const time =
      tsOf(keyframeElement, 'Timestamp') ?? tsOf(keyframeElement, 'Position') ?? 0;
    const name =
      childText(keyframeElement, 'Name') ?? childText(keyframeElement, 'Title') ?? '';
    const comment = stripRtf(childText(keyframeElement, 'Comment') ?? '');
    keyframes.push({
      id: newKeyframeId(),
      time,
      comment: name && comment ? `${name}\n${comment}` : name || comment,
    });
    countImported('Keyframe');
    for (const drawing of child(keyframeElement, 'Drawings')?.children ?? []) {
      importDrawing(drawing, time);
    }
  }

  // Detached chronometers and counters.
  for (const chrono of children(child(root, 'Chronos'), 'Chrono')) {
    const position = pointOf(chrono, 'Position');
    if (!position) {
      countSkipped('Chrono', 'invalid');
      continue;
    }
    const values = child(chrono, 'Values');
    const start = tsOf(values, 'StartCounting');
    const stop = tsOf(values, 'StopCounting');
    const visible = tsOf(values, 'Visible');
    const invisible = tsOf(values, 'Invisible');
    const style = readStyle(chrono);
    annotations.push({
      id: newAnnotationId(),
      type: 'stopwatch',
      points: [position],
      time: visible ?? start ?? 0,
      endTime: invisible,
      color: style.color,
      lineWidth: style.lineWidth,
      opacity: style.opacity,
      text: chrono.attrs.name?.trim() || undefined,
      stopwatchStart: start ?? visible ?? 0,
      stopwatchEnd: stop,
    });
    countImported('Chrono');
  }
  for (const multi of children(child(root, 'Chronos'), 'ChronoMulti')) {
    const position = pointOf(multi, 'Position');
    const values = child(multi, 'Values');
    const sections = children(child(values, 'Sections'), 'Section');
    if (!position || sections.length === 0) {
      countSkipped('ChronoMulti', 'invalid');
      continue;
    }
    const style = readStyle(multi);
    for (const section of sections) {
      const [startRaw, endRaw] = section.text.trim().split(';');
      const start = toSeconds(parseFloatSafe(startRaw ?? null));
      const end = toSeconds(parseFloatSafe(endRaw ?? null));
      annotations.push({
        id: newAnnotationId(),
        type: 'stopwatch',
        points: [position],
        time: start ?? 0,
        endTime: end,
        color: style.color,
        lineWidth: style.lineWidth,
        opacity: style.opacity,
        text: section.attrs.name?.trim() || multi.attrs.name?.trim() || undefined,
        stopwatchStart: start ?? 0,
        stopwatchEnd: end,
      });
    }
    countImported('ChronoMulti');
  }
  for (const counter of children(child(root, 'Chronos'), 'Counter')) {
    const position = pointOf(counter, 'Position');
    if (!position) {
      countSkipped('Counter', 'invalid');
      continue;
    }
    const values = child(counter, 'Values');
    const beats = children(child(values, 'Beats'), 'Beat').length;
    const style = readStyle(counter);
    annotations.push({
      id: newAnnotationId(),
      type: 'counter',
      points: [position],
      time: tsOf(values, 'Visible') ?? 0,
      endTime: tsOf(values, 'Invisible'),
      color: style.color,
      lineWidth: style.lineWidth,
      opacity: style.opacity,
      text: counter.attrs.name?.trim() || undefined,
      counterValue: beats,
    });
    countImported('Counter');
    countSkipped('Counter', 'approximated');
  }

  // Tracks / trajectories.
  for (const trackElement of children(child(root, 'Tracks'), 'Track')) {
    const list = child(trackElement, 'TrackPointList');
    const samples = [];
    for (const entry of children(list, 'TrackPoint')) {
      const [xRaw, yRaw, tRaw] = entry.text.trim().split(';');
      const point = parsePoint(
        xRaw !== undefined && yRaw !== undefined ? `${xRaw};${yRaw}` : null,
        imageWidth,
        imageHeight,
      );
      const time = toSeconds(parseFloatSafe(tRaw ?? null));
      if (!point || time === null) continue;
      samples.push({ time, point, source: 'manual' as const, confidence: 1 });
    }
    if (samples.length === 0) {
      countSkipped('Track', 'invalid');
      continue;
    }
    const style = readStyle(trackElement);
    tracks.push({
      id: newCustomToolId('kva-track'),
      name: trackElement.attrs.name?.trim() || `Track ${tracks.length + 1}`,
      color: style.color,
      visible: parseBool(childText(trackElement, 'IsVisible')) ||
        childText(trackElement, 'IsVisible') === null,
      samples: samples.sort((a, b) => a.time - b.time),
    });
    countImported('Track');
  }

  // Spotlights and auto numbers.
  for (const spotlight of children(child(root, 'Spotlights'), 'Spotlight')) {
    const center = pointOf(spotlight, 'Center');
    const radius = parseFloatSafe(childText(spotlight, 'Radius'));
    const time = tsOf(spotlight, 'Time') ?? 0;
    if (!center || radius === null) {
      countSkipped('Spotlight', 'invalid');
      continue;
    }
    annotations.push({
      id: newAnnotationId(),
      type: 'ellipse',
      points: [
        { x: center.x - radius / imageWidth, y: center.y - radius / imageHeight },
        { x: center.x + radius / imageWidth, y: center.y + radius / imageHeight },
      ],
      time,
      endTime: time + 2,
      color: '#ffffff',
      lineWidth: 2.5,
      opacity: 0.9,
    });
    countImported('Spotlight');
    countSkipped('Spotlight', 'approximated');
  }
  const numberSequence =
    child(root, 'NumberSequence') ?? child(root, 'AutoNumbers');
  for (const autoNumber of children(numberSequence, 'AutoNumber')) {
    const location = pointOf(autoNumber, 'Location');
    if (!location) {
      countSkipped('AutoNumber', 'invalid');
      continue;
    }
    const style = readStyle(autoNumber);
    annotations.push({
      id: newAnnotationId(),
      type: 'text',
      points: [location],
      time: tsOf(autoNumber, 'Time') ?? 0,
      endTime: null,
      color: style.color,
      lineWidth: style.lineWidth,
      opacity: style.opacity,
      text: childText(autoNumber, 'Value') ?? '',
    });
    countImported('AutoNumber');
  }

  // Trackability: tracked drawings stay at their stored geometry.
  const trackable = children(child(root, 'Trackability'), 'TrackableDrawing');
  for (const entry of trackable) {
    void entry;
    countSkipped('TrackableDrawing', 'frozenTracked');
  }
  for (const name of ['VideoFilters', 'CameraMotion', 'TestGrid', 'CoordinateSystem']) {
    if (child(root, name)) countSkipped(name, 'unsupported');
  }

  // Calibration (plane quad or line), current and legacy spellings.
  let calibration: CalibrationPoint[] = [];
  let plane: PlaneSettings | null = null;
  let lineCalibration: LineCalibration | null = null;
  const calibrationElement = child(root, 'Calibration');
  const unitName = (
    child(calibrationElement, 'Unit')?.text.trim() ?? 'Meters'
  ).toLowerCase();
  const unitFactor = UNIT_TO_METERS[unitName];
  const planeElement = child(calibrationElement, 'CalibrationPlane');
  const lineElement = child(calibrationElement, 'CalibrationLine');
  if (planeElement && unitFactor !== undefined) {
    const size = (childText(planeElement, 'Size') ?? '').split(';');
    const width = (parseFloatSafe(size[0] ?? null) ?? 0) * unitFactor;
    const height = (parseFloatSafe(size[1] ?? null) ?? 0) * unitFactor;
    const quad = child(planeElement, 'Quadrilateral');
    const corners = ['A', 'B', 'C', 'D'].map((name) =>
      parsePoint(childText(quad, name), imageWidth, imageHeight),
    );
    if (width > 0 && height > 0 && corners.every((c) => c !== null)) {
      const planeCorners: Point[] = [
        { x: 0, y: 0 },
        { x: width, y: 0 },
        { x: width, y: height },
        { x: 0, y: height },
      ];
      const targetIds = ['corner-0-0', 'corner-w-0', 'corner-w-h', 'corner-0-h'];
      calibration = corners.map((image, i) => ({
        targetId: targetIds[i] as string,
        image: image as Point,
        plane: planeCorners[i] as Point,
      }));
      plane = { presetId: 'custom', width, height };
      countImported('CalibrationPlane');
    } else {
      countSkipped('CalibrationPlane', 'invalid');
    }
  } else if (lineElement && unitFactor !== undefined) {
    const length = (parseFloatSafe(childText(lineElement, 'Length')) ?? 0) * unitFactor;
    const segment = child(lineElement, 'Segment');
    const a = parsePoint(childText(segment, 'A'), imageWidth, imageHeight);
    const b = parsePoint(childText(segment, 'B'), imageWidth, imageHeight);
    if (length > 0 && a && b) {
      lineCalibration = { a, b, meters: length };
      countImported('CalibrationLine');
    } else {
      countSkipped('CalibrationLine', 'invalid');
    }
  } else if (calibrationElement) {
    countSkipped('Calibration', 'unsupported');
  }

  return {
    formatVersion: childText(root, 'FormatVersion') ?? '',
    producer: childText(root, 'Producer') ?? '',
    originalFilename: childText(root, 'OriginalFilename') ?? '',
    imageWidth,
    imageHeight,
    fps,
    annotations,
    keyframes: keyframes.sort((a, b) => a.time - b.time),
    tracks,
    customTools,
    calibration,
    plane,
    lineCalibration,
    imported,
    skipped: [...skippedMap.values()].sort((a, b) => a.type.localeCompare(b.type)),
  };
}
