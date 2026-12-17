// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  clamp,
  formatDuration,
  formatRate,
  formatTimecode,
  frameToTime,
  isFps,
  loopJumpTarget,
  loopRange,
  stepFrameTime,
  timeToFrame,
  totalFrames,
} from './playback';

describe('clamp', () => {
  it('clamps inside the range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(99, 0, 10)).toBe(10);
  });
  it('treats NaN as the minimum', () => {
    expect(clamp(Number.NaN, 0, 10)).toBe(0);
  });
});

describe('frame math', () => {
  it('maps time to frame and back at 30 fps', () => {
    expect(timeToFrame(0, 30)).toBe(0);
    expect(timeToFrame(1, 30)).toBe(30);
    expect(timeToFrame(1.5, 30)).toBe(45);
    expect(frameToTime(45, 30)).toBe(1.5);
    expect(frameToTime(0, 30)).toBe(0);
  });
  it('handles invalid input', () => {
    expect(timeToFrame(-2, 30)).toBe(0);
    expect(timeToFrame(1, 0)).toBe(0);
    expect(frameToTime(-5, 30)).toBe(0);
  });
  it('counts total frames', () => {
    expect(totalFrames(5, 30)).toBe(150);
    expect(totalFrames(0, 30)).toBe(0);
    expect(totalFrames(Number.NaN, 30)).toBe(0);
  });
  it('recognizes supported fps values', () => {
    expect(isFps(25)).toBe(true);
    expect(isFps(60)).toBe(true);
    expect(isFps(24)).toBe(false);
  });
});

describe('stepFrameTime', () => {
  it('steps one frame forward and back on the grid', () => {
    expect(stepFrameTime(1, 1, 30, 10)).toBeCloseTo(31 / 30);
    expect(stepFrameTime(1, -1, 30, 10)).toBeCloseTo(29 / 30);
  });
  it('snaps to the grid when starting inside a frame', () => {
    // 1.01s is inside frame 30 at 30fps; +1 lands on frame 31 start
    expect(stepFrameTime(1.01, 1, 30, 10)).toBeCloseTo(31 / 30);
    expect(stepFrameTime(1.01, -1, 30, 10)).toBeCloseTo(29 / 30);
  });
  it('clamps at start and end', () => {
    expect(stepFrameTime(0, -1, 30, 10)).toBe(0);
    expect(stepFrameTime(10, 1, 30, 10)).toBe(10);
    expect(stepFrameTime(9.99, 10, 30, 10)).toBe(10);
  });
  it('supports multi-frame steps (shift = 10 frames)', () => {
    expect(stepFrameTime(0, 10, 50, 10)).toBeCloseTo(0.2);
  });
});

describe('formatting', () => {
  it('formats timecode with milliseconds', () => {
    expect(formatTimecode(0)).toBe('00:00:00.000');
    expect(formatTimecode(61.5)).toBe('00:01:01.500');
    expect(formatTimecode(3723.042)).toBe('01:02:03.042');
    expect(formatTimecode(-1)).toBe('00:00:00.000');
  });
  it('formats durations', () => {
    expect(formatDuration(83)).toBe('1:23');
    expect(formatDuration(3723)).toBe('1:02:03');
    expect(formatDuration(0)).toBe('0:00');
  });
  it('formats rates', () => {
    expect(formatRate(0.1)).toBe('0.1x');
    expect(formatRate(0.25)).toBe('0.25x');
    expect(formatRate(0.5)).toBe('0.5x');
    expect(formatRate(1)).toBe('1x');
    expect(formatRate(2)).toBe('2x');
  });
});

describe('A-B loop', () => {
  it('needs both points and a real segment', () => {
    expect(loopRange({ a: null, b: 5 })).toBeNull();
    expect(loopRange({ a: 5, b: 5 })).toBeNull();
    expect(loopRange({ a: 8, b: 2 })).toEqual({ start: 2, end: 8 });
  });
  it('jumps back to A when reaching B, only when enabled', () => {
    const loop = { a: 2, b: 8 };
    expect(loopJumpTarget(7.9, loop, true)).toBeNull();
    expect(loopJumpTarget(8, loop, true)).toBe(2);
    expect(loopJumpTarget(9, loop, true)).toBe(2);
    expect(loopJumpTarget(9, loop, false)).toBeNull();
  });
});
