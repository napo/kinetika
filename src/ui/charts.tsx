// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Canvas charts for phase 8a: multi-series time chart (tracks +
 * tracked angles, playhead synced both ways, hover readout) and the
 * angle-angle diagram. Hand-drawn on Canvas 2D like the phase 4
 * speed chart — no chart dependency, CPU only. Series sharing one
 * unit share a value scale; mixed units are normalized per series
 * (the legend, rendered by the caller, carries the true values).
 */

import { useEffect, useRef } from 'react';
import type { AngleAnglePoint } from '../core/angles';
import { seriesValueAt, type ChartSeries } from '../core/charts';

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

const PAD_LEFT = 44;
const PAD_RIGHT = 8;
const PAD_TOP = 10;
const PAD_BOTTOM = 28;

export interface MultiSeriesChartProps {
  series: ChartSeries[];
  /** Visible time range (seconds); A-B loop range when zoomed. */
  range: { start: number; end: number };
  /** Playhead time, drawn as a vertical line. */
  time: number;
  /** Hover time (null = not hovering), drawn as a dashed line. */
  hoverTime: number | null;
  onSeek: (time: number) => void;
  onHover: (time: number | null) => void;
  /** Accessible label (already localized by the caller). */
  label: string;
  /** True when series were normalized (mixed units): axis is %. */
  normalizedLabel: string;
}

export function MultiSeriesChart(props: MultiSeriesChartProps) {
  const { series, range, time, hoverTime, onSeek, onHover, label } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useCanvasSize(canvasRef);
  const dragRef = useRef(false);

  const units = new Set(series.map((s) => s.unit));
  const sharedUnit = units.size === 1 ? [...units][0] : null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { width: w, height: h } = canvas;
      const dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, w, h);
      const plotW = w - (PAD_LEFT + PAD_RIGHT) * dpr;
      const plotH = h - (PAD_TOP + PAD_BOTTOM) * dpr;
      if (plotW <= 0 || plotH <= 0) return;
      const span = Math.max(1e-9, range.end - range.start);
      const x = (t: number) => PAD_LEFT * dpr + ((t - range.start) / span) * plotW;

      // Value scale: shared when one unit, else per-series normalized.
      let sharedMin = Infinity;
      let sharedMax = -Infinity;
      const extents = series.map((s) => {
        let min = Infinity;
        let max = -Infinity;
        for (const point of s.points) {
          if (point.time < range.start || point.time > range.end) continue;
          min = Math.min(min, point.value);
          max = Math.max(max, point.value);
        }
        if (!Number.isFinite(min)) {
          min = 0;
          max = 1;
        }
        if (max - min < 1e-9) max = min + 1;
        sharedMin = Math.min(sharedMin, min);
        sharedMax = Math.max(sharedMax, max);
        return { min, max };
      });
      if (!Number.isFinite(sharedMin)) {
        sharedMin = 0;
        sharedMax = 1;
      }
      const yFor = (seriesIndex: number, value: number) => {
        const extent = sharedUnit
          ? { min: sharedMin, max: sharedMax }
          : (extents[seriesIndex] as { min: number; max: number });
        const f = (value - extent.min) / (extent.max - extent.min);
        return PAD_TOP * dpr + (1 - f) * plotH;
      };

      // Grid + axis labels.
      ctx.font = `${10 * dpr}px system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(232,237,242,0.75)';
      for (let i = 0; i <= 4; i++) {
        const f = i / 4;
        const y = PAD_TOP * dpr + (1 - f) * plotH;
        ctx.strokeStyle = 'rgba(255,255,255,0.10)';
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(PAD_LEFT * dpr, y);
        ctx.lineTo(w - PAD_RIGHT * dpr, y);
        ctx.stroke();
        const text = sharedUnit
          ? (sharedMin + f * (sharedMax - sharedMin)).toFixed(
              sharedMax - sharedMin < 2 ? 2 : 0,
            )
          : `${Math.round(f * 100)}%`;
        ctx.textAlign = 'right';
        ctx.fillText(text, (PAD_LEFT - 4) * dpr, y + 3 * dpr);
      }
      // Time axis: start / mid / end seconds, unit title below.
      for (const f of [0, 0.5, 1]) {
        const t = range.start + f * span;
        ctx.textAlign = f === 0 ? 'left' : f === 1 ? 'right' : 'center';
        ctx.fillText(`${t.toFixed(1)}s`, x(t), h - 15 * dpr);
      }
      ctx.textAlign = 'center';
      ctx.fillText(
        sharedUnit ?? props.normalizedLabel,
        PAD_LEFT * dpr + plotW / 2,
        h - 4 * dpr,
      );
      ctx.textAlign = 'start';

      series.forEach((s, seriesIndex) => {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2 * dpr;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        let started = false;
        for (const point of s.points) {
          if (point.time < range.start || point.time > range.end) continue;
          const px = x(point.time);
          const py = yFor(seriesIndex, point.value);
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
        // Hover dot at the hovered instant.
        if (hoverTime !== null) {
          const value = seriesValueAt(s.points, hoverTime);
          if (value !== null) {
            ctx.fillStyle = s.color;
            ctx.beginPath();
            ctx.arc(x(hoverTime), yFor(seriesIndex, value), 3.4 * dpr, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      });

      if (hoverTime !== null && hoverTime >= range.start && hoverTime <= range.end) {
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.setLineDash([4 * dpr, 4 * dpr]);
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(x(hoverTime), PAD_TOP * dpr);
        ctx.lineTo(x(hoverTime), PAD_TOP * dpr + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (time >= range.start && time <= range.end) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6 * dpr;
        ctx.beginPath();
        ctx.moveTo(x(time), PAD_TOP * dpr);
        ctx.lineTo(x(time), PAD_TOP * dpr + plotH);
        ctx.stroke();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [series, range, time, hoverTime, sharedUnit, props.normalizedLabel]);

  const timeAtPointer = (event: React.PointerEvent): number => {
    const rect = (event.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    const f =
      (event.clientX - rect.left - PAD_LEFT) /
      Math.max(1, rect.width - PAD_LEFT - PAD_RIGHT);
    const clamped = Math.min(1, Math.max(0, f));
    return range.start + clamped * (range.end - range.start);
  };

  return (
    <canvas
      ref={canvasRef}
      className="multi-chart"
      role="img"
      aria-label={label}
      onPointerDown={(event) => {
        dragRef.current = true;
        (event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId);
        onSeek(timeAtPointer(event));
      }}
      onPointerMove={(event) => {
        const t = timeAtPointer(event);
        onHover(t);
        if (dragRef.current) onSeek(t);
      }}
      onPointerUp={() => {
        dragRef.current = false;
      }}
      onPointerLeave={() => onHover(null)}
    />
  );
}

export interface AngleAngleChartProps {
  points: AngleAnglePoint[];
  /** Playhead time: nearest point is marked. */
  time: number;
  xLabel: string;
  yLabel: string;
  color: string;
  label: string;
  onSeek: (time: number) => void;
}

/** Angle vs angle diagram with playhead marker (Kinovea parity). */
export function AngleAngleChart(props: AngleAngleChartProps) {
  const { points, time, xLabel, yLabel, color, label, onSeek } = props;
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
      const plotW = w - (PAD_LEFT + PAD_RIGHT) * dpr;
      const plotH = h - (PAD_TOP + PAD_BOTTOM) * dpr;
      if (plotW <= 0 || plotH <= 0 || points.length === 0) return;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const point of points) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
      const pad = (min: number, max: number) => {
        const span = Math.max(1, max - min);
        return { min: min - span * 0.08, max: max + span * 0.08 };
      };
      const ex = pad(minX, maxX);
      const ey = pad(minY, maxY);
      const x = (value: number) =>
        PAD_LEFT * dpr + ((value - ex.min) / (ex.max - ex.min)) * plotW;
      const y = (value: number) =>
        PAD_TOP * dpr + (1 - (value - ey.min) / (ey.max - ey.min)) * plotH;

      ctx.font = `${10 * dpr}px system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(232,237,242,0.75)';
      for (let i = 0; i <= 4; i++) {
        const f = i / 4;
        const gy = PAD_TOP * dpr + (1 - f) * plotH;
        ctx.strokeStyle = 'rgba(255,255,255,0.10)';
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(PAD_LEFT * dpr, gy);
        ctx.lineTo(w - PAD_RIGHT * dpr, gy);
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.fillText(
          `${Math.round(ey.min + f * (ey.max - ey.min))}°`,
          (PAD_LEFT - 4) * dpr,
          gy + 3 * dpr,
        );
        ctx.textAlign = f === 0 ? 'left' : f === 1 ? 'right' : 'center';
        ctx.fillText(
          `${Math.round(ex.min + f * (ex.max - ex.min))}°`,
          PAD_LEFT * dpr + f * plotW,
          h - 15 * dpr,
        );
      }
      ctx.textAlign = 'center';
      ctx.fillText(
        `${xLabel} →`,
        PAD_LEFT * dpr + plotW / 2,
        h - 4 * dpr,
      );
      ctx.textAlign = 'right';
      ctx.fillText(`↑ ${yLabel}`, w - PAD_RIGHT * dpr, (PAD_TOP - 1) * dpr + 2 * dpr);
      ctx.textAlign = 'start';

      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * dpr;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(x(point.x), y(point.y));
        else ctx.lineTo(x(point.x), y(point.y));
      });
      ctx.stroke();
      // Start/end markers + playhead marker.
      const first = points[0] as AngleAnglePoint;
      const last = points[points.length - 1] as AngleAnglePoint;
      ctx.fillStyle = '#69f0ae';
      ctx.beginPath();
      ctx.arc(x(first.x), y(first.y), 3.4 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ff5252';
      ctx.beginPath();
      ctx.arc(x(last.x), y(last.y), 3.4 * dpr, 0, Math.PI * 2);
      ctx.fill();
      let nearest = first;
      for (const point of points) {
        if (Math.abs(point.time - time) < Math.abs(nearest.time - time)) {
          nearest = point;
        }
      }
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.arc(x(nearest.x), y(nearest.y), 6 * dpr, 0, Math.PI * 2);
      ctx.stroke();
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [points, time, xLabel, yLabel, color]);

  return (
    <canvas
      ref={canvasRef}
      className="multi-chart"
      role="img"
      aria-label={label}
      onPointerDown={(event) => {
        // Seek to the diagram point nearest the click.
        const rect = (event.currentTarget as HTMLCanvasElement).getBoundingClientRect();
        const fx = (event.clientX - rect.left) / Math.max(1, rect.width);
        const fy = (event.clientY - rect.top) / Math.max(1, rect.height);
        let best: AngleAnglePoint | null = null;
        let bestDistance = Infinity;
        // Normalize data extents to compare in screen fractions.
        const xs = points.map((p) => p.x);
        const ys = points.map((p) => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        for (const point of points) {
          const px = (point.x - minX) / Math.max(1e-9, maxX - minX);
          const py = 1 - (point.y - minY) / Math.max(1e-9, maxY - minY);
          const distance = Math.hypot(px - fx, py - fy);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = point;
          }
        }
        if (best) onSeek(best.time);
      }}
    />
  );
}
