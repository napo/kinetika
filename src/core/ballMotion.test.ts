// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  ballMotionCandidates,
  detectBallMotion,
  downscaleRgba,
  motionSegmentsToTracks,
  splitBallRuns,
  type BallSegment,
  type MotionFrame,
} from './ballMotion';
import { isBallTrack, pinBallTracksFirst, type Track } from './tracks';
import { PERSON_CLASS, type Detection } from './detection';

const W = 854;
const H = 480;

/** Cluttered static background: gradient + court lines + blocks. */
function backgroundFrame(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const wall = y < 200;
      data[i] = wall ? 150 + ((x * 7 + y * 3) % 23) : 170 + ((x + y) % 17);
      data[i + 1] = wall ? 145 : 125;
      data[i + 2] = wall ? 140 : 85;
      data[i + 3] = 255;
      // Court lines and advertising boards (static clutter).
      if (y === 300 || y === 380 || x === 427) {
        data[i] = 240; data[i + 1] = 240; data[i + 2] = 240;
      }
      if (y > 170 && y < 205 && x % 140 < 90) {
        data[i] = 60; data[i + 1] = 80; data[i + 2] = 160;
      }
    }
  }
  return data;
}

function drawDisc(
  data: Uint8ClampedArray,
  cx: number,
  cy: number,
  radius: number,
  rgb: [number, number, number],
): void {
  for (let y = Math.floor(cy - radius); y <= cy + radius; y++) {
    for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
      if (x < 0 || x >= W || y < 0 || y >= H) continue;
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
      const i = (y * W + x) * 4;
      data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2];
    }
  }
}

function drawRect(
  data: Uint8ClampedArray,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: [number, number, number],
): void {
  for (let yy = Math.floor(y); yy < y + h; yy++) {
    for (let xx = Math.floor(x); xx < x + w; xx++) {
      if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
      const i = (yy * W + xx) * 4;
      data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2];
    }
  }
}

interface SceneOptions {
  withBall?: boolean;
  withPersons?: boolean;
  personBoxes?: boolean;
  frames?: number;
  fps?: number;
}

/**
 * Synthetic rally: 12px ball on a parabola (x linear, y quadratic,
 * gravity a=210 px/s^2), two person-sized rectangles walking and
 * waving an arm-like bar. Returns frames + ground-truth ball path.
 */
function syntheticScene(options: SceneOptions = {}): {
  frames: MotionFrame[];
  truth: { time: number; x: number; y: number }[];
} {
  const count = options.frames ?? 17;
  const fps = options.fps ?? 16;
  const background = backgroundFrame();
  const frames: MotionFrame[] = [];
  const truth: { time: number; x: number; y: number }[] = [];
  for (let f = 0; f < count; f++) {
    const t = f / fps;
    const data = new Uint8ClampedArray(background);
    const boxes: Detection[] = [];
    if (options.withPersons !== false) {
      // Person A walks right, person B walks left, arm bar swings.
      const ax = 120 + 55 * t;
      const bx = 640 - 48 * t;
      drawRect(data, ax, 250, 46, 150, [40, 60, 200]);
      drawRect(data, bx, 260, 46, 145, [200, 50, 50]);
      drawRect(data, ax + 40, 250 - 60 * Math.abs(Math.sin(t * 5)), 14, 70, [40, 60, 200]);
      if (options.personBoxes) {
        boxes.push(
          {
            classId: PERSON_CLASS, confidence: 0.9,
            x: (ax + 23) / W, y: 325 / H, width: 70 / W, height: 230 / H,
          },
          {
            classId: PERSON_CLASS, confidence: 0.9,
            x: (bx + 23) / W, y: 332 / H, width: 60 / W, height: 160 / H,
          },
        );
      }
    }
    if (options.withBall !== false) {
      const x = 180 + 430 * t;
      const y = 300 - 330 * t + 210 * t * t;
      drawDisc(data, x, y, 6, [250, 240, 60]);
      truth.push({ time: t, x: x / W, y: y / H });
    }
    frames.push({ time: t, data, width: W, height: H, personBoxes: boxes });
  }
  return { frames, truth };
}

describe('motion ball detector', () => {
  it('downscales to the analysis width and keeps small frames intact', () => {
    const big = downscaleRgba(new Uint8ClampedArray(W * H * 4), W, H);
    expect(big.width).toBe(768);
    expect(big.scale).toBeCloseTo(768 / W);
    const small = downscaleRgba(new Uint8ClampedArray(320 * 240 * 4), 320, 240);
    expect(small.width).toBe(320);
    expect(small.scale).toBe(1);
  });

  it('recovers the parabolic ball trajectory over clutter and moving persons', () => {
    const { frames, truth } = syntheticScene({ personBoxes: true });
    const result = detectBallMotion(frames, 30, {});
    expect(result.diagnostics.frames).toBe(frames.length);
    expect(result.diagnostics.candidates).toBeGreaterThan(0);
    expect(result.segments.length).toBeGreaterThanOrEqual(1);
    const segment = result.segments[0] as NonNullable<typeof result.segments[number]>;
    const measured = segment.samples.filter((s) => s.source === 'auto');
    expect(measured.length).toBeGreaterThanOrEqual(12);
    // Mean error against ground truth stays within ~2% of frame width.
    let error = 0;
    for (const sample of measured) {
      const expected = truth.reduce((best, point) =>
        Math.abs(point.time - sample.time) < Math.abs(best.time - sample.time) ? point : best,
      );
      error += Math.hypot(sample.point.x - expected.x, sample.point.y - expected.y);
    }
    expect(error / measured.length).toBeLessThan(0.02);
    expect(segment.residualPx).toBeLessThan(14);
    expect(segment.gravityPx).toBeGreaterThan(80);
    expect(segment.gravityPx).toBeLessThan(500);
    expect(segment.meanConfidence).toBeGreaterThan(0.3);
    // Interpolated fill is flagged, never passed off as measured.
    for (const sample of segment.samples) {
      if (sample.source === 'interpolated') {
        expect(sample.confidence).toBeLessThan(0.97);
      }
    }
  });

  it('works without person boxes: parabola + size filters reject the persons', () => {
    const { frames, truth } = syntheticScene({ personBoxes: false });
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments.length).toBeGreaterThanOrEqual(1);
    // Without person boxes the ball is occluded crossing the person
    // rectangles, so the flight may split into segments; together
    // they still cover most of the trajectory near ground truth.
    const measured = result.segments.flatMap((segment) =>
      segment.samples.filter((s) => s.source === 'auto'),
    );
    expect(measured.length).toBeGreaterThanOrEqual(10);
    let nearTruth = 0;
    for (const sample of measured) {
      const expected = truth.reduce((best, point) =>
        Math.abs(point.time - sample.time) < Math.abs(best.time - sample.time) ? point : best,
      );
      if (Math.hypot(sample.point.x - expected.x, sample.point.y - expected.y) < 0.03) {
        nearTruth += 1;
      }
    }
    expect(nearTruth / measured.length).toBeGreaterThan(0.8);
  });

  it('static scene produces no false track and no candidates', () => {
    const background = backgroundFrame();
    const frames: MotionFrame[] = Array.from({ length: 12 }, (_, i) => ({
      time: i / 16,
      data: new Uint8ClampedArray(background),
      width: W,
      height: H,
    }));
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments).toHaveLength(0);
    expect(result.diagnostics.candidates).toBe(0);
    expect(ballMotionCandidates(frames, {})).toHaveLength(0);
  });

  it('moving persons without a ball produce no parabolic segment', () => {
    const { frames } = syntheticScene({ withBall: false, personBoxes: true });
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments).toHaveLength(0);
  });

  it('short 0.5s loop at 8 samples/s still links a segment', () => {
    // The maintainer's failing case shape: few sampled frames.
    const { frames } = syntheticScene({ frames: 9, fps: 16, personBoxes: true });
    const result = detectBallMotion(frames, 30, { minSamples: 4 });
    expect(result.segments.length).toBeGreaterThanOrEqual(1);
    const measured = (result.segments[0]?.samples ?? []).filter((s) => s.source === 'auto');
    expect(measured.length).toBeGreaterThanOrEqual(5);
  });

  it('candidate stage reports ball-sized blobs near the true position', () => {
    const { frames, truth } = syntheticScene({ personBoxes: true });
    const candidates = ballMotionCandidates(frames, {});
    expect(candidates.length).toBeGreaterThan(0);
    const mid = truth[8] as NonNullable<typeof truth[number]>;
    const near = candidates.some(
      (c) => Math.abs(c.time - mid.time) < 1e-9 &&
        Math.hypot(c.x - mid.x, c.y - mid.y) < 0.02 &&
        c.diameterPx > 4 && c.diameterPx < 42,
    );
    expect(near).toBe(true);
  });

  // Dense clutter like the maintainer's real loop (2026-12-21:
  // 489 candidates / 46 frames, ~10 per frame): many small moving
  // blobs at pseudo-random positions, no ball. Chance parabolas
  // must not survive the tightened gates.
  function clutterScene(withBall: boolean): MotionFrame[] {
    const background = backgroundFrame();
    const frames: MotionFrame[] = [];
    let state = 0x1234567;
    const rand = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
    for (let f = 0; f < 46; f++) {
      const t = f / 15;
      const data = new Uint8ClampedArray(background);
      // 12 wandering limb-like blobs, sizes 8-30px, jittery paths.
      for (let b = 0; b < 12; b++) {
        const cx = 60 + rand() * 730;
        const cy = 60 + rand() * 360;
        drawDisc(data, cx, cy, 4 + rand() * 9, b % 2 ? [20, 20, 20] : [245, 245, 245]);
      }
      if (withBall) {
        drawDisc(data, 150 + 190 * t, 330 - 260 * t + 150 * t * t, 6, [250, 240, 60]);
      }
      frames.push({ time: t, data, width: W, height: H });
    }
    return frames;
  }

  it('dense clutter without a ball yields no false flight', () => {
    const result = detectBallMotion(clutterScene(false), 30, {});
    expect(result.diagnostics.candidates).toBeGreaterThan(100);
    expect(result.segments).toHaveLength(0);
  });

  it('dense clutter with a ball keeps the flight, not the clutter', () => {
    const result = detectBallMotion(clutterScene(true), 30, {});
    expect(result.segments.length).toBeGreaterThanOrEqual(1);
    expect(result.segments.length).toBeLessThanOrEqual(2);
    const segment = result.segments[0] as NonNullable<typeof result.segments[number]>;
    expect(segment.measuredPoints).toBeGreaterThanOrEqual(10);
    expect(segment.residualPx).toBeLessThan(10);
    expect(segment.durationSeconds).toBeGreaterThan(0.5);
  });

  it('motion segments become pinned ball tracks with flight diagnostics', () => {
    const { frames } = syntheticScene({ personBoxes: true });
    const result = detectBallMotion(frames, 30, {});
    const tracks = motionSegmentsToTracks(result.segments, (i) => `Ball (motion) ${i}`);
    expect(tracks.length).toBeGreaterThanOrEqual(1);
    const ball = tracks[0] as Track;
    expect(ball.kind).toBe('ball');
    expect(ball.color).toBe('#ff2fb3');
    expect(ball.flight?.measuredPoints).toBeGreaterThanOrEqual(12);
    expect(ball.flight?.residualPx).toBeLessThan(14);
    const person: Track = {
      id: 'p1', name: 'Persona 1 (rilevato)', color: '#40c4ff',
      visible: true, samples: [], kind: 'person',
    };
    const legacyBall: Track = {
      id: 'b0', name: 'Palla (movimento) 1', color: '#f5a623',
      visible: true, samples: [],
    };
    expect(isBallTrack(person)).toBe(false);
    expect(isBallTrack(legacyBall)).toBe(true);
    expect(pinBallTracksFirst([person, legacyBall, ball]).map((t) => t.id))
      .toEqual(['b0', ball.id, 'p1']);
  });

  it('rejects zigzag-around-player and slow floor-level blobs', () => {
    // Maintainer screenshot 2026-12-21 false flights: white zigzag
    // around a player, magenta blob creeping near the floor.
    const background = backgroundFrame();
    const frames: MotionFrame[] = [];
    for (let f = 0; f < 46; f++) {
      const t = f / 15;
      const data = new Uint8ClampedArray(background);
      const zigX = 500 + (f % 2 === 0 ? -34 : 34);
      const zigY = 260 + ((f * 37) % 90) - 45;
      drawDisc(data, zigX, zigY, 7, [245, 245, 245]);
      drawDisc(data, 120 + 22 * t, 430, 8, [20, 20, 20]);
      frames.push({ time: t, data, width: W, height: H });
    }
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments).toHaveLength(0);
  });

  it('finds a saturated yellow ball against a black band over clutter', () => {
    // Maintainer frame 04:50.133: yellow ball ~20px against black
    // windows, high contrast, missed while false flights passed.
    const frames: MotionFrame[] = [];
    let state = 0xabcdef;
    const rand = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
    for (let f = 0; f < 46; f++) {
      const t = f / 15;
      const data = new Uint8ClampedArray(backgroundFrame());
      // Black window band across the top.
      for (let y = 0; y < 170; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          data[i] = 18; data[i + 1] = 20; data[i + 2] = 26; data[i + 3] = 255;
        }
      }
      // Clutter below: wandering desaturated blobs (limbs/bench).
      for (let b = 0; b < 10; b++) {
        drawDisc(data, 60 + rand() * 730, 260 + rand() * 190,
          5 + rand() * 8, b % 2 ? [70, 72, 75] : [210, 208, 205]);
      }
      // Yellow ball, 20px diameter, parabola through the black band.
      if (t >= 0.4 && t <= 2.0) {
        const u = t - 0.4;
        drawDisc(data, 170 + 330 * u, 150 - 150 * u + 130 * u * u, 10, [250, 215, 30]);
      }
      frames.push({ time: t, data, width: W, height: H });
    }
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments.length).toBeGreaterThanOrEqual(1);
    const best = [...result.segments].sort(
      (a, b) => b.meanConfidence - a.meanConfidence,
    )[0] as NonNullable<typeof result.segments[number]>;
    const measured = best.samples.filter((x) => x.source === 'auto');
    expect(measured.length).toBeGreaterThanOrEqual(14);
    // The flight lives in the upper band, not in the clutter below.
    const meanY = measured.reduce((sum, x) => sum + x.point.y, 0) / measured.length;
    expect(meanY).toBeLessThan(0.38);
    expect(best.residualPx).toBeLessThan(8);
    expect(best.meanConfidence).toBeGreaterThan(0.6);
  });

  it('accepts a degraded real-world flight: jitter, occlusion, size wobble', () => {
    // Recalibration case (2026-12-21 retest: 0 flights): centroid
    // jitter +-4px, ball hidden on 40% of frames, diameter wobbling
    // with blur. The tightened gates rejected this; recalibrated
    // gates must keep it while zigzag/floor still fail above.
    const background = backgroundFrame();
    const frames: MotionFrame[] = [];
    let state = 0x99;
    const rand = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
    for (let f = 0; f < 46; f++) {
      const t = f / 15;
      const data = new Uint8ClampedArray(background);
      for (let b = 0; b < 10; b++) {
        drawDisc(data, 60 + rand() * 730, 280 + rand() * 170,
          5 + rand() * 8, b % 2 ? [70, 72, 75] : [210, 208, 205]);
      }
      if (t >= 0.3 && t <= 2.1 && f % 5 !== 2 && f % 5 !== 4) {
        const u = t - 0.3;
        const jitterX = (rand() - 0.5) * 8;
        const jitterY = (rand() - 0.5) * 8;
        const radius = 7 + rand() * 5;
        drawDisc(data, 150 + 320 * u + jitterX, 300 - 280 * u + 160 * u * u + jitterY,
          radius, [250, 215, 30]);
      }
      frames.push({ time: t, data, width: W, height: H });
    }
    const result = detectBallMotion(frames, 30, { sensitivity: 0.7 });
    expect(result.segments.length).toBeGreaterThanOrEqual(1);
    expect(result.diagnostics.nearMiss).toBeNull();
  });

  it('reports a near miss with failing gates when no flight passes', () => {
    // A slow, shallow arc: parabolic shape but too slow to be a
    // flight. Diagnostics must name the failing gate(s) with
    // value vs threshold instead of a bare zero.
    const background = backgroundFrame();
    const frames: MotionFrame[] = [];
    for (let f = 0; f < 46; f++) {
      const t = f / 15;
      const data = new Uint8ClampedArray(background);
      drawDisc(data, 300 + 28 * t, 200 - 30 * t + 22 * t * t, 8, [250, 215, 30]);
      frames.push({ time: t, data, width: W, height: H });
    }
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments).toHaveLength(0);
    const nearMiss = result.diagnostics.nearMiss;
    expect(nearMiss).not.toBeNull();
    expect(nearMiss?.points).toBeGreaterThanOrEqual(6);
    expect(nearMiss?.failures.length).toBeGreaterThanOrEqual(1);
    for (const failure of nearMiss?.failures ?? []) {
      expect(failure.value).not.toBe(failure.threshold);
    }
  });

  it('prefilters candidates to top-K per frame and reports raw clutter', () => {
    const result = detectBallMotion(clutterScene(false), 30, {});
    expect(result.diagnostics.candidates).toBeLessThanOrEqual(8 * 46);
    expect(result.diagnostics.candidatesBeforePrefilter)
      .toBeGreaterThanOrEqual(result.diagnostics.candidates);
  });

  it('completes a rally: 3 touches become 3 segments in one Ball track', () => {
    // Maintainer 2026-12-21: flight to the setter found, rest of
    // the rally not drawn. Three parabolic flights joined at touch
    // points (direction changes), third flight short (5 points at
    // 15 samples/s) — continuation extraction must still take it
    // because it is adjacent to the accepted flight.
    const background = backgroundFrame();
    const frames: MotionFrame[] = [];
    const flights = [
      // [tStart, tEnd, x0, vx, y0, vy, a]
      [0, 1.0, 140, 300, 320, -300, 200],
      [1.0, 1.9, 440, 260, 220, -260, 210],
      [1.9, 2.23, 674, -420, 156, -120, 220],
    ] as const;
    for (let f = 0; f <= 45; f++) {
      const t = f / 15;
      const data = new Uint8ClampedArray(background);
      drawRect(data, 400, 250, 46, 150, [40, 60, 200]);
      drawRect(data, 640, 260, 46, 145, [200, 50, 50]);
      for (const [t0, t1, x0, vx, y0, vy, a] of flights) {
        if (t >= t0 && t <= t1) {
          const u = t - t0;
          drawDisc(data, x0 + vx * u, y0 + vy * u + a * u * u, 7, [250, 215, 30]);
        }
      }
      frames.push({ time: t, data, width: W, height: H });
    }
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments.length).toBeGreaterThanOrEqual(3);
    const tracks = motionSegmentsToTracks(result.segments, (i) => `Ball (motion) ${i}`);
    expect(tracks).toHaveLength(1);
    const ball = tracks[0] as Track;
    expect(ball.flight?.segments?.length).toBeGreaterThanOrEqual(3);
    const measured = ball.samples.filter((x) => x.source === 'auto');
    expect(measured.length).toBeGreaterThanOrEqual(24);
    // Coverage spans the whole rally, not just the first flight.
    expect((measured[measured.length - 1]?.time ?? 0)).toBeGreaterThan(2.0);
    // Gap fill across touches is flagged, low confidence.
    for (const sample of ball.samples) {
      if (sample.source === 'interpolated') {
        expect(sample.confidence).toBeLessThan(0.97);
      }
    }
  });

  it('right-to-left flight keeps its direction and includes setter exit', () => {
    // Maintainer correction 2026-12-21: ball exits the setter
    // right-to-left; drawn flight went left-to-right and the exit
    // was missing. Flight 1 arrives at the setter (right side),
    // flight 2 exits right-to-left. Samples must be time-ordered
    // with x decreasing on the exit, first exit point rightmost.
    const background = backgroundFrame();
    const frames: MotionFrame[] = [];
    const flights = [
      [0, 0.9, 300, 360, 300, -280, 200],
      [0.9, 1.9, 624, -380, 210, -300, 210],
    ] as const;
    for (let f = 0; f <= 36; f++) {
      const t = f / 15;
      const data = new Uint8ClampedArray(background);
      drawRect(data, 600, 240, 46, 160, [40, 60, 200]);
      for (const [t0, t1, x0, vx, y0, vy, a] of flights) {
        if (t >= t0 && t <= t1) {
          const u = t - t0;
          drawDisc(data, x0 + vx * u, y0 + vy * u + a * u * u, 7, [250, 215, 30]);
        }
      }
      frames.push({ time: t, data, width: W, height: H });
    }
    const result = detectBallMotion(frames, 30, {});
    expect(result.segments.length).toBeGreaterThanOrEqual(2);
    const tracks = motionSegmentsToTracks(result.segments, (i) => `Ball (motion) ${i}`);
    expect(tracks).toHaveLength(1);
    const measured = (tracks[0] as Track).samples.filter((x) => x.source === 'auto');
    // Time ordering strictly increasing.
    for (let i = 1; i < measured.length; i++) {
      expect((measured[i] as typeof measured[number]).time)
        .toBeGreaterThan((measured[i - 1] as typeof measured[number]).time);
    }
    // Exit segment: samples after the touch (t>=0.95) travel
    // right-to-left: last x well left of first exit x.
    const exit = measured.filter((x) => x.time >= 0.95);
    expect(exit.length).toBeGreaterThanOrEqual(8);
    expect((exit[exit.length - 1] as typeof exit[number]).point.x)
      .toBeLessThan((exit[0] as typeof exit[number]).point.x - 0.25);
    // No mirrored segment: no segment travels left-to-right after
    // the touch.
    for (const segment of result.segments) {
      const seg = segment.samples.filter((x) => x.source === 'auto');
      const first = seg[0] as typeof seg[number];
      const last = seg[seg.length - 1] as typeof seg[number];
      if (first.time >= 0.9) expect(last.point.x).toBeLessThan(first.point.x);
    }
  });

  it('garbage stitch: low-quality and teleporting segments never draw a zigzag', () => {
    // Maintainer screenshot 2026-12-21: 5 flights stitched into a
    // pink zigzag, Flight 2 residual 10.2px confidence 0.62.
    const seg = (
      t0: number, x0: number, residualPx: number, meanConfidence: number,
    ): BallSegment => ({
      samples: Array.from({ length: 6 }, (_, i) => ({
        time: t0 + i / 15,
        point: { x: x0 + i * 0.03, y: 0.4 - i * 0.02 },
        source: 'auto' as const,
        confidence: meanConfidence,
      })),
      residualPx,
      gravityPx: 210,
      meanConfidence,
      measuredPoints: 6,
      durationSeconds: 5 / 15,
    });
    const good = seg(0, 0.2, 2.8, 0.78);
    const garbage = seg(0.4, 0.78, 10.2, 0.62); // below quality bar
    const teleport = seg(0.4, 0.05, 3.0, 0.8); // quality ok, jump impossible
    const overlap = seg(0.1, 0.6, 3.0, 0.8); // interleaved in time
    const tracks = motionSegmentsToTracks(
      [good, garbage, teleport, overlap], (i) => `Ball (motion) ${i}`,
    );
    // Garbage dropped; teleport/overlap split, never one zigzag.
    for (const track of tracks) {
      const auto = track.samples.filter((x) => x.source === 'auto');
      for (let i = 1; i < auto.length; i++) {
        const a = auto[i - 1] as typeof auto[number];
        const b = auto[i] as typeof auto[number];
        const jump = Math.hypot(b.point.x - a.point.x, (b.point.y - a.point.y) * (9 / 16));
        expect(jump / Math.max(b.time - a.time, 1 / 30)).toBeLessThanOrEqual(2.5);
      }
      expect(track.flight?.residualPx).toBeLessThanOrEqual(6.5);
      expect(track.flight?.meanConfidence).toBeGreaterThanOrEqual(0.65);
    }
    const allPoints = tracks.flatMap((t) => t.samples);
    expect(allPoints.some((x) => Math.abs(x.point.x - 0.78) < 1e-9)).toBe(false);
  });

  it('exit-frame gap and touch redirect: no false dive interpolation', () => {
    const sample = (time: number, x: number, y: number) => ({
      time, point: { x, y }, source: 'auto' as const, confidence: 0.8,
    });
    // Rises to top edge, exits (0.6s gap), re-enters redirected.
    const measured = [
      sample(0, 0.40, 0.45), sample(1/15, 0.45, 0.32),
      sample(2/15, 0.50, 0.20), sample(3/15, 0.55, 0.10),
      sample(0.8, 0.62, 0.12), sample(0.8+1/15, 0.58, 0.22),
      sample(0.8+2/15, 0.54, 0.34), sample(0.8+3/15, 0.50, 0.48),
    ];
    const runs = splitBallRuns(measured);
    expect(runs.length).toBe(2);
    expect(runs[0]).toHaveLength(4);
    expect(runs[1]).toHaveLength(4);
    // Touch direction change without gap also splits.
    const touched = splitBallRuns([
      sample(0, 0.2, 0.5), sample(1/15, 0.3, 0.35), sample(2/15, 0.4, 0.25),
      sample(3/15, 0.32, 0.38), sample(4/15, 0.24, 0.52),
    ]);
    expect(touched.length).toBeGreaterThanOrEqual(2);
    // Stitched tracks never fill across the exit gap.
    const seg = (run: ReturnType<typeof splitBallRuns>[number]): BallSegment => ({
      samples: run, residualPx: 3.7, gravityPx: 210,
      meanConfidence: 0.78, measuredPoints: run.length,
      durationSeconds: run[run.length-1]!.time - run[0]!.time,
    });
    const tracks = motionSegmentsToTracks(runs.map(seg), (i) => `Ball ${i}`);
    for (const track of tracks) {
      expect(track.samples.some((x) => x.time > 0.25 && x.time < 0.75)).toBe(false);
    }
  });
});
