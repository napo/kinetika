// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { DelayBuffer, pickRecordingMime, recordingFileName } from './capture';
import { parseCsvTrack, parseSrt } from './importers';
import { dominantFrequency } from './signal';
import {
  annotationOpacityAt,
  segmentReferenceAngles,
  stopwatchElapsed,
  type Annotation,
} from './annotations';

describe('delayed replay buffer', () => {
  it('returns the frame at now-delay and bounds memory', () => {
    const buffer = new DelayBuffer<number>(10, 1000);
    for (let t = 0; t <= 20; t += 0.5) buffer.push(t, t);
    expect(buffer.frameAt(20, 5)?.frame).toBe(15);
    expect(buffer.frameAt(20, 0)?.frame).toBe(20);
    expect(buffer.size).toBeLessThanOrEqual(23);
    const small = new DelayBuffer<number>(30, 5);
    for (let t = 0; t < 20; t += 1) small.push(t, t);
    expect(small.size).toBe(5);
  });
  it('is empty until the delay has filled', () => {
    const buffer = new DelayBuffer<number>(30, 100);
    buffer.push(100, 1);
    expect(buffer.frameAt(102, 5)).toBeNull();
  });
  it('negotiates recording mime and names files', () => {
    expect(pickRecordingMime((m) => m === 'video/mp4')).toBe('video/mp4');
    expect(pickRecordingMime(() => false)).toBeNull();
    expect(recordingFileName(new Date(2026, 11, 18, 14, 30, 5), 'video/webm'))
      .toBe('kinetika-capture-20261218-143005.webm');
  });
});

describe('CSV track import', () => {
  it('parses normalized coordinates with header', () => {
    const result = parseCsvTrack('time,x,y\n0,0.1,0.2\n0.5,0.3,0.4\n');
    expect(result.samples).toHaveLength(2);
    expect(result.samples[1]?.point).toEqual({ x: 0.3, y: 0.4 });
    expect(result.normalizedFromPixels).toBe(false);
  });
  it('normalizes pixel coordinates by frame size', () => {
    const result = parseCsvTrack('0;427;240\n1;854;480', { width: 854, height: 480 });
    expect(result.normalizedFromPixels).toBe(true);
    expect(result.samples[0]?.point.x).toBeCloseTo(0.5);
    expect(result.samples[1]?.point).toEqual({ x: 1, y: 1 });
  });
});

describe('SRT import', () => {
  it('parses cues with stripped tags', () => {
    const cues = parseSrt('1\n00:01:02,500 --> 00:01:04,000\n<i>Attack</i> now\n\n2\n00:01:10,000 --> 00:01:11,000\nBlock\n');
    expect(cues).toEqual([
      { time: 62.5, text: 'Attack now' },
      { time: 70, text: 'Block' },
    ]);
  });
});

describe('dominant frequency', () => {
  it('finds a 2 Hz cadence in a noisy series', () => {
    const times: number[] = [];
    const values: number[] = [];
    for (let i = 0; i <= 300; i += 1) {
      const t = i / 30;
      times.push(t);
      values.push(Math.sin(2 * Math.PI * 2 * t) + 0.1 * Math.sin(2 * Math.PI * 7 * t));
    }
    const result = dominantFrequency(times, values);
    expect(result?.hz).toBeGreaterThan(1.8);
    expect(result?.hz).toBeLessThan(2.2);
  });
  it('returns null for flat series', () => {
    const times = Array.from({ length: 100 }, (_, i) => i / 30);
    expect(dominantFrequency(times, times.map(() => 1))).toBeNull();
  });
});

describe('drawing fade, reference angles, stopwatch calibration', () => {
  const base: Annotation = {
    id: 'a', type: 'spotlight', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    time: 10, endTime: 20, color: '#fff', opacity: 0.8, fadeInSec: 2, fadeOutSec: 4,
  };
  it('fades in and out', () => {
    expect(annotationOpacityAt(base, 10)).toBe(0);
    expect(annotationOpacityAt(base, 11)).toBeCloseTo(0.4);
    expect(annotationOpacityAt(base, 15)).toBeCloseTo(0.8);
    expect(annotationOpacityAt(base, 18)).toBeCloseTo(0.4);
    expect(annotationOpacityAt(base, 21)).toBe(0);
  });
  it('measures angle to horizontal/vertical aspect-corrected', () => {
    const angles = segmentReferenceAngles({ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, 2);
    expect(angles.toHorizontal).toBeCloseTo(26.565, 2);
    expect(angles.toVertical).toBeCloseTo(63.435, 2);
  });
  it('applies stopwatch calibration factor', () => {
    const chrono: Annotation = {
      id: 'c', type: 'stopwatch', points: [{ x: 0, y: 0 }],
      time: 0, endTime: null, color: '#fff', stopwatchFactor: 0.5,
    };
    expect(stopwatchElapsed(chrono, 10)).toBe(5);
  });
});
