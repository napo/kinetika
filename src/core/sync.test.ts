// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  clampedTimeBForA,
  commonRange,
  frameAForFrameB,
  frameBForFrameA,
  normalizeSync,
  playbackRateB,
  shiftAnchorBFrames,
  swappedSync,
  timeAForB,
  timeBForA,
  type SyncModel,
} from './sync';

describe('sync model', () => {
  it('maps equal-fps realtime videos through the anchor offset', () => {
    const sync: SyncModel = { anchorA: 10, anchorB: 4, rateRatio: 1 };
    expect(timeBForA(sync, 10)).toBe(4);
    expect(timeBForA(sync, 12.5)).toBe(6.5);
    expect(timeAForB(sync, 6.5)).toBe(12.5);
    expect(frameBForFrameA(sync, 375, 30, 30, 60)).toBe(195);
  });

  it('maps a 240 fps capture against a 30 fps one without drift', () => {
    // Same realtime action: anchors at 2 s in both, ratio 1.
    const sync: SyncModel = { anchorA: 2, anchorB: 2, rateRatio: 1 };
    // Stepping A one frame (1/30 s) advances B by exactly 8 frames.
    expect(frameBForFrameA(sync, 60, 30, 240, 10)).toBe(480);
    expect(frameBForFrameA(sync, 61, 30, 240, 10)).toBe(488);
    expect(frameBForFrameA(sync, 90, 30, 240, 10)).toBe(720);
    // And back: B frame 488 is inside A frame 61.
    expect(frameAForFrameB(sync, 488, 240, 30, 10)).toBe(61);
  });

  it('applies the rate ratio for slow-motion captures', () => {
    // B stored 8x slower: 1 s of action is 8 s of B video.
    const sync: SyncModel = { anchorA: 5, anchorB: 16, rateRatio: 8 };
    expect(timeBForA(sync, 6)).toBe(24);
    expect(timeAForB(sync, 24)).toBe(6);
    expect(playbackRateB(sync, 0.5)).toBe(4);
    expect(playbackRateB(sync, 1)).toBe(8);
  });

  it('clamps mapped times at both ends', () => {
    const sync: SyncModel = { anchorA: 10, anchorB: 4, rateRatio: 1 };
    expect(clampedTimeBForA(sync, 0, 60)).toBe(0);
    expect(clampedTimeBForA(sync, 1000, 60)).toBe(60);
    expect(clampedTimeBForA(sync, 12, 0)).toBe(0);
  });

  it('computes the common overlap range in A time', () => {
    const sync: SyncModel = { anchorA: 10, anchorB: 4, rateRatio: 1 };
    // B spans A-time [6, 66]; A spans [0, 30].
    expect(commonRange(sync, 30, 60)).toEqual({ start: 6, end: 30 });
    const disjoint: SyncModel = { anchorA: 0, anchorB: 100, rateRatio: 1 };
    expect(commonRange(disjoint, 30, 60)).toBeNull();
    expect(commonRange(sync, 0, 60)).toBeNull();
  });

  it('shifts the B anchor by whole frames and swaps roles', () => {
    const sync: SyncModel = { anchorA: 10, anchorB: 4, rateRatio: 2 };
    const shifted = shiftAnchorBFrames(sync, 3, 30);
    expect(shifted.anchorB).toBeCloseTo(4.1);
    expect(shiftAnchorBFrames(sync, -1000, 30).anchorB).toBe(0);
    const swapped = swappedSync(sync);
    expect(swapped).toEqual({ anchorA: 4, anchorB: 10, rateRatio: 0.5 });
    // Mapping is preserved under swap.
    expect(timeBForA(swapped, timeBForA(sync, 12))).toBeCloseTo(12);
  });

  it('normalizes invalid stored values', () => {
    expect(normalizeSync(null)).toEqual({ anchorA: 0, anchorB: 0, rateRatio: 1 });
    expect(normalizeSync({ anchorA: -1, anchorB: Number.NaN, rateRatio: 0 })).toEqual({
      anchorA: 0,
      anchorB: 0,
      rateRatio: 1,
    });
    expect(normalizeSync({ anchorA: 3, anchorB: 2, rateRatio: 4 })).toEqual({
      anchorA: 3,
      anchorB: 2,
      rateRatio: 4,
    });
  });
});
