// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  ballMotionCandidates,
  detectBallMotion,
  downscaleRgba,
  type MotionFrame,
} from './ballMotion';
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
    expect(big.width).toBe(640);
    expect(big.scale).toBeCloseTo(640 / W);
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
});
