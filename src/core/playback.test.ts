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
  parseTimeInput,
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

describe('parseTimeInput', () => {
  it('parses plain seconds, comma decimal included', () => {
    expect(parseTimeInput('290')).toBe(290);
    expect(parseTimeInput('290.5')).toBe(290.5);
    expect(parseTimeInput('290,5')).toBe(290.5);
    expect(parseTimeInput(' 12 ')).toBe(12);
  });
  it('parses mm:ss.mmm and hh:mm:ss.mmm', () => {
    expect(parseTimeInput('4:50')).toBe(290);
    expect(parseTimeInput('04:50.000')).toBe(290);
    expect(parseTimeInput('4:50,5')).toBe(290.5);
    expect(parseTimeInput('1:04:50.250')).toBeCloseTo(3890.25);
    expect(parseTimeInput('90:00')).toBe(5400);
  });
  it('parses unit suffixes', () => {
    expect(parseTimeInput('4m50s')).toBe(290);
    expect(parseTimeInput('50s')).toBe(50);
    expect(parseTimeInput('1h2m3s')).toBe(3723);
  });
  it('rejects invalid values', () => {
    for (const bad of ['', 'abc', '-5', '4:75', '1:2:3:4', '4:', ':50', '4.5:50', '1:99:00']) {
      expect(parseTimeInput(bad)).toBeNull();
    }
  });
  it('round-trips formatTimecode', () => {
    expect(parseTimeInput(formatTimecode(3723.042))).toBeCloseTo(3723.042);
  });
});
