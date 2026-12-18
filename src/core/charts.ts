// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure multi-series chart data (phase 8a): builds the plottable
 * series for tracks (speed, acceleration, plane/image x and y) and
 * tracked angles (angle, angular velocity), plus wide-format CSV of
 * the currently selected series. Rendering lives in ui/charts.tsx;
 * labels are localized by the caller through the metric kind.
 */

import type { Homography } from './homography';
import { angleSeries, type TrackedAngle } from './angles';
import { segmentSeries, type TrackedSegment } from './segments';
import {
  trackKinematics,
  type LineScaleOptions,
  type Track,
} from './tracks';
import type { PlaneSpec } from './plane';

export type ChartMetric =
  | 'speed'
  | 'acceleration'
  | 'positionX'
  | 'positionY'
  | 'angle'
  | 'angularVelocity'
  | 'segmentLength'
  | 'segmentAngle';

export interface ChartPoint {
  time: number;
  value: number;
}

export interface ChartSeries {
  /** Stable picker key: `track|angle|segment:<id>:<metric>`. */
  key: string;
  /** Source name (track or angle name), localized metric added by UI. */
  sourceName: string;
  metric: ChartMetric;
  color: string;
  /** Unit string: m/s, deg, img, ... (caller may localize img). */
  unit: string;
  points: ChartPoint[];
  /** Samples excluded as airborne/off-plane (plane series only). */
  invalidCount?: number;
}

export interface ChartDataOptions {
  smoothingWindow?: number;
  imageWidth?: number;
  imageHeight?: number;
  /** Segments to plot length/angle for (phase 8b). */
  segments?: readonly TrackedSegment[];
  /** Line-calibration scale, used only without a homography. */
  lineScale?: LineScaleOptions | null;
  /** Calibrated plane size for airborne-point validity. */
  planeSize?: PlaneSpec | null;
}

/** All plottable series for the given tracks and tracked angles. */
export function buildChartSeries(
  tracks: readonly Track[],
  angles: readonly TrackedAngle[],
  homography: Homography | null,
  options: ChartDataOptions = {},
): ChartSeries[] {
  const smoothingWindow = options.smoothingWindow ?? 5;
  const series: ChartSeries[] = [];
  const metric = homography !== null || Boolean(options.lineScale);
  const lengthUnit = metric ? 'm' : 'img';
  const speedUnit = metric ? 'm/s' : 'img/s';
  const accelUnit = metric ? 'm/s²' : 'img/s²';
  for (const track of tracks) {
    if (track.samples.length < 2) continue;
    const kinematics = trackKinematics(track, homography, { smoothingWindow, lineScale: options.lineScale, planeSize: options.planeSize });
    const pick = (
      metric: ChartMetric,
      unit: string,
      value: (point: (typeof kinematics)[number]) => number,
    ) => {
      series.push({
        key: `track:${track.id}:${metric}`,
        sourceName: track.name,
        metric,
        color: track.color,
        unit,
        // Invalid (airborne) samples are excluded, breaking the
        // series instead of plotting extrapolated absurd values.
        points: kinematics
          .filter((point) => point.planeValidity !== 'invalid' && Number.isFinite(value(point)))
          .map((point) => ({ time: point.time, value: value(point) })),
        invalidCount: kinematics.filter((point) => point.planeValidity === 'invalid').length,
      });
    };
    pick('speed', speedUnit, (p) => p.speed);
    pick('acceleration', accelUnit, (p) => p.acceleration);
    pick('positionX', lengthUnit, (p) => (p.plane ?? p.image).x);
    pick('positionY', lengthUnit, (p) => (p.plane ?? p.image).y);
  }
  for (const angle of angles) {
    const samples = angleSeries(angle, tracks, homography, {
      smoothingWindow,
      imageWidth: options.imageWidth,
      imageHeight: options.imageHeight,
      planeSize: options.planeSize,
    });
    if (samples.length < 2) continue;
    series.push({
      key: `angle:${angle.id}:angle`,
      sourceName: angle.name,
      metric: 'angle',
      color: angle.color,
      unit: 'deg',
      points: samples.map((s) => ({ time: s.time, value: s.degrees })),
    });
    series.push({
      key: `angle:${angle.id}:angularVelocity`,
      sourceName: angle.name,
      metric: 'angularVelocity',
      color: angle.color,
      unit: 'deg/s',
      points: samples.map((s) => ({ time: s.time, value: s.angularVelocity })),
    });
  }
  for (const segment of options.segments ?? []) {
    const samples = segmentSeries(segment, tracks, homography, {
      smoothingWindow,
      imageWidth: options.imageWidth,
      imageHeight: options.imageHeight,
      lineMetersPerPixel: options.lineScale?.metersPerPixel ?? null,
      planeSize: options.planeSize,
    });
    if (samples.length < 2) continue;
    const unit = (samples[0] as (typeof samples)[number]).unit;
    series.push({
      key: `segment:${segment.id}:segmentLength`,
      sourceName: segment.name,
      metric: 'segmentLength',
      color: segment.color,
      unit,
      points: samples.map((sample) => ({ time: sample.time, value: sample.length })),
    });
    series.push({
      key: `segment:${segment.id}:segmentAngle`,
      sourceName: segment.name,
      metric: 'segmentAngle',
      color: segment.color,
      unit: 'deg',
      points: samples.map((sample) => ({ time: sample.time, value: sample.angleDeg })),
    });
  }
  return series;
}

/** Interpolated value of a series at a time (null outside its range). */
export function seriesValueAt(
  points: readonly ChartPoint[],
  time: number,
): number | null {
  if (points.length === 0) return null;
  const first = points[0] as ChartPoint;
  const last = points[points.length - 1] as ChartPoint;
  if (time < first.time || time > last.time) return null;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i] as ChartPoint;
    const b = points[i + 1] as ChartPoint;
    if (time >= a.time && time <= b.time) {
      if (b.time === a.time) return a.value;
      const f = (time - a.time) / (b.time - a.time);
      return a.value + (b.value - a.value) * f;
    }
  }
  return last.value;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Wide-format CSV of the selected chart series: one row per union
 * sample time, one column per series (interpolated, empty outside a
 * series range). Column headers are `name [metric unit]` built by
 * the caller-supplied label function.
 */
export function chartSeriesToCsv(
  selected: readonly ChartSeries[],
  label: (series: ChartSeries) => string,
): string {
  if (selected.length === 0) return 'time_s\n';
  const times = new Set<number>();
  for (const series of selected) {
    for (const point of series.points) times.add(point.time);
  }
  const header = ['time_s', ...selected.map((s) => csvCell(label(s)))];
  const lines = [header.join(',')];
  for (const time of [...times].sort((a, b) => a - b)) {
    const row = [time.toFixed(3)];
    for (const series of selected) {
      const value = seriesValueAt(series.points, time);
      row.push(value === null ? '' : value.toFixed(4));
    }
    lines.push(row.join(','));
  }
  return lines.join('\n') + '\n';
}
