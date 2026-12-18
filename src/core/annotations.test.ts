// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  annotationStyle,
  formatStopwatch,
  hitTestAnnotation,
  isVisibleAt,
  measureAnnotation,
  nearestPointIndex,
  pointInPolygon,
  stopwatchElapsed,
  translateAnnotation,
  visibleAnnotations,
  type Annotation,
} from './annotations';
import { computeHomography, type Homography } from './homography';

function ann(partial: Partial<Annotation>): Annotation {
  return {
    id: 'a1',
    type: 'marker',
    points: [{ x: 0.5, y: 0.5 }],
    time: 2,
    endTime: 5,
    color: '#fff',
    ...partial,
  };
}

/** Identity-like calibration: image 0..1 maps to an 18x9 m plane. */
function planeHomography(): Homography {
  const h = computeHomography([
    { from: { x: 0, y: 0 }, to: { x: 0, y: 0 } },
    { from: { x: 1, y: 0 }, to: { x: 18, y: 0 } },
    { from: { x: 1, y: 1 }, to: { x: 18, y: 9 } },
    { from: { x: 0, y: 1 }, to: { x: 0, y: 9 } },
  ]);
  if (!h) throw new Error('homography failed');
  return h;
}

describe('annotation visibility', () => {
  it('respects keyframe time and end time', () => {
    const a = ann({});
    expect(isVisibleAt(a, 1.9)).toBe(false);
    expect(isVisibleAt(a, 2)).toBe(true);
    expect(isVisibleAt(a, 5)).toBe(true);
    expect(isVisibleAt(a, 5.1)).toBe(false);
    expect(isVisibleAt(ann({ endTime: null }), 999)).toBe(true);
    expect(visibleAnnotations([a, ann({ id: 'b', time: 10 })], 3)).toHaveLength(1);
  });

  it('translates all points', () => {
    const moved = translateAnnotation(ann({ points: [{ x: 0.1, y: 0.2 }] }), 0.05, -0.05);
    expect(moved.points[0]?.x).toBeCloseTo(0.15);
    expect(moved.points[0]?.y).toBeCloseTo(0.15);
  });
});

describe('hit testing', () => {
  it('finds markers and lines within tolerance', () => {
    const marker = ann({});
    const line = ann({
      id: 'l1',
      type: 'line',
      points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }],
    });
    expect(hitTestAnnotation([marker, line], { x: 0.51, y: 0.5 }, 0.03, 16 / 9)?.id).toBe('a1');
    expect(hitTestAnnotation([marker, line], { x: 0.5, y: 0.12 }, 0.03, 16 / 9)?.id).toBe('l1');
    expect(hitTestAnnotation([marker, line], { x: 0.5, y: 0.9 }, 0.03, 16 / 9)).toBeNull();
    expect(nearestPointIndex(line, { x: 0.88, y: 0.1 }, 0.05, 16 / 9)).toBe(1);
    expect(nearestPointIndex(line, { x: 0.5, y: 0.5 }, 0.05, 16 / 9)).toBe(-1);
  });
});

describe('measurements', () => {
  it('measures line length in meters when calibrated', () => {
    const line = ann({
      type: 'line',
      points: [{ x: 0, y: 0.5 }, { x: 0.5, y: 0.5 }],
    });
    const m = measureAnnotation(line, planeHomography(), 1920, 1080);
    expect(m).toMatchObject({ unit: 'm', calibrated: true });
    expect(m?.value).toBeCloseTo(9, 6);
  });

  it('falls back to pixels without calibration', () => {
    const line = ann({
      type: 'line',
      points: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }],
    });
    const m = measureAnnotation(line, null, 1920, 1080);
    expect(m).toMatchObject({ unit: 'px', calibrated: false });
    expect(m?.value).toBeCloseTo(960, 6);
  });

  it('measures angles and freehand length', () => {
    const angle = ann({
      type: 'angle',
      points: [{ x: 1, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0 }],
    });
    const m = measureAnnotation(angle, planeHomography(), 1920, 1080);
    expect(m?.unit).toBe('deg');
    expect(m?.value).toBeCloseTo(90, 4);
    const path = ann({
      type: 'freehand',
      points: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 1 }],
    });
    expect(measureAnnotation(path, planeHomography(), 1920, 1080)?.value).toBeCloseTo(18, 6);
    expect(measureAnnotation(ann({}), planeHomography(), 1920, 1080)).toBeNull();
  });
});

describe('phase 6b tools', () => {
  it('measures arrow length and polygon perimeter in meters', () => {
    const arrow = ann({ type: 'arrow', points: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }] });
    expect(measureAnnotation(arrow, planeHomography(), 1920, 1080)?.value).toBeCloseTo(9, 6);
    const square = ann({
      type: 'polygon',
      points: [
        { x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, { x: 0, y: 0.5 },
      ],
    });
    // 9 m wide, 4.5 m deep on the 18x9 plane: perimeter 27 m.
    expect(measureAnnotation(square, planeHomography(), 1920, 1080)?.value).toBeCloseTo(27, 6);
  });

  it('measures rectangle and ellipse dimensions, calibrated and in pixels', () => {
    const rect = ann({
      type: 'rectangle',
      points: [{ x: 0.25, y: 0.25 }, { x: 0.75, y: 0.75 }],
    });
    const calibrated = measureAnnotation(rect, planeHomography(), 1920, 1080);
    expect(calibrated).toMatchObject({ unit: 'm', calibrated: true });
    expect(calibrated?.value).toBeCloseTo(9, 6);
    expect(calibrated?.secondaryValue).toBeCloseTo(4.5, 6);
    const pixels = measureAnnotation(
      { ...rect, type: 'ellipse' }, null, 1920, 1080,
    );
    expect(pixels).toMatchObject({ unit: 'px', calibrated: false });
    expect(pixels?.value).toBeCloseTo(960, 6);
    expect(pixels?.secondaryValue).toBeCloseTo(540, 6);
  });

  it('hit-tests shapes by interior, cross and polygon', () => {
    const rect = ann({
      id: 'r1', type: 'rectangle',
      points: [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.6 }],
    });
    const ellipse = ann({
      id: 'e1', type: 'ellipse',
      points: [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.6 }],
    });
    const cross = ann({ id: 'c1', type: 'cross', points: [{ x: 0.8, y: 0.8 }] });
    const polygon = ann({
      id: 'p1', type: 'polygon',
      points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.5, y: 0.9 }],
    });
    expect(hitTestAnnotation([rect], { x: 0.4, y: 0.4 }, 0.01, 16 / 9)?.id).toBe('r1');
    expect(hitTestAnnotation([ellipse], { x: 0.4, y: 0.4 }, 0.01, 16 / 9)?.id).toBe('e1');
    expect(hitTestAnnotation([ellipse], { x: 0.22, y: 0.22 }, 0.005, 16 / 9)).toBeNull();
    expect(hitTestAnnotation([cross], { x: 0.81, y: 0.8 }, 0.03, 16 / 9)?.id).toBe('c1');
    expect(hitTestAnnotation([polygon], { x: 0.5, y: 0.3 }, 0.01, 16 / 9)?.id).toBe('p1');
    expect(pointInPolygon({ x: 0.5, y: 0.3 }, polygon.points)).toBe(true);
    expect(pointInPolygon({ x: 0.05, y: 0.9 }, polygon.points)).toBe(false);
  });

  it('computes stopwatch elapsed, frozen after stop', () => {
    const watch = ann({ type: 'stopwatch', time: 2, stopwatchStart: 2, stopwatchEnd: 5.5 });
    expect(stopwatchElapsed(watch, 1)).toBe(0);
    expect(stopwatchElapsed(watch, 4)).toBeCloseTo(2);
    expect(stopwatchElapsed(watch, 9)).toBeCloseTo(3.5);
    const running = ann({ type: 'stopwatch', time: 2 });
    expect(stopwatchElapsed(running, 6.25)).toBeCloseTo(4.25);
    expect(formatStopwatch(65.432)).toBe('01:05.432');
    expect(formatStopwatch(0)).toBe('00:00.000');
  });

  it('applies style defaults and clamps values', () => {
    expect(annotationStyle(ann({}))).toEqual({ color: '#fff', lineWidth: 2.5, opacity: 1 });
    expect(annotationStyle(ann({ lineWidth: 99, opacity: 2 }))).toMatchObject({
      lineWidth: 10, opacity: 1,
    });
    expect(annotationStyle(ann({ lineWidth: 0, opacity: 0 }))).toMatchObject({
      lineWidth: 1, opacity: 0.05,
    });
  });
});
