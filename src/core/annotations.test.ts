// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  hitTestAnnotation,
  isVisibleAt,
  measureAnnotation,
  nearestPointIndex,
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
