// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  adaptiveAttempts,
  createTracker,
  DEFAULT_SEARCH_RADIUS,
  DEFAULT_TEMPLATE_SIZE,
  initialVelocity,
  interpolateGap,
  planSeedPasses,
  rgbaToColorFrame,
  seedSelfSimilarity,
  stepTracker,
  type ColorFrame,
  type TrackerState,
} from './tracker';

function noise(seed: number): number {
  const v = Math.sin(seed * 127.1) * 43758.5453;
  return (v - Math.floor(v)) * 30 - 15;
}

/**
 * Synthetic match-like frame: court-ish background with clutter lines
 * and a bright textured ball disc at (cx, cy) with radius r.
 * `occluded` hides the ball behind a dark rectangle.
 */
function frame(
  width: number,
  height: number,
  cx: number,
  cy: number,
  r = 9,
  occluded = false,
  distractor: { x: number; y: number; r: number } | null = null,
): ColorFrame {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // Wooden court + white lines + crowd band on top.
      let red = 170 + noise(x * 3 + y * 7);
      let green = 125 + noise(x * 5 + y * 11);
      let blue = 80 + noise(x * 13 + y * 17);
      if (y < height * 0.3) {
        red = 90 + noise(x + y * 31);
        green = 95 + noise(x * 7 + y);
        blue = 110 + noise(x * 19 + y * 3);
      }
      if (Math.abs(y - height * 0.62) < 2 || Math.abs(x - width * 0.5) < 2) {
        red = green = blue = 235;
      }
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (!occluded && dist <= r) {
        // Yellow-white ball with panel shading (motion-blur soft edge).
        const shade = 1 - (dist / r) * 0.35 + ((x + y) % 5 === 0 ? -0.18 : 0);
        red = 245 * shade;
        green = 205 * shade;
        blue = 60 * shade;
      }
      if (distractor && Math.hypot(x - distractor.x, y - distractor.y) <= distractor.r) {
        // Identical-looking disc far from the prediction (player feet).
        const d = Math.hypot(x - distractor.x, y - distractor.y);
        const shade = 1 - (d / distractor.r) * 0.35 + ((x + y) % 5 === 0 ? -0.18 : 0);
        red = 245 * shade;
        green = 205 * shade;
        blue = 60 * shade;
      }
      if (occluded && Math.abs(x - width * 0.42) < r * 2.4 && Math.abs(y - height * 0.5) < r * 3) {
        red = 40;
        green = 45;
        blue = 90;
      }
      rgba[i] = red;
      rgba[i + 1] = green;
      rgba[i + 2] = blue;
      rgba[i + 3] = 255;
    }
  }
  return rgbaToColorFrame(rgba, width, height);
}

const W = 426;
const H = 240;
const OPTS = { searchRadius: 26, threshold: 0.5 };

function run(
  positions: { x: number; y: number; r?: number; occluded?: boolean }[],
  gravity = 0,
): { errors: number[]; statuses: string[]; confidences: number[] } {
  const first = positions[0] as (typeof positions)[number];
  const second = positions[1] as (typeof positions)[number];
  let state = createTracker(
    frame(W, H, first.x, first.y, first.r ?? 9),
    first.x,
    first.y,
    21,
    { vx: second.x - first.x, vy: second.y - first.y },
  ) as TrackerState;
  expect(state).not.toBeNull();
  const errors: number[] = [];
  const statuses: string[] = [];
  const confidences: number[] = [];
  for (let i = 1; i < positions.length; i++) {
    const p = positions[i] as (typeof positions)[number];
    const step = stepTracker(
      state,
      frame(W, H, p.x, p.y, p.r ?? 9, p.occluded ?? false),
      { ...OPTS, gravity },
    );
    state = step.state;
    statuses.push(step.status);
    confidences.push(step.confidence);
    if (step.x !== null && step.y !== null) {
      errors.push(Math.hypot(step.x - p.x, step.y - p.y));
    }
  }
  return { errors, statuses, confidences };
}

describe('semi-automatic tracker', () => {
  it('follows a fast ball on a parabola with gravity prediction', () => {
    const positions = Array.from({ length: 36 }, (_, i) => ({
      x: 50 + i * 9,
      y: 120 - i * 5.5 + 0.22 * i * i,
    }));
    const { errors, statuses } = run(positions, 0.44);
    const tracked = statuses.filter((s) => s === 'tracked' || s === 'reacquired').length;
    expect(tracked).toBeGreaterThanOrEqual(30); // rest: lost frames, gap-interpolated
    const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
    expect(mean).toBeLessThan(2.5);
  });

  it('survives a bounce (direction change)', () => {
    const positions = Array.from({ length: 30 }, (_, i) => ({
      x: 60 + i * 7,
      y: i < 15 ? 60 + i * 7 : 165 - (i - 15) * 6,
    }));
    const { errors, statuses } = run(positions);
    expect(statuses.filter((s) => s === 'gave-up')).toHaveLength(0);
    const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
    expect(mean).toBeLessThan(3);
  });

  it('recovers after a short occlusion instead of stopping', () => {
    const positions = Array.from({ length: 30 }, (_, i) => ({
      x: 50 + i * 8,
      y: 120 - Math.sin(i / 5) * 18,
      occluded: i >= 12 && i <= 15,
    }));
    const { statuses, confidences } = run(positions);
    expect(statuses).toContain('lost');
    expect(statuses).toContain('reacquired');
    const lostIndex = statuses.indexOf('lost');
    expect(confidences[lostIndex] as number).toBeLessThan(0.75);
    const after = statuses.slice(statuses.indexOf('reacquired'));
    expect(after.filter((s) => s === 'tracked').length).toBeGreaterThanOrEqual(8);
  });

  it('follows scale change (ball approaching)', () => {
    const positions = Array.from({ length: 26 }, (_, i) => ({
      x: 80 + i * 6,
      y: 130 - i * 2,
      r: 7 + i * 0.35,
    }));
    const { errors, statuses } = run(positions);
    expect(statuses.filter((s) => s === 'gave-up')).toHaveLength(0);
    const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
    expect(mean).toBeLessThan(3.5);
  });

  it('gives up honestly when the target is gone for good', () => {
    const positions = Array.from({ length: 40 }, (_, i) => ({
      x: 60 + i * 5,
      y: 120,
      occluded: i >= 6,
    }));
    const { statuses } = run(positions);
    expect(statuses).toContain('gave-up');
  });

  it('interpolates gaps linearly', () => {
    const gap = interpolateGap(
      { time: 1, x: 0, y: 0 },
      { time: 2, x: 10, y: 20 },
      [1.25, 1.5, 1.75],
    );
    expect(gap.map((g) => g.x)).toEqual([2.5, 5, 7.5]);
    expect(gap.map((g) => g.y)).toEqual([5, 10, 15]);
  });

  it('benchmark: tracking fps on 854x480 frames', () => {
    const width = 854;
    const height = 480;
    const frames = Array.from({ length: 24 }, (_, i) =>
      frame(width, height, 120 + i * 16, 300 - i * 7 + 0.25 * i * i, 11),
    );
    let state = createTracker(frames[0] as ColorFrame, 120, 300, 25) as TrackerState;
    const start = performance.now();
    let tracked = 0;
    for (let i = 1; i < frames.length; i++) {
      const step = stepTracker(state, frames[i] as ColorFrame, {
        searchRadius: 40,
        threshold: 0.5,
        gravity: 0.5,
      });
      state = step.state;
      if (step.status === 'tracked' || step.status === 'reacquired') tracked++;
    }
    const elapsed = performance.now() - start;
    const fps = ((frames.length - 1) / elapsed) * 1000;
    // eslint-disable-next-line no-console
    console.log(
      `tracker benchmark: ${tracked}/${frames.length - 1} tracked, ` +
        `${fps.toFixed(1)} fps at 854x480 (matcher only, excl. frame capture)`,
    );
    expect(tracked).toBeGreaterThanOrEqual(20);
    expect(fps).toBeGreaterThan(15);
  });

  it('tracks a fast ball at 60 px/frame with Kinovea-like defaults', () => {
    const width = 854;
    const height = 480;
    const positions = Array.from({ length: 10 }, (_, i) => ({
      x: 80 + i * 60,
      y: 120 + i * 14,
    }));
    let state = createTracker(
      frame(width, height, 80, 120, 11),
      80, 120, DEFAULT_TEMPLATE_SIZE, { vx: 60, vy: 14 },
    ) as TrackerState;
    expect(DEFAULT_SEARCH_RADIUS).toBeGreaterThanOrEqual(100);
    let tracked = 0;
    for (let i = 1; i < positions.length; i++) {
      const pos = positions[i] as (typeof positions)[number];
      const step = stepTracker(state, frame(width, height, pos.x, pos.y, 11), {
        searchRadius: DEFAULT_SEARCH_RADIUS,
        threshold: 0.5,
      });
      state = step.state;
      if (step.status === 'tracked' || step.status === 'reacquired') tracked++;
      if (step.x !== null) expect(Math.abs(step.x - pos.x)).toBeLessThan(4);
    }
    expect(tracked).toBeGreaterThanOrEqual(8);
  });

  it('caps absurd initial velocity and ignores stale sample pairs', () => {
    const capped = initialVelocity(
      { time: 1 / 30, x: 0.9, y: 0.5 },
      { time: 0, x: 0.1, y: 0.5 },
      30, 854, 480, 1, 1,
    );
    expect(Math.hypot(capped.vx, capped.vy)).toBeLessThanOrEqual(0.09 * 854 + 1e-6);
    const stale = initialVelocity(
      { time: 10, x: 0.9, y: 0.5 },
      { time: 0, x: 0.1, y: 0.5 },
      30, 854, 480, 1, 1,
    );
    expect(stale).toEqual({ vx: 0, vy: 0 });
  });

  it('seed self-similarity is high on the ball and bounded by 1', () => {
    const f = frame(854, 480, 300, 200, 11);
    const state = createTracker(f, 300, 200, DEFAULT_TEMPLATE_SIZE) as TrackerState;
    const sim = seedSelfSimilarity(state, f);
    expect(sim).toBeGreaterThan(0.6);
    expect(sim).toBeLessThanOrEqual(1);
  });

  it('plans seed passes covering the interval from a seed at B', () => {
    // Maintainer case: seed clicked at the interval end.
    expect(planSeedPasses(52.033, { start: 51.467, end: 52.033 }, 1)).toEqual([-1]);
    expect(planSeedPasses(51.467, { start: 51.467, end: 52.033 }, 1)).toEqual([1]);
    expect(planSeedPasses(51.75, { start: 51.467, end: 52.033 }, 1)).toEqual([1, -1]);
    expect(planSeedPasses(51.75, null, -1)).toEqual([-1]);
  });

  it('does not teleport to an identical distractor at player feet', () => {
    // Maintainer case: seed above the net, ball visible top-centre,
    // trajectory dove diagonally to player 13's feet. Fast ball with
    // an identical disc far below-left must never win the match.
    const width = 854;
    const height = 480;
    const feet = { x: 300, y: 420, r: 13 };
    let state = createTracker(
      frame(width, height, 430, 130, 6, false, feet), 430, 130, DEFAULT_TEMPLATE_SIZE,
      { vx: -14, vy: -6 },
    ) as TrackerState;
    let tracked = 0;
    for (let i = 1; i <= 12; i++) {
      const x = 430 - i * 14;
      const y = 130 - i * 6 + 0.35 * i * i;
      const step = stepTracker(state, frame(width, height, x, y, 6, false, feet), {
        searchRadius: DEFAULT_SEARCH_RADIUS,
        threshold: 0.5,
        gravity: 0.7,
      });
      state = step.state;
      if (step.status === 'tracked' || step.status === 'reacquired') tracked++;
      if (step.x !== null && step.y !== null) {
        expect(Math.hypot(step.x - x, step.y - y)).toBeLessThan(6);
        expect(Math.hypot(step.x - feet.x, step.y - feet.y)).toBeGreaterThan(120);
      }
    }
    expect(tracked).toBeGreaterThanOrEqual(10);
  });

  it('reports gate rejection and the effective re-acquisition threshold', () => {
    // Ball vanishes; only the far distractor remains. No teleport:
    // lost steps, gate/score honesty, stricter effective threshold.
    const width = 854;
    const height = 480;
    const feet = { x: 300, y: 420, r: 13 };
    let state = createTracker(
      frame(width, height, 430, 130, 6, false, feet), 430, 130, DEFAULT_TEMPLATE_SIZE,
      { vx: -14, vy: -6 },
    ) as TrackerState;
    let sawGateOrScore = false;
    for (let i = 1; i <= 4; i++) {
      const step = stepTracker(
        state,
        frame(width, height, -100, -100, 6, false, feet),
        { searchRadius: DEFAULT_SEARCH_RADIUS, threshold: 0.5 },
      );
      state = step.state;
      expect(step.x).toBeNull();
      if (step.rejectedBy !== null) sawGateOrScore = true;
      if (i > 1) expect(step.effectiveThreshold).toBeCloseTo(0.62);
    }
    expect(sawGateOrScore).toBe(true);
  });

  it('adaptive ladder shrinks template and threshold only downward', () => {
    expect(adaptiveAttempts(21, 0.5)).toEqual([
      { templateSize: 21, threshold: 0.5 },
      { templateSize: 13, threshold: 0.38 },
      { templateSize: 9, threshold: 0.32 },
    ]);
    expect(adaptiveAttempts(9, 0.5)).toEqual([{ templateSize: 9, threshold: 0.5 }]);
  });

  it('tracks a small ball with the adaptive small template', () => {
    // ~10 px ball (r=5) at native 854x480, fast horizontal flight.
    let state = createTracker(frame(854, 480, 200, 150, 5), 200, 150, 13) as TrackerState;
    let tracked = 0;
    for (let i = 1; i <= 10; i++) {
      const x = 200 + i * 18;
      const y = 150 - i * 4;
      const step = stepTracker(state, frame(854, 480, x, y, 5), {
        searchRadius: DEFAULT_SEARCH_RADIUS,
        threshold: 0.38,
      });
      state = step.state;
      if (step.status === 'tracked' || step.status === 'reacquired') tracked++;
      if (step.x !== null) expect(Math.abs(step.x - x)).toBeLessThan(5);
    }
    expect(tracked).toBeGreaterThanOrEqual(8);
  });
});
