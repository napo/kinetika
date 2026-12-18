// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  LINUX_CODEC_ADVICE,
  cacheKey,
  detectPlatform,
  estimateProxy,
  formatApproxDuration,
  formatFileSize,
  formatFps,
  parseFrameRate,
  proxyDecision,
  proxyProgressState,
} from './engine';

describe('frame rate parsing', () => {
  it('parses ffprobe rationals', () => {
    expect(parseFrameRate('30/1')).toBe(30);
    expect(parseFrameRate('30000/1001')).toBeCloseTo(29.97, 2);
    expect(parseFrameRate('25')).toBe(25);
  });
  it('rejects invalid rationals', () => {
    expect(parseFrameRate('0/0')).toBe(0);
    expect(parseFrameRate('')).toBe(0);
    expect(parseFrameRate('abc')).toBe(0);
  });
  it('formats fps for display', () => {
    expect(formatFps(29.970029)).toBe('29.97');
    expect(formatFps(30)).toBe('30');
    expect(formatFps(0)).toBe('?');
  });
});

describe('file size formatting', () => {
  it('uses binary units', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(682 * 1024)).toBe('682 KB');
    expect(formatFileSize(2.5 * 1024 ** 3)).toBe('2.5 GB');
    expect(formatFileSize(0)).toBe('?');
  });
});

describe('proxy decision (CPU-first)', () => {
  const base = { width: 1280, height: 720, durationSec: 600, fileSizeBytes: 100_000_000, codec: 'h264' };
  it('plays plain 720p/1080p H.264 directly', () => {
    expect(proxyDecision(base)).toEqual({ needed: false, reasons: [] });
    expect(proxyDecision({ ...base, width: 1920, height: 1080 }).needed).toBe(false);
  });
  it('suggests a proxy above 1080p', () => {
    expect(proxyDecision({ ...base, width: 3840, height: 2160 }).reasons).toContain('resolution');
  });
  it('suggests a proxy over 2 GiB', () => {
    expect(proxyDecision({ ...base, fileSizeBytes: 20 * 1024 ** 3 }).reasons).toContain('size');
  });
  it('suggests a proxy for webview-unfriendly codecs', () => {
    expect(proxyDecision({ ...base, codec: 'hevc' }).reasons).toContain('codec');
    expect(proxyDecision({ ...base, codec: 'prores' }).needed).toBe(true);
  });
  it('suggests a proxy for very long HD clips', () => {
    expect(
      proxyDecision({ ...base, width: 1920, height: 1080, durationSec: 3600 }).reasons,
    ).toContain('duration');
  });
});

describe('cache key', () => {
  it('is stable and parameter-sensitive', () => {
    expect(cacheKey(['/a/b.mp4', 123, 'proxy', 720])).toBe(
      cacheKey(['/a/b.mp4', 123, 'proxy', 720]),
    );
    expect(cacheKey(['/a/b.mp4', 123, 'proxy', 720])).not.toBe(
      cacheKey(['/a/b.mp4', 124, 'proxy', 720]),
    );
    expect(cacheKey(['x'])).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('proxy estimate and progress (phase 9b)', () => {
  it('caps fps at 30 in the estimate', () => {
    const estimate = estimateProxy(8000, 60);
    expect(estimate.frames).toBe(8000 * 30);
    expect(estimate.wallSec).toBeGreaterThan(1800);
    const quick = estimateProxy(8000, 60, 600);
    expect(quick.encodeSec).toBe(600);
    expect(quick.wallSec).toBeLessThan(estimate.wallSec / 10);
  });
  it('computes processed time and ETA from measured progress', () => {
    const state = proxyProgressState(25, 8000, 600);
    expect(state.processedSec).toBe(2000);
    expect(state.etaSec).toBe(1800);
    expect(proxyProgressState(0, 8000, 10).etaSec).toBeNull();
    expect(proxyProgressState(100, 8000, 10).etaSec).toBe(0);
  });
  it('formats approximate durations', () => {
    expect(formatApproxDuration(45)).toBe('45 s');
    expect(formatApproxDuration(720)).toBe('12 min');
    expect(formatApproxDuration(7500)).toBe('2 h 05 min');
  });
});

describe('platform detection for codec advice', () => {
  it('detects linux, windows and macos honestly', () => {
    expect(detectPlatform('Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(detectPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0)')).toBe('windows');
    expect(detectPlatform('MacIntel', 'Mozilla/5.0 (Macintosh)')).toBe('macos');
    expect(detectPlatform(null, null)).toBe('other');
  });
  it('ships install commands per distro family', () => {
    expect(LINUX_CODEC_ADVICE.map((a) => a.distro)).toEqual(['debian', 'fedora', 'arch']);
    for (const advice of LINUX_CODEC_ADVICE) {
      expect(advice.command).toContain('gst');
    }
  });
});
