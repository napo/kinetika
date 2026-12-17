// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { detectionStride, isPerformanceMode, proxySize, recommendProxy } from './performance';

describe('performance mode', () => {
  it('recognizes auto and cpu only', () => {
    expect(isPerformanceMode('auto')).toBe(true);
    expect(isPerformanceMode('cpu')).toBe(true);
    expect(isPerformanceMode('gpu')).toBe(false);
  });
});

describe('proxy recommendation (CPU-first)', () => {
  it('plays 1080p and below directly', () => {
    expect(recommendProxy(1920, 1080, 600)).toBe(false);
    expect(recommendProxy(1280, 720, 600)).toBe(false);
  });
  it('recommends a proxy above 1080p', () => {
    expect(recommendProxy(3840, 2160, 600)).toBe(true);
    expect(recommendProxy(2560, 1440, 600)).toBe(true);
  });
  it('recommends a proxy for very long HD clips', () => {
    expect(recommendProxy(1920, 1080, 3600)).toBe(true);
  });
  it('handles unknown size', () => {
    expect(recommendProxy(0, 0, 600)).toBe(false);
  });
  it('caps the proxy long side with even dimensions', () => {
    expect(proxySize(3840, 2160)).toEqual({ width: 1280, height: 720 });
    expect(proxySize(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(proxySize(720, 1280)).toEqual({ width: 720, height: 1280 });
  });
});

describe('detection stride', () => {
  it('limits CPU inference to about 10 fps of video', () => {
    expect(detectionStride(30, 'cpu')).toBe(3);
    expect(detectionStride(60, 'cpu')).toBe(6);
    expect(detectionStride(25, 'cpu')).toBe(3);
  });
  it('uses every frame in auto mode', () => {
    expect(detectionStride(30, 'auto')).toBe(1);
  });
});
