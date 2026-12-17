// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Canvas 2D overlays: annotation/calibration drawing above the video and
 * the top-down mini plane view. CPU-only rendering, devicePixelRatio
 * aware. All coordinates crossing this boundary are normalized image
 * points (0..1) or plane meters; pixels stay inside the draw code.
 */

import { useEffect, useRef } from 'react';
import type { Annotation } from '../core/annotations';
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

export interface OverlayProps {
  annotations: Annotation[];
  draft: { type: Annotation['type']; points: Point[]; color: string } | null;
  selectedId: string | null;
  calibration: CalibrationPoint[];
  calibrating: boolean;
  showGrid: boolean;
  plane: PlaneSpec;
  preset: PlanePreset;
  /** Plane -> image homography for grid projection (null if uncalibrated). */
  planeToImage: Homography | null;
  cursor: Point | null;
  onPointerDown: (point: Point) => void;
  onPointerMove: (point: Point, buttons: number) => void;
  onPointerUp: (point: Point) => void;
  onPointerLeave: () => void;
}

function useCanvasSize(ref: React.RefObject<HTMLCanvasElement | null>) {
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [ref]);
}

function normalizedFromEvent(
  canvas: HTMLCanvasElement,
  event: React.PointerEvent,
): Point {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  };
}

export function AnnotationOverlay(props: OverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useCanvasSize(canvasRef);

  const {
    annotations, draft, selectedId, calibration, calibrating,
    showGrid, plane, preset, planeToImage, cursor,
  } = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { width: w, height: h } = canvas;
      const dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, w, h);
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
          drawSegment(seg.from, seg.to, 'rgba(255,255,255,0.22)', dpr);
        }
        for (const seg of planeLines(plane, preset)) {
          drawSegment(
            seg.from, seg.to,
            seg.kind === 'boundary' ? 'rgba(245,166,35,0.95)' : 'rgba(255,255,255,0.75)',
            (seg.kind === 'boundary' ? 2.5 : 1.8) * dpr,
          );
        }
      }

      const drawAnnotation = (
        points: Point[], type: Annotation['type'], color: string,
        text: string | undefined, selected: boolean,
      ) => {
        if (points.length === 0) return;
        const pts = points.map(px);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = (selected ? 3.5 : 2.5) * dpr;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (type === 'marker' || type === 'text') {
          const p = pts[0] as Point;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 6 * dpr, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(p.x, p.y, 1.8 * dpr, 0, Math.PI * 2);
          ctx.fill();
          if (text) {
            ctx.font = `600 ${14 * dpr}px system-ui, sans-serif`;
            ctx.strokeStyle = 'rgba(0,0,0,0.75)';
            ctx.lineWidth = 3 * dpr;
            ctx.strokeText(text, p.x + 10 * dpr, p.y - 8 * dpr);
            ctx.fillText(text, p.x + 10 * dpr, p.y - 8 * dpr);
          }
          return;
        }
        ctx.beginPath();
        if (type === 'angle' && pts.length >= 2) {
          // Arms from the vertex (middle point) to both ends.
          const vertex = (pts[1] ?? pts[0]) as Point;
          ctx.moveTo((pts[0] as Point).x, (pts[0] as Point).y);
          ctx.lineTo(vertex.x, vertex.y);
          if (pts[2]) ctx.lineTo(pts[2].x, pts[2].y);
        } else {
          ctx.moveTo((pts[0] as Point).x, (pts[0] as Point).y);
          for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, (selected ? 5 : 4) * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      for (const annotation of annotations) {
        drawAnnotation(
          annotation.points, annotation.type, annotation.color,
          annotation.text, annotation.id === selectedId,
        );
      }
      if (draft) {
        drawAnnotation(draft.points, draft.type, draft.color, undefined, true);
        if (cursor && draft.points.length > 0 && draft.type !== 'freehand') {
          const last = px(draft.points[draft.points.length - 1] as Point);
          const cur = px(cursor);
          ctx.strokeStyle = draft.color;
          ctx.globalAlpha = 0.55;
          ctx.setLineDash([6 * dpr, 5 * dpr]);
          ctx.beginPath();
          ctx.moveTo(last.x, last.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }
      }

      // Calibration handles.
      calibration.forEach((point, index) => {
        const p = px(point.image);
        ctx.fillStyle = '#f5a623';
        ctx.strokeStyle = '#101418';
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8 * dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#101418';
        ctx.font = `700 ${11 * dpr}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(index + 1), p.x, p.y);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      });
      if (calibrating && cursor) {
        const p = px(cursor);
        ctx.strokeStyle = 'rgba(245,166,35,0.8)';
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(p.x - 12 * dpr, p.y);
        ctx.lineTo(p.x + 12 * dpr, p.y);
        ctx.moveTo(p.x, p.y - 12 * dpr);
        ctx.lineTo(p.x, p.y + 12 * dpr);
        ctx.stroke();
      }
    };
    draw();
    // Redraw after resize settles (canvas backing store changes).
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [annotations, draft, selectedId, calibration, calibrating, showGrid, plane, preset, planeToImage, cursor]);

  return (
    <canvas
      ref={canvasRef}
      className="annotation-overlay"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        props.onPointerDown(normalizedFromEvent(e.currentTarget, e));
      }}
      onPointerMove={(e) =>
        props.onPointerMove(normalizedFromEvent(e.currentTarget, e), e.buttons)
      }
      onPointerUp={(e) => props.onPointerUp(normalizedFromEvent(e.currentTarget, e))}
      onPointerLeave={props.onPointerLeave}
    />
  );
}

export interface MiniPlaneProps {
  plane: PlaneSpec;
  preset: PlanePreset;
  /** Visible annotation points already projected to plane meters. */
  markers: { point: Point; color: string }[];
  cursorPlane: Point | null;
}

/** Top-down rectangle view with preset markings and projected markers. */
export function MiniPlane({ plane, preset, markers, cursorPlane }: MiniPlaneProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useCanvasSize(canvasRef);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { width: w, height: h } = canvas;
      const dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, w, h);
      const pad = 8 * dpr;
      const scale = Math.min((w - pad * 2) / plane.width, (h - pad * 2) / plane.height);
      const ox = (w - plane.width * scale) / 2;
      const oy = (h - plane.height * scale) / 2;
      const px = (p: Point): Point => ({ x: ox + p.x * scale, y: oy + p.y * scale });

      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      const corner = px({ x: plane.width, y: plane.height });
      ctx.fillRect(ox, oy, corner.x - ox, corner.y - oy);

      for (const seg of planeGridLines(plane)) {
        const a = px(seg.from);
        const b = px(seg.to);
        ctx.strokeStyle = 'rgba(255,255,255,0.13)';
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (const seg of planeLines(plane, preset)) {
        const a = px(seg.from);
        const b = px(seg.to);
        ctx.strokeStyle = seg.kind === 'boundary' ? '#f5a623' : 'rgba(255,255,255,0.8)';
        ctx.lineWidth = (seg.kind === 'boundary' ? 2 : 1.4) * dpr;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (const marker of markers) {
        const p = px(marker.point);
        ctx.fillStyle = marker.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4 * dpr, 0, Math.PI * 2);
        ctx.fill();
      }
      if (cursorPlane) {
        const p = px(cursorPlane);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6 * dpr;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 6 * dpr, 0, Math.PI * 2);
        ctx.stroke();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [plane, preset, markers, cursorPlane]);

  return <canvas ref={canvasRef} className="mini-plane" />;
}
