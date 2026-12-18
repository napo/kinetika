// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  angleAnglePoints,
  angleAtTime,
  angleDegrees,
  angleSeries,
  anglesToCsv,
  type TrackedAngle,
} from './angles';
import type { Homography } from './homography';
import type { Track } from './tracks';

function track(id: string, points: [number, number, number][]): Track {
  return {
    id,
    name: id,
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

function angle(reflex = false): TrackedAngle {
  return {
    id: 'ang-1',
    name: 'Knee',
    color: '#f5a623',
    visible: true,
    vertexTrackId: 'vertex',
    armATrackId: 'armA',
    armBTrackId: 'armB',
    reflex,
  };
}

describe('angleDegrees', () => {
  it('computes known configurations', () => {
    const vertex = { x: 0, y: 0 };
    expect(angleDegrees(vertex, { x: 1, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(90);
    expect(angleDegrees(vertex, { x: 1, y: 0 }, { x: -1, y: 0 })).toBeCloseTo(180);
    expect(angleDegrees(vertex, { x: 1, y: 0 }, { x: 2, y: 0 })).toBeCloseTo(0);
    expect(angleDegrees(vertex, { x: 1, y: 0 }, { x: 1, y: 1 })).toBeCloseTo(45);
  });

  it('reports the reflex complement when asked', () => {
    const vertex = { x: 0, y: 0 };
    expect(angleDegrees(vertex, { x: 1, y: 0 }, { x: 0, y: 1 }, true)).toBeCloseTo(270);
    expect(angleDegrees(vertex, { x: 1, y: 0 }, { x: 1, y: 0 }, true)).toBeCloseTo(360);
  });

  it('returns null for a zero-length arm', () => {
    expect(angleDegrees({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeNull();
  });
});

describe('angleSeries', () => {
  // Vertex at origin, arm A fixed on +x, arm B rotating at a constant
  // 30 deg/s from 10 to 160 degrees over 5 s (square image so image
  // angles equal geometric angles).
  const rotating = () => {
    const vertex = track('vertex', [[0, 0.5, 0.5], [5, 0.5, 0.5]]);
    const armA = track('armA', [[0, 0.9, 0.5], [5, 0.9, 0.5]]);
    const armBPoints: [number, number, number][] = [];
    for (let i = 0; i <= 50; i++) {
      const time = i / 10;
      const rad = ((10 + 30 * time) * Math.PI) / 180;
      armBPoints.push([time, 0.5 + 0.4 * Math.cos(rad), 0.5 + 0.4 * Math.sin(rad)]);
    }
    return [vertex, armA, track('armB', armBPoints)];
  };

  it('matches the analytic angle and angular velocity of a rotating arm', () => {
    const series = angleSeries(angle(), rotating(), null, {
      smoothingWindow: 1,
      imageWidth: 1000,
      imageHeight: 1000,
    });
    expect(series.length).toBeGreaterThan(40);
    const middle = series[Math.floor(series.length / 2)] as (typeof series)[number];
    expect(middle.degrees).toBeCloseTo(10 + 30 * middle.time, 0);
    // Central differences of a linear angle ramp: exactly 30 deg/s
    // away from the interpolation knots.
    expect(middle.angularVelocity).toBeCloseTo(30, 0);
    expect(Math.abs(middle.angularAcceleration)).toBeLessThan(5);
    expect(middle.calibrated).toBe(false);
  });

  it('interpolates between samples and stays inside the common range', () => {
    const tracks = [
      track('vertex', [[0, 0.5, 0.5], [4, 0.5, 0.5]]),
      track('armA', [[1, 0.9, 0.5], [3, 0.9, 0.5]]),
      track('armB', [[0, 0.5, 0.2], [2, 0.5, 0.9], [4, 0.5, 0.2]]),
    ];
    const series = angleSeries(angle(), tracks, null, {
      smoothingWindow: 1,
      imageWidth: 1000,
      imageHeight: 1000,
    });
    // Common range is 1..3 s.
    expect(series[0]?.time).toBe(1);
    expect(series[series.length - 1]?.time).toBe(3);
    // At t=2 arm B is straight down: 90 degrees from arm A (+x).
    const at2 = series.find((s) => s.time === 2);
    expect(at2?.degrees).toBeCloseTo(90, 5);
    // Outside the common range there is no value.
    expect(angleAtTime(angle(), tracks, null, 0.5, { smoothingWindow: 1 })).toBeNull();
    expect(angleAtTime(angle(), tracks, null, 3.5, { smoothingWindow: 1 })).toBeNull();
  });

  it('uses plane meters when calibrated, image pixels otherwise', () => {
    // Homography scaling x by 2 (image 0..1 -> plane 0..2 in x,
    // 0..1 in y): a 45-degree image angle becomes atan(1/2).
    const homography: Homography = [2, 0, 0, 0, 1, 0, 0, 0, 1];
    const tracks = [
      track('vertex', [[0, 0, 0], [1, 0, 0]]),
      track('armA', [[0, 1, 0], [1, 1, 0]]),
      track('armB', [[0, 1, 1], [1, 1, 1]]),
    ];
    const plane = angleAtTime(angle(), tracks, homography, 0, { smoothingWindow: 1 });
    expect(plane?.degrees).toBeCloseTo((Math.atan2(1, 2) * 180) / Math.PI, 5);
    expect(plane?.calibrated).toBe(true);
    const image = angleAtTime(angle(), tracks, null, 0, {
      smoothingWindow: 1,
      imageWidth: 1000,
      imageHeight: 1000,
    });
    expect(image?.degrees).toBeCloseTo(45, 5);
    // Aspect correction: on a 16:9 image the same normalized points
    // form a shallower pixel angle.
    const wide = angleAtTime(angle(), tracks, null, 0, {
      smoothingWindow: 1,
      imageWidth: 1920,
      imageHeight: 1080,
    });
    expect(wide?.degrees).toBeCloseTo((Math.atan2(1080, 1920) * 180) / Math.PI, 5);
  });

  it('returns empty for broken references', () => {
    expect(angleSeries(angle(), [], null)).toEqual([]);
  });
});

describe('angleAnglePoints', () => {
  it('pairs two angle series over their common range', () => {
    const mk = (offset: number) =>
      [0, 1, 2, 3].map((time) => ({
        time,
        degrees: offset + time * 10,
        angularVelocity: 10,
        angularAcceleration: 0,
        vertex: { x: 0, y: 0 },
        armA: { x: 1, y: 0 },
        armB: { x: 0, y: 1 },
        calibrated: false,
        planeValidity: null,
      }));
    const points = angleAnglePoints(mk(20), mk(100));
    expect(points).toHaveLength(4);
    expect(points[2]).toEqual({ time: 2, x: 40, y: 120 });
  });
});

describe('anglesToCsv', () => {
  it('exports angle, angular velocity and calibration flag', () => {
    const tracks = [
      track('vertex', [[0, 0.5, 0.5], [1, 0.5, 0.5]]),
      track('armA', [[0, 0.9, 0.5], [1, 0.9, 0.5]]),
      track('armB', [[0, 0.5, 0.9], [1, 0.5, 0.9]]),
    ];
    const csv = anglesToCsv([angle()], tracks, null, 30, {
      smoothingWindow: 1,
      imageWidth: 1000,
      imageHeight: 1000,
    });
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('angle_deg');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('Knee');
    expect(lines[1]).toContain('90.00');
    expect(lines[1]).toContain(',0,0,vertex,armA,armB');
  });
});
