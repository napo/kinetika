// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Keyframe } from './keyframes';
import {
  DEINTERLACE_FILTER,
  MAX_VIDEO_EXPORT_FRAMES,
  annotatedVideoFfmpegArgs,
  atempoChain,
  exportFrameAt,
  exportVideoSize,
  isInterlaced,
  planVideoExport,
  videoFilterChain,
} from './videoExport';

const KEYFRAMES: Keyframe[] = [
  { id: 'k2', time: 2.5, comment: 'takeoff' },
  { id: 'k1', time: 1, comment: 'approach' },
  { id: 'k3', time: 4, comment: 'landing' },
];

describe('planVideoExport range mode', () => {
  it('plays the range at source fps', () => {
    const plan = planVideoExport({
      mode: 'range', start: 1, end: 4, speed: 1,
      pauseOnKeyframes: false, keyframes: KEYFRAMES, sourceFps: 30,
    });
    expect(plan.outputFps).toBe(30);
    expect(plan.totalFrames).toBe(90);
    expect(plan.outputDuration).toBeCloseTo(3);
    expect(plan.hasHolds).toBe(false);
    expect(exportFrameAt(plan, 0)?.sourceTime).toBeCloseTo(1);
    expect(exportFrameAt(plan, 89)?.sourceTime).toBeCloseTo(1 + 89 / 30);
    expect(exportFrameAt(plan, 90)).toBeNull();
  });

  it('bakes slow motion and fast motion into frame times', () => {
    const slow = planVideoExport({
      mode: 'range', start: 0, end: 2, speed: 0.25,
      pauseOnKeyframes: false, keyframes: [], sourceFps: 30,
    });
    expect(slow.totalFrames).toBe(240);
    expect(exportFrameAt(slow, 120)?.sourceTime).toBeCloseTo(1);
    const fast = planVideoExport({
      mode: 'range', start: 0, end: 2, speed: 2,
      pauseOnKeyframes: false, keyframes: [], sourceFps: 30,
    });
    expect(fast.totalFrames).toBe(30);
    expect(exportFrameAt(fast, 15)?.sourceTime).toBeCloseTo(1);
  });

  it('caps output fps at 60 and defaults unknown fps to 30', () => {
    const plan = planVideoExport({
      mode: 'range', start: 0, end: 1, speed: 1,
      pauseOnKeyframes: false, keyframes: [], sourceFps: 240,
    });
    expect(plan.outputFps).toBe(60);
    expect(plan.totalFrames).toBe(60);
    const unknown = planVideoExport({
      mode: 'range', start: 0, end: 1, speed: 1,
      pauseOnKeyframes: false, keyframes: [], sourceFps: 0,
    });
    expect(unknown.outputFps).toBe(30);
  });

  it('freezes on keyframes strictly inside the range, with captions', () => {
    const plan = planVideoExport({
      mode: 'range', start: 1, end: 4, speed: 0.5,
      pauseOnKeyframes: true, pauseSeconds: 1.5,
      keyframes: KEYFRAMES, sourceFps: 30,
    });
    // Play 1->2.5 at 0.5x (90), hold 1.5 s (45), play 2.5->4 (90).
    // Keyframes at exactly start/end are skipped.
    expect(plan.shots.map((s) => s.kind)).toEqual(['play', 'hold', 'play']);
    expect(plan.totalFrames).toBe(225);
    expect(plan.hasHolds).toBe(true);
    const hold = exportFrameAt(plan, 100);
    expect(hold).toMatchObject({ sourceTime: 2.5, caption: 'takeoff', hold: true });
    expect(exportFrameAt(plan, 135)?.sourceTime).toBeCloseTo(2.5);
    expect(exportFrameAt(plan, 224)?.sourceTime).toBeCloseTo(2.5 + (89 / 30) * 0.5);
  });

  it('flags plans beyond the frame bound', () => {
    const plan = planVideoExport({
      mode: 'range', start: 0, end: 3600, speed: 1,
      pauseOnKeyframes: false, keyframes: [], sourceFps: 30,
    });
    expect(plan.totalFrames).toBeGreaterThan(MAX_VIDEO_EXPORT_FRAMES);
    expect(plan.tooLong).toBe(true);
  });
});

describe('planVideoExport slideshow mode', () => {
  it('holds each keyframe in time order', () => {
    const plan = planVideoExport({
      mode: 'slideshow', start: 0, end: 0, speed: 1,
      pauseOnKeyframes: false, slideSeconds: 2,
      keyframes: KEYFRAMES, sourceFps: 30,
    });
    expect(plan.totalFrames).toBe(180);
    expect(exportFrameAt(plan, 0)).toMatchObject({ sourceTime: 1, caption: 'approach' });
    expect(exportFrameAt(plan, 60)).toMatchObject({ sourceTime: 2.5, caption: 'takeoff' });
    expect(exportFrameAt(plan, 179)).toMatchObject({ sourceTime: 4, caption: 'landing' });
  });

  it('is empty without keyframes', () => {
    const plan = planVideoExport({
      mode: 'slideshow', start: 0, end: 5, speed: 1,
      pauseOnKeyframes: false, keyframes: [], sourceFps: 30,
    });
    expect(plan.totalFrames).toBe(0);
  });
});

describe('exportVideoSize', () => {
  it('never upscales and forces even dimensions', () => {
    expect(exportVideoSize(1280, 720, 1080)).toEqual({ width: 1280, height: 720 });
    expect(exportVideoSize(3840, 2160, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(exportVideoSize(3840, 2160, 720)).toEqual({ width: 1280, height: 720 });
    expect(exportVideoSize(1279, 719, 1080)).toEqual({ width: 1280, height: 720 });
    expect(exportVideoSize(0, 0, 720)).toEqual({ width: 1280, height: 720 });
  });
});

describe('ffmpeg argument building', () => {
  it('builds the stdin image2pipe encoder without audio', () => {
    const args = annotatedVideoFfmpegArgs({
      fps: 30, durationSec: 7.5, audioSource: null,
      audioStart: 1, audioEnd: 4, speed: 0.5, outputPath: '/tmp/out.mp4',
    });
    expect(args).toContain('image2pipe');
    expect(args).toContain('pipe:0');
    expect(args).toContain('libx264');
    expect(args).toContain('yuv420p');
    expect(args).toContain('+faststart');
    expect(args).not.toContain('1:a:0');
    expect(args[args.length - 1]).toBe('/tmp/out.mp4');
  });

  it('trims and tempo-adjusts audio from the original file', () => {
    const args = annotatedVideoFfmpegArgs({
      fps: 29.97, durationSec: 12, audioSource: '/videos/match.mp4',
      audioStart: 1, audioEnd: 4, speed: 0.25, outputPath: '/tmp/out.mp4',
    });
    const joined = args.join(' ');
    expect(joined).toContain('-ss 1.000 -to 4.000 -i /videos/match.mp4');
    expect(joined).toContain('-map 1:a:0');
    expect(joined).toContain('atempo=0.5,atempo=0.5,apad');
    expect(joined).toContain('-framerate 29.970');
  });

  it('chains atempo for extreme speeds only', () => {
    expect(atempoChain(1)).toBe('atempo=1.0');
    expect(atempoChain(0.5)).toBe('atempo=0.5');
    expect(atempoChain(0.25)).toBe('atempo=0.5,atempo=0.5');
    expect(atempoChain(2)).toBe('atempo=2.0');
  });
});

describe('deinterlace filter', () => {
  it('prepends yadif before scaling when enabled', () => {
    expect(videoFilterChain(false, 'scale=w=-2:h=720')).toBe('scale=w=-2:h=720');
    expect(videoFilterChain(true, 'scale=w=-2:h=720')).toBe(
      `${DEINTERLACE_FILTER},scale=w=-2:h=720`,
    );
    expect(DEINTERLACE_FILTER).toContain('yadif=mode=send_frame');
  });

  it('recognizes interlaced field orders', () => {
    expect(isInterlaced('tt')).toBe(true);
    expect(isInterlaced('bb')).toBe(true);
    expect(isInterlaced('tb')).toBe(true);
    expect(isInterlaced('bt')).toBe(true);
    expect(isInterlaced('progressive')).toBe(false);
    expect(isInterlaced('unknown')).toBe(false);
    expect(isInterlaced(null)).toBe(false);
  });
});
