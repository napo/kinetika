// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Homography } from './homography';
import {
  emptyTrack,
  interpolateAt,
  nudgeLastSample,
  removeLastSample,
  smoothSamples,
  trackKinematics,
  trackPathLength,
  tracksToCsv,
  upsertSample,
  type Track,
  type TrackSample,
} from './tracks';

function sample(time: number, x: number, y: number): TrackSample {
  return { time, point: { x, y }, source: 'manual', confidence: 1 };
}

/** Identity-like homography: normalized image -> 18x9 m plane. */
const PLANE_H: Homography = [18, 0, 0, 0, 9, 0, 0, 0, 1];

describe('track samples', () => {
  it('keeps samples sorted and replaces same-time samples', () => {
    let track = emptyTrack('Ball', '#fff');
    track = upsertSample(track, sample(0.2, 0.3, 0.3));
    track = upsertSample(track, sample(0.1, 0.2, 0.2));
    track = upsertSample(track, sample(0.2, 0.35, 0.35));
    expect(track.samples.map((s) => s.time)).toEqual([0.1, 0.2]);
    expect(track.samples[1]?.point.x).toBeCloseTo(0.35);
  });

  it('removes and nudges the last sample', () => {
    let track = emptyTrack('Ball', '#fff');
    track = upsertSample(track, sample(0, 0.5, 0.5));
    track = upsertSample(track, sample(0.1, 0.6, 0.5));
    track = nudgeLastSample(track, 0.01, -0.02);
    expect(track.samples[1]?.point).toEqual({ x: 0.61, y: 0.48 });
    track = removeLastSample(track);
    expect(track.samples).toHaveLength(1);
  });

  it('interpolates linearly between samples', () => {
    const samples = [sample(0, 0, 0), sample(1, 0.5, 1)];
    expect(interpolateAt(samples, 0.5)).toEqual({ x: 0.25, y: 0.5 });
    expect(interpolateAt(samples, 2)).toBeNull();
    expect(interpolateAt(samples, 2, true)).toEqual({ x: 0.5, y: 1 });
    expect(interpolateAt([], 0)).toBeNull();
  });

  it('smoothing reduces jitter but keeps the trend', () => {
    const samples = Array.from({ length: 9 }, (_, i) =>
      sample(i * 0.1, 0.1 + i * 0.05 + (i % 2 === 0 ? 0.01 : -0.01), 0.5),
    );
    const smoothed = smoothSamples(samples, 5);
    const rawStep = Math.abs(
      (samples[4]?.point.x ?? 0) - (samples[3]?.point.x ?? 0),
    );
    const smoothStep = Math.abs(
      (smoothed[4]?.point.x ?? 0) - (smoothed[3]?.point.x ?? 0),
    );
    expect(smoothStep).toBeLessThan(rawStep);
    expect(smoothed[4]?.point.x).toBeCloseTo(0.3, 1);
    expect(smoothSamples(samples, 1)).toEqual(samples);
  });
});

describe('track kinematics', () => {
  it('constant velocity: speed exact, acceleration ~0', () => {
    // 2 m/s along plane x: normalized dx per second = 2/18.
    const track: Track = {
      ...emptyTrack('Runner', '#fff'),
      samples: Array.from({ length: 21 }, (_, i) =>
        sample(i * 0.1, 0.1 + (2 / 18) * i * 0.1, 0.5),
      ),
    };
    const points = trackKinematics(track, PLANE_H);
    for (const point of points.slice(2, -2)) {
      expect(point.speed).toBeCloseTo(2, 5);
      expect(point.acceleration).toBeCloseTo(0, 5);
      expect(point.plane?.y).toBeCloseTo(4.5, 6);
    }
    expect(trackPathLength(track, PLANE_H)).toBeCloseTo(4, 4);
  });

  it('parabola: acceleration recovers gravity', () => {
    // y(t) = 4.5 - 4.9 t^2 meters on the plane (a = -9.8 m/s2).
    const track: Track = {
      ...emptyTrack('Ball', '#fff'),
      samples: Array.from({ length: 21 }, (_, i) => {
        const t = i * 0.05;
        return sample(t, 0.5, (4.5 - 4.9 * t * t) / 9);
      }),
    };
    const points = trackKinematics(track, PLANE_H);
    const mid = points[10];
    expect(mid?.acceleration).toBeCloseTo(9.8, 1);
    // Speed at t=0.5: |v| = 9.8 * 0.5 = 4.9 m/s.
    expect(mid?.speed).toBeCloseTo(4.9, 1);
  });

  it('uncalibrated kinematics stays in normalized units', () => {
    const track: Track = {
      ...emptyTrack('Point', '#fff'),
      samples: [sample(0, 0, 0), sample(1, 0.3, 0.4), sample(2, 0.6, 0.8)],
    };
    const points = trackKinematics(track, null, { smoothingWindow: 1 });
    expect(points[1]?.plane).toBeNull();
    expect(points[1]?.speed).toBeCloseTo(0.5, 6);
  });

  it('exports CSV with frame, plane meters, speed and acceleration', () => {
    const track: Track = {
      ...emptyTrack('Ball, red', '#fff'),
      samples: [sample(0, 0.5, 0.5), sample(0.1, 0.55, 0.5)],
    };
    const csv = tracksToCsv([track], PLANE_H, 30);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('plane_x_m');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('"Ball, red"');
    expect(lines[2]).toContain(',3,manual,'); // frame 3 at 0.1 s / 30 fps
    expect(lines[1]).toContain('9.000'); // plane x = 0.5 * 18
  });
});
