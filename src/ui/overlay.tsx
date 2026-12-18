// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Canvas 2D overlays: annotation/calibration drawing above the video,
 * the top-down mini plane view and the speed chart. Scene drawing
 * itself lives in overlayDraw.ts, shared with image export (phase
 * 7a) so exported frames match the stage. CPU-only rendering,
 * devicePixelRatio aware.
 */

import { useEffect, useRef } from 'react';
import type { Point } from '../core/homography';
import {
  planeGridLines,
  planeLines,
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

  return <canvas ref={canvasRef} className="annotation-overlay" aria-hidden="true" />;
}

export interface MiniPlaneProps {
  plane: PlaneSpec;
  preset: PlanePreset;
  /** Visible annotation points already projected to plane meters. */
  markers: { point: Point; color: string }[];
  cursorPlane: Point | null;
  /** Track paths already projected to plane meters. */
  paths?: { points: Point[]; color: string; selected: boolean }[];
}

/** Top-down rectangle view with preset markings and projected markers. */
export function MiniPlane({ plane, preset, markers, cursorPlane, paths = [] }: MiniPlaneProps) {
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
      for (const path of paths) {
        if (path.points.length < 2) continue;
        ctx.strokeStyle = path.color;
        ctx.globalAlpha = path.selected ? 0.95 : 0.6;
        ctx.lineWidth = (path.selected ? 2.4 : 1.6) * dpr;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        path.points.forEach((point, index) => {
          const p = px(point);
          if (index === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
        ctx.globalAlpha = 1;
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
  }, [plane, preset, markers, cursorPlane, paths]);

  return <canvas ref={canvasRef} className="mini-plane" />;
}

export interface SpeedChartProps {
  /** (time, speed) series for the selected track. */
  series: { time: number; speed: number }[];
  /** Current playback time, drawn as a playhead line. */
  time: number;
  color: string;
  /** Accessible label (already localized by the caller). */
  label: string;
}

/** Small Canvas chart: speed over time with a synced playhead. */
export function SpeedChart({ series, time, color, label }: SpeedChartProps) {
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
      if (series.length < 2) return;
      const padX = 6 * dpr;
      const padTop = 8 * dpr;
      const padBottom = 6 * dpr;
      const t0 = (series[0] as (typeof series)[number]).time;
      const t1 = (series[series.length - 1] as (typeof series)[number]).time;
      const maxSpeed = Math.max(1e-9, ...series.map((p) => p.speed));
      const x = (t: number) =>
        padX + ((t - t0) / Math.max(1e-9, t1 - t0)) * (w - padX * 2);
      const y = (speed: number) =>
        h - padBottom - (speed / maxSpeed) * (h - padTop - padBottom);

      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(padX, h - padBottom);
      ctx.lineTo(w - padX, h - padBottom);
      ctx.stroke();

      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * dpr;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      series.forEach((point, index) => {
        if (index === 0) ctx.moveTo(x(point.time), y(point.speed));
        else ctx.lineTo(x(point.time), y(point.speed));
      });
      ctx.stroke();

      if (time >= t0 && time <= t1) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4 * dpr;
        ctx.beginPath();
        ctx.moveTo(x(time), padTop / 2);
        ctx.lineTo(x(time), h - padBottom);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(232,237,242,0.85)';
      ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
      ctx.fillText(maxSpeed.toFixed(2), padX, padTop + 4 * dpr);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [series, time, color]);

  return <canvas ref={canvasRef} className="speed-chart" role="img" aria-label={label} />;
}
