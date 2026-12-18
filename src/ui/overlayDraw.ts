// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Canvas 2D scene drawing shared by the on-screen annotation overlay
 * and image export (phase 7a): the same code renders annotations,
 * calibration grid and track trajectories on screen (scale =
 * devicePixelRatio) and into exported frames (scale proportional to
 * the export resolution), so exports look like the stage. All
 * coordinates crossing this boundary are normalized image points
 * (0..1) or plane meters; pixels stay inside the draw code.
 */

import {
  annotationStyle,
  boundingBox,
  formatStopwatch,
  stopwatchElapsed,
  type Annotation,
} from '../core/annotations';
import {
  applyHomography,
  type Homography,
  type Point,
} from '../core/homography';
import {
  planeGridLines,
  planeLines,
  type PlanePreset,
  type PlaneSpec,
} from '../core/plane';
import type { CalibrationPoint } from '../core/project';
import {
  interpolateAt,
  smoothSamples,
  trackKinematics,
  type Track,
} from '../core/tracks';

/** Annotation plus an optional pre-localized measurement label. */
export type OverlayAnnotation = Annotation & { displayLabel?: string };

export interface OverlayScene {
  annotations: OverlayAnnotation[];
  draft: {
    type: Annotation['type'];
    points: Point[];
    color: string;
    lineWidth?: number;
    opacity?: number;
  } | null;
  selectedId: string | null;
  calibration: CalibrationPoint[];
  calibrating: boolean;
  showGrid: boolean;
  plane: PlaneSpec;
  preset: PlanePreset;
  /** Plane -> image homography for grid projection (null if uncalibrated). */
  planeToImage: Homography | null;
  cursor: Point | null;
  /** Visible tracks drawn as trajectories (phase 4). */
  tracks: Track[];
  selectedTrackId: string | null;
  /** Current playback time: past trail solid, future faint. */
  time: number;
  /** Trail length in seconds; 0 = whole track. */
  trailSeconds: number;
  /** Color trajectory segments by speed instead of track color. */
  speedColor: boolean;
  /** Smoothing window for drawn trajectory. */
  smoothingWindow: number;
  /** Image -> plane homography for speed coloring (null = normalized). */
  homography: Homography | null;
}

/**
 * Draw the overlay scene into a `w` x `h` pixel context. `scale`
 * multiplies line widths, fonts and handles (devicePixelRatio on
 * screen, resolution-relative on export).
 */
export function drawOverlayScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  scale: number,
  scene: OverlayScene,
): void {
  const {
    annotations, draft, selectedId, calibration, calibrating,
    showGrid, plane, preset, planeToImage, cursor,
    tracks, selectedTrackId, time, trailSeconds, speedColor,
    smoothingWindow, homography,
  } = scene;
  // No clearRect here: export composites over the video frame;
  // the on-screen overlay clears its own canvas before calling.
  const px = (p: Point): Point => ({ x: p.x * w, y: p.y * h });

  // Projected plane grid + markings.
  if (showGrid && planeToImage) {
    const drawSegment = (
      from: Point, to: Point, style: string, lineWidth: number,
    ) => {
      const a = applyHomography(planeToImage, from);
      const b = applyHomography(planeToImage, to);
      if (!a || !b) return;
      const pa = px(a);
      const pb = px(b);
      ctx.strokeStyle = style;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    };
    for (const seg of planeGridLines(plane)) {
      drawSegment(seg.from, seg.to, 'rgba(255,255,255,0.22)', scale);
    }
    for (const seg of planeLines(plane, preset)) {
      drawSegment(
        seg.from, seg.to,
        seg.kind === 'boundary' ? 'rgba(245,166,35,0.95)' : 'rgba(255,255,255,0.75)',
        (seg.kind === 'boundary' ? 2.5 : 1.8) * scale,
      );
    }
  }

  const drawLabel = (text: string, at: Point, color: string) => {
    ctx.font = `600 ${14 * scale}px system-ui, sans-serif`;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 3 * scale;
    ctx.strokeText(text, at.x, at.y);
    ctx.fillStyle = color;
    ctx.fillText(text, at.x, at.y);
  };

  /** Rounded chip with centered text (stopwatch / counter). */
  const drawChip = (
    center: Point, text: string, color: string, fontPx: number,
  ) => {
    ctx.font = `700 ${fontPx * scale}px ui-monospace, Consolas, monospace`;
    const textWidth = ctx.measureText(text).width;
    const padX = 8 * scale;
    const height = (fontPx + 10) * scale;
    const width = textWidth + padX * 2;
    const x = center.x - width / 2;
    const y = center.y - height / 2;
    ctx.fillStyle = 'rgba(10,14,18,0.82)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8 * scale;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 7 * scale);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, center.x, center.y + scale);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  };

  const drawAnnotation = (
    annotation: OverlayAnnotation,
    selected: boolean,
  ) => {
    const { points, type } = annotation;
    if (points.length === 0) return;
    const style = annotationStyle(annotation);
    const pts = points.map(px);
    const first = pts[0] as Point;
    ctx.save();
    ctx.globalAlpha = style.opacity;
    ctx.strokeStyle = style.color;
    ctx.fillStyle = style.color;
    ctx.lineWidth = (style.lineWidth + (selected ? 1 : 0)) * scale;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const drawHandles = () => {
      if (!selected) return;
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5 * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    const labelAt = (text: string | undefined, at: Point) => {
      if (text) drawLabel(text, at, style.color);
    };

    if (type === 'marker' || type === 'text') {
      ctx.beginPath();
      ctx.arc(first.x, first.y, 6 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(first.x, first.y, 1.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      labelAt(annotation.text, { x: first.x + 10 * scale, y: first.y - 8 * scale });
      ctx.restore();
      return;
    }
    if (type === 'cross') {
      const arm = 11 * scale;
      ctx.beginPath();
      ctx.moveTo(first.x - arm, first.y);
      ctx.lineTo(first.x + arm, first.y);
      ctx.moveTo(first.x, first.y - arm);
      ctx.lineTo(first.x, first.y + arm);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(first.x, first.y, 2 * scale, 0, Math.PI * 2);
      ctx.fill();
      labelAt(annotation.text, { x: first.x + 14 * scale, y: first.y - 8 * scale });
      drawHandles();
      ctx.restore();
      return;
    }
    if (type === 'stopwatch') {
      const elapsed = formatStopwatch(stopwatchElapsed(annotation, time));
      drawChip(first, elapsed, style.color, 16);
      labelAt(annotation.text, { x: first.x + 52 * scale, y: first.y - 14 * scale });
      ctx.restore();
      return;
    }
    if (type === 'counter') {
      drawChip(first, String(annotation.counterValue ?? 0), style.color, 18);
      labelAt(annotation.text, { x: first.x + 26 * scale, y: first.y - 14 * scale });
      ctx.restore();
      return;
    }
    if (type === 'rectangle' || type === 'ellipse') {
      const second = pts[1] ?? (cursor ? px(cursor) : undefined);
      if (second) {
        const { min, max } = boundingBox(first, second);
        ctx.beginPath();
        if (type === 'rectangle') {
          ctx.rect(min.x, min.y, max.x - min.x, max.y - min.y);
        } else {
          ctx.ellipse(
            (min.x + max.x) / 2,
            (min.y + max.y) / 2,
            Math.max(0.5, (max.x - min.x) / 2),
            Math.max(0.5, (max.y - min.y) / 2),
            0, 0, Math.PI * 2,
          );
        }
        ctx.save();
        ctx.globalAlpha = style.opacity * 0.14;
        ctx.fill();
        ctx.restore();
        ctx.stroke();
        labelAt(
          annotation.displayLabel ?? annotation.text,
          { x: min.x, y: min.y - 8 * scale },
        );
      }
      drawHandles();
      ctx.restore();
      return;
    }
    if (type === 'polygon') {
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
      if (pts.length >= 3) {
        ctx.closePath();
        ctx.save();
        ctx.globalAlpha = style.opacity * 0.14;
        ctx.fill();
        ctx.restore();
      }
      ctx.stroke();
      labelAt(
        annotation.displayLabel ?? annotation.text,
        { x: first.x + 10 * scale, y: first.y - 8 * scale },
      );
      drawHandles();
      ctx.restore();
      return;
    }
    // line, arrow, angle, freehand: polyline (+ arrowhead / arms).
    ctx.beginPath();
    if (type === 'angle' && pts.length >= 2) {
      const vertex = (pts[1] ?? first) as Point;
      ctx.moveTo(first.x, first.y);
      ctx.lineTo(vertex.x, vertex.y);
      if (pts[2]) ctx.lineTo(pts[2].x, pts[2].y);
    } else {
      ctx.moveTo(first.x, first.y);
      for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    if (type === 'arrow' && pts.length >= 2) {
      const tip = pts[pts.length - 1] as Point;
      const from = pts[pts.length - 2] as Point;
      const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
      const head = 14 * scale;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(
        tip.x - head * Math.cos(angle - Math.PI / 7),
        tip.y - head * Math.sin(angle - Math.PI / 7),
      );
      ctx.lineTo(
        tip.x - head * Math.cos(angle + Math.PI / 7),
        tip.y - head * Math.sin(angle + Math.PI / 7),
      );
      ctx.closePath();
      ctx.fill();
    }
    const mid = pts[Math.floor(pts.length / 2)] as Point;
    labelAt(
      annotation.displayLabel ?? annotation.text,
      { x: mid.x + 10 * scale, y: mid.y - 8 * scale },
    );
    drawHandles();
    ctx.restore();
  };

  for (const annotation of annotations) {
    drawAnnotation(annotation, annotation.id === selectedId);
  }
  if (draft) {
    drawAnnotation(
      {
        id: 'draft',
        type: draft.type,
        points: draft.points,
        time,
        endTime: null,
        color: draft.color,
        lineWidth: draft.lineWidth,
        opacity: draft.opacity,
      },
      true,
    );
    if (
      cursor && draft.points.length > 0 &&
      draft.type !== 'freehand' && draft.type !== 'rectangle' &&
      draft.type !== 'ellipse'
    ) {
      const last = px(draft.points[draft.points.length - 1] as Point);
      const cur = px(cursor);
      ctx.strokeStyle = draft.color;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([6 * scale, 5 * scale]);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
  }

  // Track trajectories: past solid, future faint, sample dots,
  // interpolated position marker at the current time.
  for (const track of tracks) {
    if (!track.visible || track.samples.length === 0) continue;
    const selected = track.id === selectedTrackId;
    const samples = smoothSamples(track.samples, smoothingWindow);
    const kinematics = speedColor
      ? trackKinematics(track, homography, { smoothingWindow })
      : null;
    const maxSpeed = kinematics
      ? Math.max(1e-9, ...kinematics.map((k) => k.speed))
      : 1;
    const speedStroke = (speed: number): string => {
      const f = Math.min(1, speed / maxSpeed);
      // Blue (slow) -> green -> amber -> red (fast).
      return `hsl(${Math.round(220 - 220 * f)} 90% 60%)`;
    };
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (let i = 0; i + 1 < samples.length; i++) {
      const a = samples[i] as (typeof samples)[number];
      const b = samples[i + 1] as (typeof samples)[number];
      if (trailSeconds > 0 && b.time < time - trailSeconds) continue;
      const future = a.time > time;
      ctx.globalAlpha = future ? 0.3 : selected ? 1 : 0.8;
      ctx.strokeStyle = kinematics
        ? speedStroke(kinematics[i]?.speed ?? 0)
        : track.color;
      ctx.lineWidth = (selected ? 3 : 2.2) * scale;
      const pa = px(a.point);
      const pb = px(b.point);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (const sample of samples) {
      if (trailSeconds > 0 && sample.time < time - trailSeconds) continue;
      const p = px(sample.point);
      ctx.fillStyle = track.color;
      ctx.globalAlpha = sample.time > time ? 0.35 : 0.95;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (sample.source === 'auto' ? 2.4 : 3.2) * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    const here = interpolateAt(samples, time);
    if (here) {
      const p = px(here);
      ctx.strokeStyle = track.color;
      ctx.lineWidth = 2.4 * scale;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Calibration handles.
  calibration.forEach((point, index) => {
    const p = px(point.image);
    ctx.fillStyle = '#f5a623';
    ctx.strokeStyle = '#101418';
    ctx.lineWidth = 2 * scale;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 8 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#101418';
    ctx.font = `700 ${11 * scale}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(index + 1), p.x, p.y);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  });
  if (calibrating && cursor) {
    const p = px(cursor);
    ctx.strokeStyle = 'rgba(245,166,35,0.8)';
    ctx.lineWidth = scale;
    ctx.beginPath();
    ctx.moveTo(p.x - 12 * scale, p.y);
    ctx.lineTo(p.x + 12 * scale, p.y);
    ctx.moveTo(p.x, p.y - 12 * scale);
    ctx.lineTo(p.x, p.y + 12 * scale);
    ctx.stroke();
  }
}
