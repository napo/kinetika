// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { cacheKey, formatFileSize, formatFps, parseFrameRate, proxyDecision } from './engine';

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
