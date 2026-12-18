// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Canvas 2D overlays: annotation/calibration drawing above the video,
 * the top-down mini plane view. Scene drawing
 * itself lives in overlayDraw.ts, shared with image export (phase
 * 7a) so exported frames match the stage. CPU-only rendering,
 * devicePixelRatio aware.
 */

import { useEffect, useRef } from 'react';
import type { Point } from '../core/homography';
import { courtMarkings } from '../core/courts';
import {
  orientedPlaneSpec,
  planeGridLines,
  planeLines,
  type PlaneOrientation,
  type PlanePreset,
  type PlaneSpec,
} from '../core/plane';
import {
  drawOverlayScene,
  type OverlayAnnotation,
  type OverlayScene,
} from './overlayDraw';

export type { OverlayAnnotation };
export type OverlayProps = OverlayScene;
// Pointer input is handled by the pane (App), which maps screen
// positions back through the observation view transform; this canvas
// is display-only (pointer-events: none) so it can be transformed
// together with the video under zoom/pan/mirror/rotate.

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

export function AnnotationOverlay(props: OverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useCanvasSize(canvasRef);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawOverlayScene(
        ctx,
        canvas.width,
        canvas.height,
        window.devicePixelRatio || 1,
        props,
      );
    };
    draw();
    // Redraw after resize settles (canvas backing store changes).
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [props]);

  const margin = Math.max(0, props.viewportMargin ?? 0);
  return (
    <canvas
      ref={canvasRef}
      className="annotation-overlay"
      aria-hidden="true"
      style={
        margin > 0
          ? {
              inset: 'auto',
              left: `${-margin * 100}%`,
              top: `${-margin * 100}%`,
              width: `${(1 + 2 * margin) * 100}%`,
              height: `${(1 + 2 * margin) * 100}%`,
            }
          : undefined
      }
    />
  );
}

export interface MiniPlaneProps {
  /** Plane size in the oriented frame (top-down follows rotation). */
  plane: PlaneSpec;
  planeOrientation?: PlaneOrientation;
  preset: PlanePreset;
  /** Regulation court/field internal markings (courts.ts). */
  showMarkings?: boolean;
  markingOpacity?: number;
  /** Visible annotation points already projected to plane meters. */
  markers: { point: Point; color: string }[];
  cursorPlane: Point | null;
  /** Track paths already projected to plane meters. */
  /** Null points break the path (off-plane/airborne samples). */
  paths?: { points: (Point | null)[]; invalidPoints?: Point[]; color: string; selected: boolean }[];
  /**
   * Calibration points at their known plane positions (phase 8b),
   * numbered like the stage handles; color encodes residual size.
   */
  calibrationPoints?: { plane: Point; color: string }[];
}

/** Top-down rectangle view with preset markings and projected markers. */
export function MiniPlane({ plane, planeOrientation = 0, preset, showMarkings = true, markingOpacity = 0.9, markers, cursorPlane, paths = [], calibrationPoints = [] }: MiniPlaneProps) {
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
      if (showMarkings) {
        const alpha = Math.max(0, Math.min(1, markingOpacity));
        for (const marking of courtMarkings(preset.id, orientedPlaneSpec(plane, planeOrientation), planeOrientation)) {
          if (marking.spot) {
            const at = px(marking.points[0] as Point);
            ctx.fillStyle = `rgba(255,255,255,${alpha})`;
            ctx.beginPath();
            ctx.arc(at.x, at.y, 2 * dpr, 0, Math.PI * 2);
            ctx.fill();
            continue;
          }
          ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
          ctx.lineWidth = 1.3 * dpr;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          marking.points.forEach((point, index) => {
            const p = px(point);
            if (index === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          if (marking.closed) ctx.closePath();
          ctx.stroke();
        }
      }
      for (const seg of planeLines(plane)) {
        const a = px(seg.from);
        const b = px(seg.to);
        ctx.strokeStyle = '#f5a623';
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (const path of paths) {
        if (path.points.length < 2) continue;
        ctx.strokeStyle = path.color;
        ctx.globalAlpha = path.selected ? 0.95 : 0.6;
        ctx.lineWidth = (path.selected ? 2.4 : 1.6) * dpr;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        let penDown = false;
        for (const point of path.points) {
          if (!point) {
            penDown = false;
            continue;
          }
          const p = px(point);
          if (!penDown) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
          penDown = true;
        }
        ctx.stroke();
        // Off-plane samples: hollow marker clamped to the plane edge,
        // honest about not being on the ground plane.
        for (const point of path.invalidPoints ?? []) {
          const clamped = px({
            x: Math.min(plane.width, Math.max(0, point.x)),
            y: Math.min(plane.height, Math.max(0, point.y)),
          });
          ctx.strokeStyle = path.color;
          ctx.lineWidth = 1.6 * dpr;
          ctx.beginPath();
          ctx.arc(clamped.x, clamped.y, 4 * dpr, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      calibrationPoints.forEach((calibrationPoint, index) => {
        const p = px(calibrationPoint.plane);
        ctx.fillStyle = calibrationPoint.color;
        ctx.strokeStyle = '#101418';
        ctx.lineWidth = 1.6 * dpr;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8 * dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#101418';
        ctx.font = `700 ${10 * dpr}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(index + 1), p.x, p.y);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      });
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
  }, [plane, preset, showMarkings, markingOpacity, markers, cursorPlane, paths, calibrationPoints]);

  return <canvas ref={canvasRef} className="mini-plane" />;
}
