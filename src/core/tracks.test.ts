// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { computeHomography, type Homography } from './homography';
import {
  effectiveVisibilityMode,
  emptyTrack,
  parseTrackVisibilityMode,
  visibleSamplesForMode,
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

describe('plane kinematics validity (airborne points)', () => {
  // Maintainer's real project (bimon_montevarchi.kinetika.json):
  // volleyball 18x9 plane, ball tracked in flight above the horizon.
  const realHomography = computeHomography([
        { from: { x: 0.7332097894695913, y: 0.5258620689655172 }, to: { x: 0, y: 0 } },
        { from: { x: 1.0833404181847022, y: 0.9441529235382309 }, to: { x: 18, y: 0 } },
        { from: { x: -0.06311618919654549, y: 0.959895052473763 }, to: { x: 18, y: 9 } },
        { from: { x: 0.2514824314989169, y: 0.5295132494868163 }, to: { x: 0, y: 9 } },
      ]);
  const realTrack: Track = {
    ...emptyTrack('Traccia 1', '#613583'),
    samples: [
        sample(291.5, 0.540716538961261, 0.3373123493597394),
        sample(291.53333333333336, 0.5244500298408328, 0.3168657086620469),
        sample(291.654325, 0.5187123971102056, 0.3110958762330601),
        sample(291.6666666666667, 0.49725863994351227, 0.2977808783200138),
        sample(291.7, 0.4805446663369024, 0.29334254568233176),
        sample(291.73333333333335, 0.4658263910713803, 0.2849097136707357),
        sample(291.76666666666665, 0.4546005879027617, 0.28535354693450393),
        sample(291.8, 0.4428758601488712, 0.2866850467258086),
        sample(291.8666666666667, 0.4328973684434325, 0.29378637894609994),
        sample(291.9, 0.4216715652748139, 0.30399454401276876),
        sample(291.93333333333334, 0.4109164338109348, 0.3146653413384317),
        sample(291.96666666666664, 0.39966553158770957, 0.32847027381887417),
        sample(292, 0.38880259151011276, 0.33744347993116175),
        sample(292.03333333333336, 0.38337112147131436, 0.344345946171383),
    ],
  };
  const planeSize = { width: 18, height: 9 };

  it('classifies the airborne ball invalid and emits no absurd speed', () => {
    expect(realHomography).not.toBeNull();
    const points = trackKinematics(realTrack, realHomography, {
      smoothingWindow: 1,
      planeSize,
    });
    const invalid = points.filter((p) => p.planeValidity === 'invalid');
    expect(invalid.length).toBeGreaterThan(0);
    for (const point of points) {
      // Never an extrapolated hundreds-of-m/s value as fact.
      expect(Number.isNaN(point.speed) || point.speed < 60).toBe(true);
      expect(Number.isFinite(point.imageSpeed)).toBe(true);
    }
    for (const point of invalid) {
      expect(point.plane).toBeNull();
      expect(Number.isNaN(point.speed)).toBe(true);
    }
  });

  it('CSV marks invalid rows and leaves plane values empty', () => {
    const csv = tracksToCsv([realTrack], realHomography, 30, 1, null, planeSize);
    expect(csv.split('\n')[0]).toContain('plane_validity');
    expect(csv).toContain(',invalid,');
    for (const line of csv.trim().split('\n').slice(1)) {
      const speed = line.split(',')[12];
      expect(speed === '' || Math.abs(Number(speed)) < 60).toBe(true);
    }
  });

  it('valid ground track still computes metric speed', () => {
    const track: Track = {
      ...emptyTrack('Runner', '#fff'),
      samples: Array.from({ length: 11 }, (_, i) =>
        sample(i * 0.1, 0.1 + (2 / 18) * i * 0.1, 0.5),
      ),
    };
    const points = trackKinematics(track, PLANE_H, { planeSize });
    expect(points.every((p) => p.planeValidity === 'valid')).toBe(true);
    expect(points[5]?.speed).toBeCloseTo(2, 5);
  });

  it('near-plane margin stays valid, far outside does not', () => {
    const near: Track = {
      ...emptyTrack('Near', '#fff'),
      samples: [sample(0, 1.2, 0.5), sample(1, 1.25, 0.5)],
    };
    const far: Track = {
      ...emptyTrack('Far', '#fff'),
      samples: [sample(0, 0.5, -2), sample(1, 0.5, -1.9)],
    };
    expect(
      trackKinematics(near, PLANE_H, { smoothingWindow: 1, planeSize })[0]
        ?.planeValidity,
    ).toBe('valid');
    expect(
      trackKinematics(far, PLANE_H, { smoothingWindow: 1, planeSize })[0]
        ?.planeValidity,
    ).toBe('invalid');
  });
});

describe('track visibility modes', () => {
  const samples = [0, 1, 2, 3, 4, 5].map((time) => sample(time, 0.5, 0.5));
  const ctx = { time: 2, interval: { start: 1, end: 3 } };

  it('always draws everything, hidden draws nothing', () => {
    expect(visibleSamplesForMode(samples, 'always', ctx)).toHaveLength(6);
    expect(visibleSamplesForMode(samples, 'hidden', ctx)).toHaveLength(0);
  });

  it('interval draws only samples inside A-B', () => {
    expect(visibleSamplesForMode(samples, 'interval', ctx).map((s) => s.time))
      .toEqual([1, 2, 3]);
    // No interval chosen: full track, never apparent data loss.
    expect(visibleSamplesForMode(samples, 'interval', { time: 2, interval: null }))
      .toHaveLength(6);
  });

  it('near draws only around the playhead', () => {
    expect(visibleSamplesForMode(samples, 'near', ctx).map((s) => s.time))
      .toEqual([0, 1, 2, 3, 4]);
  });

  it('per-track override wins, legacy invisible stays hidden', () => {
    expect(effectiveVisibilityMode({ visible: true }, 'interval')).toBe('interval');
    expect(effectiveVisibilityMode(
      { visible: true, visibilityMode: 'always' }, 'hidden',
    )).toBe('always');
    expect(effectiveVisibilityMode({ visible: false }, 'always')).toBe('hidden');
    expect(parseTrackVisibilityMode('near')).toBe('near');
    expect(parseTrackVisibilityMode('bogus')).toBeNull();
  });
});
