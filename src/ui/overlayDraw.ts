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
  annotationOpacityAt,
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
import { courtMarkings } from '../core/courts';
import {
  orientedPlaneSpec,
  planeGridLines,
  planeLines,
  type PlaneOrientation,
  type PlanePreset,
  type PlaneSpec,
} from '../core/plane';
import type { CalibrationPoint } from '../core/project';
import {
  interpolateAt,
  isBallTrack,
  smoothSamples,
  trackKinematics,
  type Track,
} from '../core/tracks';

/** Annotation plus an optional pre-localized measurement label. */
export type OverlayAnnotation = Annotation & { displayLabel?: string };

/** Tracked joint angle resolved at the scene time (phase 8a). */
export interface OverlayTrackedAngle {
  id: string;
  name: string;
  color: string;
  selected: boolean;
  /** Interpolated normalized image positions. */
  vertex: Point;
  armA: Point;
  armB: Point;
  degrees: number;
  reflex: boolean;
}

/** Stick-figure segment resolved at the scene time (phase 8b). */
export interface OverlaySegment {
  id: string;
  name: string;
  color: string;
  selected: boolean;
  from: Point;
  to: Point;
  /** Pre-localized length label, e.g. "0.42 m". */
  label: string;
}

/** Placed custom tool resolved with measurement labels (phase 9b). */
export interface OverlayCustomTool {
  id: string;
  name: string;
  color: string;
  lineWidth: number;
  opacity: number;
  selected: boolean;
  points: { name: string; point: Point }[];
  segments: { from: Point; to: Point; label: string }[];
  angles: { vertex: Point; armA: Point; armB: Point; label: string }[];
}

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
  /** Regulation court/field internal markings (courts.ts). */
  showMarkings?: boolean;
  /** Marking opacity 0..1 (default 0.9). */
  markingOpacity?: number;
  /** Plane size in the oriented frame (see planeOrientation). */
  plane: PlaneSpec;
  /** Court rotation in the image; absent = 0 (horizontal). */
  planeOrientation?: PlaneOrientation;
  preset: PlanePreset;
  /** Plane -> image homography for grid projection (null if uncalibrated). */
  planeToImage: Homography | null;
  cursor: Point | null;
  /** Visible tracks drawn as trajectories (phase 4). */
  tracks: Track[];
  selectedTrackId: string | null;
  /** Flight to flash with a halo (diagnostics click); null = none. */
  highlightTrackId?: string | null;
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
  /** Tracked joint angles at the scene time (phase 8a). */
  trackedAngles?: OverlayTrackedAngle[];
  /** Stick-figure segments at the scene time (phase 8b). */
  segments?: OverlaySegment[];
  /** Estimated center of mass marker (phase 8b), pre-localized label. */
  centerOfMass?: { point: Point; label: string } | null;
  /** Line-calibration reference being edited (phase 8b). */
  lineCalibration?: { a: Point; b: Point; label: string } | null;
  /** Line-calibration scale for speed coloring without a homography. */
  lineMetersPerPixel?: number | null;
  /**
   * Calibration margin (fraction of frame per side): the canvas is
   * extended beyond the video so off-frame calibration points and
   * court markings outside the shot stay visible/draggable.
   */
  viewportMargin?: number;
  /** Selected calibration point index (keyboard nudge target). */
  selectedCalibrationIndex?: number | null;
  /** Placed custom tools visible at the scene time (phase 9b). */
  customTools?: OverlayCustomTool[];
  /** Custom tool being placed: clicked points + next point name. */
  customDraft?: { points: Point[]; nextName: string; color: string } | null;
  /** Imported bitmap/SVG overlays resolved at the scene time. */
  imageOverlays?: {
    image: CanvasImageSource | null;
    /** Normalized rect in image coordinates. */
    x: number;
    y: number;
    width: number;
    height: number;
    opacity: number;
  }[];
  /** Cadence/metronome beat overlay (phase 0..1 within the beat). */
  metronome?: { bpm: number; phase: number; label: string } | null;
  /** Lens-distortion preview grid (radial k1/k2), drawn distorted. */
  lensGrid?: { k1: number; k2: number } | null;
  /**
   * Live data overlay over the image (maintainer, 2026-12-21):
   * collected tracking data drawn on the stage — direction arrows,
   * current-point labels (name, confidence, speed), detection
   * boxes, ball segment markers, HUD summary. Same rendering in
   * exports, so exported frames match the stage.
   */
  dataOverlay?: {
    arrows: boolean;
    labels: boolean;
    boxes: boolean;
    hud: boolean;
    /** Pre-localized HUD line, e.g. counts summary. */
    hudText?: string;
    /** Unit suffixes pre-localized by the caller. */
    planeSpeedUnit?: string;
    imageSpeedUnit?: string;
  } | null;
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
    showGrid, showMarkings = true, markingOpacity = 0.9,
    plane, preset, planeToImage, cursor,
    tracks, selectedTrackId, highlightTrackId = null, time, trailSeconds, speedColor,
    smoothingWindow, homography, trackedAngles = [], segments = [],
    centerOfMass = null, lineCalibration = null, lineMetersPerPixel = null,
    customTools = [], customDraft = null,
    viewportMargin = 0, selectedCalibrationIndex = null,
  } = scene;
  // No clearRect here: export composites over the video frame;
  // the on-screen overlay clears its own canvas before calling.
  const margin = Math.max(0, viewportMargin);
  const px = (p: Point): Point => ({
    x: ((p.x + margin) / (1 + 2 * margin)) * w,
    y: ((p.y + margin) / (1 + 2 * margin)) * h,
  });

  // Projected plane grid (faint), boundary and regulation court
  // markings (bright). Markings are sampled polylines in plane
  // metres, so circles project to correct perspective ellipses and
  // update live while calibration corners are dragged.
  if ((showGrid || showMarkings) && planeToImage) {
    const project = (points: Point[]): Point[] | null => {
      const projected: Point[] = [];
      for (const point of points) {
        const mapped = applyHomography(planeToImage, point);
        if (!mapped) return null;
        projected.push(px(mapped));
      }
      return projected;
    };
    const strokePolyline = (
      points: Point[], style: string, lineWidth: number, closed = false,
    ) => {
      const projected = project(points);
      if (!projected || projected.length < 2) return;
      ctx.strokeStyle = style;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      projected.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      if (closed) ctx.closePath();
      ctx.stroke();
    };
    const planeOrientation = scene.planeOrientation ?? 0;
    // Markings are built in the canonical frame, then rotated.
    const canonicalPlane = orientedPlaneSpec(plane, planeOrientation);
    const drawPlaneLines = (alphaScale: number) => {
      if (showGrid) {
        for (const seg of planeGridLines(plane)) {
          strokePolyline([seg.from, seg.to],
            `rgba(255,255,255,${0.20 * alphaScale})`, scale);
        }
      }
      if (showMarkings) {
        const alpha = Math.max(0, Math.min(1, markingOpacity)) * alphaScale;
        // Dark underlay keeps white court lines readable on bright video.
        for (const marking of courtMarkings(preset.id, canonicalPlane, planeOrientation)) {
          if (marking.spot) continue;
          strokePolyline(marking.points, `rgba(0,0,0,${0.45 * alpha})`,
            3.4 * scale, marking.closed);
        }
        for (const marking of courtMarkings(preset.id, canonicalPlane, planeOrientation)) {
          if (marking.spot) {
            const projected = project(marking.points);
            const at = projected?.[0];
            if (!at) continue;
            ctx.fillStyle = `rgba(255,255,255,${alpha})`;
            ctx.beginPath();
            ctx.arc(at.x, at.y, 3 * scale, 0, Math.PI * 2);
            ctx.fill();
            continue;
          }
          strokePolyline(marking.points, `rgba(255,255,255,${alpha})`,
            2 * scale, marking.closed);
        }
      }
      for (const seg of planeLines(plane)) {
        strokePolyline([seg.from, seg.to],
          `rgba(245,166,35,${0.95 * alphaScale})`, 2.5 * scale);
      }
    };
    if (margin > 0) {
      // Outside the frame the court is drawn faint; inside, full
      // strength. The frame edge itself is outlined so the user sees
      // where the shot ends.
      drawPlaneLines(0.4);
      const frameTopLeft = px({ x: 0, y: 0 });
      const frameBottomRight = px({ x: 1, y: 1 });
      ctx.save();
      ctx.beginPath();
      ctx.rect(frameTopLeft.x, frameTopLeft.y,
        frameBottomRight.x - frameTopLeft.x,
        frameBottomRight.y - frameTopLeft.y);
      ctx.clip();
      drawPlaneLines(1);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.5 * scale;
      ctx.strokeRect(frameTopLeft.x, frameTopLeft.y,
        frameBottomRight.x - frameTopLeft.x,
        frameBottomRight.y - frameTopLeft.y);
    } else {
      drawPlaneLines(1);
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
    ctx.globalAlpha = annotationOpacityAt(annotation, time);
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

    if (type === 'spotlight' || type === 'grid') {
      const second = pts[1] ?? (cursor ? px(cursor) : undefined);
      if (second) {
        const { min, max } = boundingBox(first, second);
        const w = max.x - min.x;
        const h = max.y - min.y;
        if (type === 'spotlight') {
          // Dim everything outside the ellipse (Kinovea spotlight).
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, w, h);
          ctx.ellipse(min.x + w / 2, min.y + h / 2,
            Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2, true);
          ctx.fillStyle = '#000000';
          ctx.globalAlpha = 0.55 * annotationOpacityAt(annotation, time);
          ctx.fill('evenodd');
          ctx.restore();
          ctx.beginPath();
          ctx.ellipse(min.x + w / 2, min.y + h / 2,
            Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          const cols = Math.min(20, Math.max(1, annotation.gridCols ?? 4));
          const rows = Math.min(20, Math.max(1, annotation.gridRows ?? 4));
          ctx.beginPath();
          for (let i = 0; i <= cols; i += 1) {
            const x = min.x + (w * i) / cols;
            ctx.moveTo(x, min.y); ctx.lineTo(x, max.y);
          }
          for (let i = 0; i <= rows; i += 1) {
            const y = min.y + (h * i) / rows;
            ctx.moveTo(min.x, y); ctx.lineTo(max.x, y);
          }
          ctx.stroke();
        }
        labelAt(annotation.displayLabel ?? annotation.text,
          { x: min.x, y: min.y - 8 * scale });
      }
      drawHandles();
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

  // Imported bitmap/SVG overlays sit under the drawings.
  for (const overlay of scene.imageOverlays ?? []) {
    if (!overlay.image) continue;
    const topLeft = px({ x: overlay.x, y: overlay.y });
    const bottomRight = px({
      x: overlay.x + overlay.width,
      y: overlay.y + overlay.height,
    });
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, overlay.opacity));
    try {
      ctx.drawImage(
        overlay.image,
        topLeft.x,
        topLeft.y,
        bottomRight.x - topLeft.x,
        bottomRight.y - topLeft.y,
      );
    } catch {
      // Broken image element: skip, never kill the scene.
    }
    ctx.restore();
  }

  // Lens-distortion preview: an ideal grid warped by the radial
  // model, so straightening a known straight line is visual.
  if (scene.lensGrid && (scene.lensGrid.k1 !== 0 || scene.lensGrid.k2 !== 0)) {
    const { k1, k2 } = scene.lensGrid;
    const warp = (p: Point): Point => {
      const dx = p.x - 0.5;
      const dy = p.y - 0.5;
      const r2 = dx * dx + dy * dy;
      const factor = 1 + k1 * r2 + k2 * r2 * r2;
      return { x: 0.5 + dx * factor, y: 0.5 + dy * factor };
    };
    ctx.save();
    ctx.strokeStyle = 'rgba(64,196,255,0.55)';
    ctx.lineWidth = scale;
    for (let i = 0; i <= 8; i++) {
      for (const vertical of [true, false]) {
        ctx.beginPath();
        for (let s = 0; s <= 32; s++) {
          const u = i / 8;
          const v = s / 32;
          const p = px(warp(vertical ? { x: u, y: v } : { x: v, y: u }));
          if (s === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  for (const annotation of annotations) {
    drawAnnotation(annotation, annotation.id === selectedId);
  }

  // Metronome beat overlay: pulsing dot + phase bar, top-left.
  if (scene.metronome) {
    const { phase, label } = scene.metronome;
    const pulse = Math.max(0, 1 - phase * 3);
    const cx = 34 * scale;
    const cy = 34 * scale;
    ctx.save();
    ctx.globalAlpha = 0.35 + 0.65 * pulse;
    ctx.fillStyle = '#e3b341';
    ctx.beginPath();
    ctx.arc(cx, cy, (8 + 7 * pulse) * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(16 * scale, 54 * scale, 120 * scale, 6 * scale);
    ctx.fillStyle = '#e3b341';
    ctx.fillRect(16 * scale, 54 * scale, 120 * scale * phase, 6 * scale);
    ctx.fillStyle = '#ffffff';
    ctx.font = `600 ${13 * scale}px system-ui, sans-serif`;
    ctx.fillText(label, 58 * scale, 39 * scale);
    ctx.restore();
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
    const kinematics = (speedColor || scene.dataOverlay?.labels)
      ? trackKinematics(track, homography, {
          smoothingWindow,
          planeSize: plane,
          lineScale: lineMetersPerPixel
            ? { metersPerPixel: lineMetersPerPixel, imageWidth: w, imageHeight: h }
            : null,
        })
      : null;
    const maxSpeed = kinematics
      ? Math.max(1e-9, ...kinematics.map((k) => k.speed).filter(Number.isFinite))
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
      const segmentSpeed = kinematics?.[i]?.speed;
      // Off-plane (airborne) segments keep the track color, dashed:
      // no plane speed exists to color them by.
      ctx.setLineDash(
        kinematics && !Number.isFinite(segmentSpeed ?? Number.NaN)
          ? [5 * scale, 4 * scale]
          : [],
      );
      ctx.strokeStyle =
        kinematics && Number.isFinite(segmentSpeed ?? Number.NaN)
          ? speedStroke(segmentSpeed as number)
          : track.color;
      const pa = px(a.point);
      const pb = px(b.point);
      // Ball flights get a white halo under the colored line (and a
      // wider one while flashing) so they stay readable over any
      // court/player colors and cannot be confused with a person.
      if (isBallTrack(track)) {
        ctx.strokeStyle = track.id === highlightTrackId
          ? 'rgba(255,255,255,0.95)'
          : 'rgba(255,255,255,0.75)';
        ctx.lineWidth = ((track.id === highlightTrackId ? 8 : 5.5)) * scale;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
        ctx.strokeStyle = track.color;
      }
      ctx.lineWidth = (selected || track.id === highlightTrackId ? 3.4 : 2.2) * scale;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
      ctx.setLineDash([]);
      // Direction arrowheads along the trajectory (time order).
      if (scene.dataOverlay?.arrows && !future && i % 6 === 3) {
        const angle = Math.atan2(pb.y - pa.y, pb.x - pa.x);
        const head = 9 * scale;
        ctx.fillStyle = track.color;
        ctx.beginPath();
        ctx.moveTo(pb.x, pb.y);
        ctx.lineTo(pb.x - head * Math.cos(angle - Math.PI / 7), pb.y - head * Math.sin(angle - Math.PI / 7));
        ctx.lineTo(pb.x - head * Math.cos(angle + Math.PI / 7), pb.y - head * Math.sin(angle + Math.PI / 7));
        ctx.closePath();
        ctx.fill();
      }
      // Ball flight segment boundary (touch): diamond marker where
      // measured samples give way to interpolated gap samples.
      if (isBallTrack(track) && a.source !== 'interpolated' && b.source === 'interpolated') {
        ctx.save();
        ctx.translate(pb.x, pb.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = track.color;
        ctx.lineWidth = 1.6 * scale;
        const r = 5 * scale;
        ctx.fillRect(-r, -r, r * 2, r * 2);
        ctx.strokeRect(-r, -r, r * 2, r * 2);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    for (const sample of samples) {
      if (trailSeconds > 0 && sample.time < time - trailSeconds) continue;
      const p = px(sample.point);
      // Low-confidence and interpolated samples are hollow rings:
      // measured points are solid, guesses must look like guesses.
      const uncertain =
        sample.source === 'interpolated' || sample.confidence < 0.65;
      ctx.globalAlpha = sample.time > time ? 0.35 : 0.95;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (sample.source === 'manual' ? 3.2 : 2.6) * scale, 0, Math.PI * 2);
      if (uncertain) {
        ctx.strokeStyle = track.color;
        ctx.lineWidth = 1.4 * scale;
        ctx.stroke();
      } else {
        ctx.fillStyle = track.color;
        ctx.fill();
        if (sample.source === 'manual') {
          // Seed marker: the clicked point stays unmistakable.
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.8 * scale;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 6.5 * scale, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
    if (isBallTrack(track) && samples.length > 0) {
      const first = px((samples[0] as (typeof samples)[number]).point);
      ctx.font = `700 ${13 * scale}px system-ui, sans-serif`;
      const label = track.name;
      const width = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(first.x + 8 * scale, first.y - 22 * scale, width + 10 * scale, 18 * scale);
      ctx.fillStyle = track.color;
      ctx.fillText(label, first.x + 13 * scale, first.y - 8 * scale);
    }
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
      // Detection box of the nearest sample in time.
      if (scene.dataOverlay?.boxes) {
        let nearest: (typeof samples)[number] | null = null;
        for (const sample of samples) {
          if (!sample.box) continue;
          if (!nearest || Math.abs(sample.time - time) < Math.abs(nearest.time - time)) nearest = sample;
        }
        if (nearest?.box && Math.abs(nearest.time - time) <= 0.25) {
          const tl = px({ x: nearest.box.x - nearest.box.width / 2, y: nearest.box.y - nearest.box.height / 2 });
          const br = px({ x: nearest.box.x + nearest.box.width / 2, y: nearest.box.y + nearest.box.height / 2 });
          ctx.strokeStyle = track.color;
          ctx.lineWidth = 1.8 * scale;
          ctx.setLineDash([6 * scale, 4 * scale]);
          ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
          ctx.setLineDash([]);
        }
      }
      // Current-point data label: name, confidence, speed (plane
      // m/s when valid, image units otherwise — never invented).
      if (scene.dataOverlay?.labels) {
        let idx = 0;
        for (let i = 0; i < samples.length; i++) {
          if (Math.abs((samples[i] as (typeof samples)[number]).time - time) <
              Math.abs((samples[idx] as (typeof samples)[number]).time - time)) idx = i;
        }
        const sample = samples[idx] as (typeof samples)[number];
        const kin = kinematics?.[idx];
        const speedText = kin && Number.isFinite(kin.speed)
          ? ` · ${kin.speed.toFixed(2)} ${scene.dataOverlay.planeSpeedUnit ?? 'm/s'}`
          : kin && Number.isFinite(kin.imageSpeed)
            ? ` · ${kin.imageSpeed.toFixed(2)} ${scene.dataOverlay.imageSpeedUnit ?? 'img/s'}`
            : '';
        const text = `${track.name} · ${Math.round(sample.confidence * 100)}%${speedText}`;
        ctx.font = `600 ${12 * scale}px system-ui, sans-serif`;
        const width = ctx.measureText(text).width;
        const lx = Math.min(p.x + 10 * scale, w - width - 14 * scale);
        const ly = Math.max(18 * scale, p.y - 12 * scale);
        ctx.fillStyle = 'rgba(6,20,44,0.82)';
        ctx.fillRect(lx - 5 * scale, ly - 14 * scale, width + 10 * scale, 19 * scale);
        ctx.fillStyle = track.color;
        ctx.fillText(text, lx, ly);
      }
    }
  }
  // HUD summary, top-left over the image.
  if (scene.dataOverlay?.hud && scene.dataOverlay.hudText) {
    ctx.font = `600 ${13 * scale}px system-ui, sans-serif`;
    const width = ctx.measureText(scene.dataOverlay.hudText).width;
    ctx.fillStyle = 'rgba(6,20,44,0.82)';
    ctx.fillRect(10 * scale, 10 * scale, width + 16 * scale, 24 * scale);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(scene.dataOverlay.hudText, 18 * scale, 26 * scale);
  }

  // Tracked joint angles: arms, arc and degree label at the vertex.
  for (const angle of trackedAngles) {
    const vertex = px(angle.vertex);
    const armA = px(angle.armA);
    const armB = px(angle.armB);
    ctx.strokeStyle = angle.color;
    ctx.globalAlpha = angle.selected ? 1 : 0.85;
    ctx.lineWidth = (angle.selected ? 3 : 2.2) * scale;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(armA.x, armA.y);
    ctx.lineTo(vertex.x, vertex.y);
    ctx.lineTo(armB.x, armB.y);
    ctx.stroke();
    // Arc between the arms (minor arc, or major when reflex), radius
    // bounded by the shorter arm so it stays on the joint.
    const radius = Math.max(
      10 * scale,
      Math.min(
        42 * scale,
        0.45 * Math.min(
          Math.hypot(armA.x - vertex.x, armA.y - vertex.y),
          Math.hypot(armB.x - vertex.x, armB.y - vertex.y),
        ),
      ),
    );
    const start = Math.atan2(armA.y - vertex.y, armA.x - vertex.x);
    const end = Math.atan2(armB.y - vertex.y, armB.x - vertex.x);
    let sweep = end - start;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    const anticlockwise = angle.reflex ? sweep > 0 : sweep < 0;
    ctx.beginPath();
    ctx.arc(vertex.x, vertex.y, radius, start, end, anticlockwise);
    ctx.stroke();
    for (const joint of [vertex, armA, armB]) {
      ctx.fillStyle = angle.color;
      ctx.beginPath();
      ctx.arc(joint.x, joint.y, 3.6 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    const label = `${angle.name} ${angle.degrees.toFixed(1)}°`;
    drawLabel(label, { x: vertex.x + 10 * scale, y: vertex.y - 10 * scale }, angle.color);
    ctx.globalAlpha = 1;
  }

  // Stick-figure segments: thick limb line, joint dots, length label.
  for (const segment of segments) {
    const from = px(segment.from);
    const to = px(segment.to);
    ctx.strokeStyle = segment.color;
    ctx.globalAlpha = segment.selected ? 1 : 0.9;
    ctx.lineWidth = (segment.selected ? 5 : 4) * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    for (const joint of [from, to]) {
      ctx.fillStyle = segment.color;
      ctx.beginPath();
      ctx.arc(joint.x, joint.y, 4.4 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(joint.x, joint.y, 1.8 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    drawLabel(
      `${segment.name} ${segment.label}`,
      { x: mid.x + 8 * scale, y: mid.y - 8 * scale },
      segment.color,
    );
    ctx.globalAlpha = 1;
  }


  // Placed custom tools: segments with length labels, angle arcs with
  // degree labels, named points (phase 9b).
  for (const tool of customTools) {
    ctx.strokeStyle = tool.color;
    ctx.fillStyle = tool.color;
    ctx.globalAlpha = tool.opacity * (tool.selected ? 1 : 0.92);
    ctx.lineWidth = tool.lineWidth * scale * (tool.selected ? 1.25 : 1);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const segment of tool.segments) {
      const from = px(segment.from);
      const to = px(segment.to);
      // drawLabel clobbers stroke style: reset for every segment.
      ctx.strokeStyle = tool.color;
      ctx.lineWidth = tool.lineWidth * scale * (tool.selected ? 1.25 : 1);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      if (segment.label) {
        const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        drawLabel(segment.label, { x: mid.x + 8 * scale, y: mid.y - 8 * scale }, tool.color);
      }
    }
    for (const angle of tool.angles) {
      ctx.strokeStyle = tool.color;
      ctx.lineWidth = tool.lineWidth * scale * (tool.selected ? 1.25 : 1);
      const vertex = px(angle.vertex);
      const armA = px(angle.armA);
      const armB = px(angle.armB);
      const radius = Math.max(
        10 * scale,
        Math.min(
          40 * scale,
          0.45 * Math.min(
            Math.hypot(armA.x - vertex.x, armA.y - vertex.y),
            Math.hypot(armB.x - vertex.x, armB.y - vertex.y),
          ),
        ),
      );
      const start = Math.atan2(armA.y - vertex.y, armA.x - vertex.x);
      const end = Math.atan2(armB.y - vertex.y, armB.x - vertex.x);
      let sweep = end - start;
      while (sweep > Math.PI) sweep -= Math.PI * 2;
      while (sweep < -Math.PI) sweep += Math.PI * 2;
      ctx.beginPath();
      ctx.arc(vertex.x, vertex.y, radius, start, end, sweep < 0);
      ctx.stroke();
      if (angle.label) {
        drawLabel(
          angle.label,
          { x: vertex.x + 10 * scale, y: vertex.y - 10 * scale },
          tool.color,
        );
      }
    }
    for (const entry of tool.points) {
      const p = px(entry.point);
      ctx.fillStyle = tool.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (tool.selected ? 5 : 4) * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.7 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = tool.color;
      if (entry.name) {
        drawLabel(entry.name, { x: p.x + 8 * scale, y: p.y + 12 * scale }, tool.color);
      }
    }
    ctx.globalAlpha = 1;
  }
  if (customDraft && customDraft.points.length > 0) {
    ctx.strokeStyle = customDraft.color;
    ctx.fillStyle = customDraft.color;
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 2.2 * scale;
    ctx.setLineDash([6 * scale, 4 * scale]);
    ctx.beginPath();
    customDraft.points.forEach((point, index) => {
      const p = px(point);
      if (index === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    for (const point of customDraft.points) {
      const p = px(point);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.4 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    const last = px(customDraft.points[customDraft.points.length - 1] as Point);
    if (customDraft.nextName) {
      drawLabel(
        customDraft.nextName,
        { x: last.x + 10 * scale, y: last.y - 10 * scale },
        customDraft.color,
      );
    }
    ctx.globalAlpha = 1;
  }

  // Estimated center of mass: ring + crosshair (an estimate, labeled).
  if (centerOfMass) {
    const p = px(centerOfMass.point);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2 * scale;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 9 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x - 13 * scale, p.y);
    ctx.lineTo(p.x + 13 * scale, p.y);
    ctx.moveTo(p.x, p.y - 13 * scale);
    ctx.lineTo(p.x, p.y + 13 * scale);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.2 * scale, 0, Math.PI * 2);
    ctx.fill();
    drawLabel(centerOfMass.label, { x: p.x + 14 * scale, y: p.y - 10 * scale }, '#ffffff');
  }

  // Line-calibration reference distance being edited.
  if (lineCalibration) {
    const a = px(lineCalibration.a);
    const b = px(lineCalibration.b);
    ctx.strokeStyle = '#f5a623';
    ctx.lineWidth = 2.4 * scale;
    ctx.setLineDash([8 * scale, 5 * scale]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    [a, b].forEach((p, index) => {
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
      ctx.fillText(index === 0 ? 'A' : 'B', p.x, p.y);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
    });
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    drawLabel(lineCalibration.label, { x: mid.x + 8 * scale, y: mid.y - 10 * scale }, '#f5a623');
  }

  // Calibration handles. Points may lie outside the frame (court not
  // fully in shot): in the normal view they clamp to the edge with a
  // direction arrow; in the calibration margin view they draw at
  // their true position with a dashed ring.
  calibration.forEach((point, index) => {
    const offFrame =
      point.image.x < 0 || point.image.x > 1 ||
      point.image.y < 0 || point.image.y > 1;
    let p = px(point.image);
    if (offFrame && margin === 0) {
      const edge = {
        x: Math.min(0.985, Math.max(0.015, point.image.x)),
        y: Math.min(0.97, Math.max(0.03, point.image.y)),
      };
      const at = px(edge);
      const dirX = point.image.x < 0 ? -1 : point.image.x > 1 ? 1 : 0;
      const dirY = point.image.y < 0 ? -1 : point.image.y > 1 ? 1 : 0;
      const length = Math.hypot(dirX, dirY) || 1;
      const ux = dirX / length;
      const uy = dirY / length;
      ctx.fillStyle = '#f5a623';
      ctx.strokeStyle = '#101418';
      ctx.lineWidth = 1.5 * scale;
      ctx.beginPath();
      ctx.moveTo(at.x + ux * 16 * scale, at.y + uy * 16 * scale);
      ctx.lineTo(at.x - uy * 7 * scale, at.y + ux * 7 * scale);
      ctx.lineTo(at.x + uy * 7 * scale, at.y - ux * 7 * scale);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      p = at;
    }
    if (index === selectedCalibrationIndex) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2 * scale;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12 * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (offFrame && margin > 0) {
      ctx.strokeStyle = 'rgba(245,166,35,0.9)';
      ctx.lineWidth = 1.5 * scale;
      ctx.setLineDash([4 * scale, 3 * scale]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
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
