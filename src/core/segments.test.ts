// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  buildHumanSideViewSegments,
  centerOfMassAtTime,
  emptyTrackedSegment,
  segmentAtTime,
  segmentSeries,
  segmentsToCsv,
  type TrackedSegment,
} from './segments';
import { computeHomography } from './homography';
import type { Track } from './tracks';

function track(id: string, name: string, points: [number, number, number][]): Track {
  return {
    id,
    name,
    color: '#ffffff',
    visible: true,
    samples: points.map(([time, x, y]) => ({
      time,
      point: { x, y },
      source: 'manual' as const,
      confidence: 1,
    })),
  };
}

// Hip fixed at (0.5, 0.4); knee swings from straight down to forward.
const HIP = track('hip', 'Anca', [[0, 0.5, 0.4], [1, 0.5, 0.4], [2, 0.5, 0.4]]);
const KNEE = track('knee', 'Ginocchio', [
  [0, 0.5, 0.6],
  [1, 0.6, 0.57],
  [2, 0.7, 0.4],
]);
const THIGH: TrackedSegment = {
  ...emptyTrackedSegment('Anca–Ginocchio', '#69f0ae', 'hip', 'knee'),
  massFraction: 0.1416,
  comFraction: 0.4095,
};
const OPTS = { smoothingWindow: 1, imageWidth: 1000, imageHeight: 1000 };

describe('segment geometry', () => {
  it('measures length in pixels and angle vs horizontal', () => {
    const down = segmentAtTime(THIGH, [HIP, KNEE], null, 0, OPTS);
    expect(down?.length).toBeCloseTo(200, 9); // 0.2 of 1000 px
    expect(down?.unit).toBe('px');
    expect(down?.calibration).toBe('none');
    expect(down?.angleDeg).toBeCloseTo(-90, 9); // pointing down-screen
    const forward = segmentAtTime(THIGH, [HIP, KNEE], null, 2, OPTS);
    expect(forward?.length).toBeCloseTo(200, 9);
    expect(forward?.angleDeg).toBeCloseTo(0, 9); // horizontal
  });

  it('scales length by line calibration', () => {
    const sample = segmentAtTime(THIGH, [HIP, KNEE], null, 0, {
      ...OPTS,
      lineMetersPerPixel: 0.002, // 500 px/m
    });
    expect(sample?.length).toBeCloseTo(0.4, 9);
    expect(sample?.unit).toBe('m');
    expect(sample?.calibration).toBe('line');
    expect(sample?.angleDeg).toBeCloseTo(-90, 9);
  });

  it('measures on the calibrated plane when a homography exists', () => {
    // Image unit square -> 10 m x 10 m plane.
    const homography = computeHomography([
      { from: { x: 0, y: 0 }, to: { x: 0, y: 0 } },
      { from: { x: 1, y: 0 }, to: { x: 10, y: 0 } },
      { from: { x: 1, y: 1 }, to: { x: 10, y: 10 } },
      { from: { x: 0, y: 1 }, to: { x: 0, y: 10 } },
    ]);
    const sample = segmentAtTime(THIGH, [HIP, KNEE], homography, 0, {
      ...OPTS,
      lineMetersPerPixel: 0.002, // plane wins over line
    });
    expect(sample?.length).toBeCloseTo(2, 9);
    expect(sample?.calibration).toBe('plane');
    // Plane direction angle: +y in plane coordinates.
    expect(sample?.angleDeg).toBeCloseTo(90, 9);
  });

  it('series covers the common range and CSV carries the values', () => {
    const series = segmentSeries(THIGH, [HIP, KNEE], null, {
      ...OPTS,
      lineMetersPerPixel: 0.002,
    });
    expect(series.map((s) => s.time)).toEqual([0, 1, 2]);
    const csv = segmentsToCsv([THIGH], [HIP, KNEE], null, 30, {
      ...OPTS,
      lineMetersPerPixel: 0.002,
    });
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('segment_id');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain('0.4000');
    expect(lines[1]).toContain(',m,line,');
    expect(lines[1]).toContain('0.1416');
  });

  it('returns null outside the common sampled range', () => {
    expect(segmentAtTime(THIGH, [HIP, KNEE], null, 3, OPTS)).toBeNull();
    expect(segmentAtTime(THIGH, [HIP], null, 0, OPTS)).toBeNull();
  });
});

describe('center of mass estimate', () => {
  it('weights segment CoMs by mass fraction, normalized', () => {
    const ankle = track('ankle', 'Caviglia', [[0, 0.5, 0.8], [2, 0.5, 0.8]]);
    const shank: TrackedSegment = {
      ...emptyTrackedSegment('Ginocchio–Caviglia', '#40c4ff', 'knee', 'ankle'),
      massFraction: 0.0433,
      comFraction: 0.4459,
    };
    // At t=0: thigh CoM y = 0.4 + 0.2*0.4095 = 0.4819 (mass 0.1416),
    // shank CoM y = 0.6 + 0.2*0.4459 = 0.68918 (mass 0.0433).
    const estimate = centerOfMassAtTime(
      [THIGH, shank], [HIP, KNEE, ankle], null, 0, OPTS,
    );
    const expectedY =
      (0.4819 * 0.1416 + 0.68918 * 0.0433) / (0.1416 + 0.0433);
    expect(estimate?.image.x).toBeCloseTo(0.5, 9);
    expect(estimate?.image.y).toBeCloseTo(expectedY, 9);
    expect(estimate?.totalMassFraction).toBeCloseTo(0.1849, 9);
    expect(estimate?.segmentCount).toBe(2);
  });

  it('is null without mass fractions or visible segments', () => {
    const plain = emptyTrackedSegment('Plain', '#fff', 'hip', 'knee');
    expect(centerOfMassAtTime([plain], [HIP, KNEE], null, 0, OPTS)).toBeNull();
    expect(
      centerOfMassAtTime([{ ...THIGH, visible: false }], [HIP, KNEE], null, 0, OPTS),
    ).toBeNull();
  });
});

describe('human side-view preset', () => {
  const joints = [
    track('shoulder', 'Spalla', [[0, 0.5, 0.2]]),
    track('hip2', 'Anca', [[0, 0.5, 0.4]]),
    track('knee2', 'Ginocchio', [[0, 0.52, 0.6]]),
    track('ankle2', 'Caviglia', [[0, 0.5, 0.8]]),
    track('toe', 'Piede', [[0, 0.56, 0.82]]),
    track('ball', 'Palla', [[0, 0.2, 0.2]]),
  ];

  it('builds the chain from Italian joint names with de Leva masses', () => {
    const created = buildHumanSideViewSegments(joints, [], () => '#69f0ae');
    expect(created.map((s) => s.name)).toEqual([
      'Spalla–Anca',
      'Anca–Ginocchio',
      'Ginocchio–Caviglia',
      'Caviglia–Piede',
    ]);
    expect(created[0]?.massFraction).toBeCloseTo(0.4346, 9);
    expect(created[1]?.comFraction).toBeCloseTo(0.4095, 9);
  });

  it('does not duplicate existing segments and matches English names', () => {
    const english = [
      track('s', 'Shoulder L', [[0, 0.5, 0.2]]),
      track('h', 'Hip', [[0, 0.5, 0.4]]),
      track('k', 'Knee', [[0, 0.5, 0.6]]),
    ];
    const first = buildHumanSideViewSegments(english, [], () => '#fff');
    expect(first).toHaveLength(2);
    expect(buildHumanSideViewSegments(english, first, () => '#fff')).toEqual([]);
    expect(buildHumanSideViewSegments([joints[5] as Track], [], () => '#fff')).toEqual([]);
  });
});
