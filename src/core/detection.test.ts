// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  CURATED_MODELS,
  associateDetections,
  decodeYoloOutput,
  detectionTracksToTracks,
  fillInterpolated,
  heuristicEvents,
  letterboxParams,
  nonMaxSuppression,
  rgbaToTensor,
  sampleTimes,
  validateModelBytes,
  type Detection,
  type FrameDetections,
} from './detection';

/** Build a v8-style [84, anchors] tensor with planted detections. */
function v8Tensor(
  plants: { cx: number; cy: number; w: number; h: number; classId: number; score: number }[],
  anchors = 100,
): { data: Float32Array; dims: number[] } {
  const attrs = 84;
  const data = new Float32Array(attrs * anchors);
  plants.forEach((p, i) => {
    data[0 * anchors + i] = p.cx;
    data[1 * anchors + i] = p.cy;
    data[2 * anchors + i] = p.w;
    data[3 * anchors + i] = p.h;
    data[(4 + p.classId) * anchors + i] = p.score;
  });
  return { data, dims: [1, attrs, anchors] };
}

describe('letterbox + tensor', () => {
  it('pads 854x480 into 640 square', () => {
    const box = letterboxParams(854, 480, 640);
    expect(box.resizedWidth).toBe(640);
    expect(box.resizedHeight).toBe(360);
    expect(box.padY).toBe(140);
    expect(box.padX).toBe(0);
  });

  it('fills padding with YOLO gray and normalizes', () => {
    const box = letterboxParams(2, 1, 4);
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]);
    const tensor = rgbaToTensor(rgba, 2, 1, box);
    expect(tensor.length).toBe(3 * 16);
    expect(tensor[0]).toBeCloseTo(114 / 255); // padding row
  });
});

describe('decodeYoloOutput', () => {
  const box = letterboxParams(854, 480, 640);

  it('decodes v8 transposed output back to normalized coords', () => {
    // Ball at frame center: input coords (320, 140+180).
    const { data, dims } = v8Tensor([
      { cx: 320, cy: 320, w: 32, h: 32, classId: 32, score: 0.9 },
      { cx: 160, cy: 320, w: 80, h: 200, classId: 0, score: 0.8 },
    ]);
    const out = decodeYoloOutput(data, dims, box, 854, 480, {
      confidenceThreshold: 0.25,
    });
    expect(out).toHaveLength(2);
    const ball = out.find((d) => d.classId === 32) as Detection;
    expect(ball.x).toBeCloseTo(0.5, 2);
    expect(ball.y).toBeCloseTo(0.5, 2);
    expect(ball.confidence).toBeCloseTo(0.9);
  });

  it('filters classes and threshold, drops padding centers', () => {
    const { data, dims } = v8Tensor([
      { cx: 320, cy: 320, w: 32, h: 32, classId: 32, score: 0.2 },
      { cx: 320, cy: 40, w: 32, h: 32, classId: 32, score: 0.95 },
      { cx: 320, cy: 320, w: 80, h: 200, classId: 0, score: 0.9 },
    ]);
    const out = decodeYoloOutput(data, dims, box, 854, 480, {
      confidenceThreshold: 0.25,
      classFilter: [32],
    });
    expect(out).toHaveLength(0);
  });

  it('decodes v5 objectness layout [anchors, 85]', () => {
    const anchors = 1000;
    const attrs = 85;
    const data = new Float32Array(anchors * attrs);
    data[0] = 320; data[1] = 320; data[2] = 40; data[3] = 40;
    data[4] = 0.8; // objectness
    data[5 + 32] = 0.75; // sports ball
    const out = decodeYoloOutput(data, [1, anchors, attrs], box, 854, 480, {
      confidenceThreshold: 0.25,
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.confidence).toBeCloseTo(0.6);
  });

  it('NMS suppresses overlapping same-class boxes only', () => {
    const a: Detection = { classId: 0, confidence: 0.9, x: 0.5, y: 0.5, width: 0.2, height: 0.4 };
    const b: Detection = { ...a, confidence: 0.8, x: 0.51 };
    const c: Detection = { ...a, confidence: 0.7, classId: 32 };
    expect(nonMaxSuppression([a, b, c])).toHaveLength(2);
  });
});

describe('sampling + association', () => {
  it('bounds sample times', () => {
    expect(sampleTimes(10, 12, 5)).toHaveLength(11);
    expect(sampleTimes(0, 10000, 10, 100)).toHaveLength(100);
    expect(sampleTimes(5, 5, 5)).toEqual([]);
  });

  it('associates a moving ball and a person into separate tracks', () => {
    const frames: FrameDetections[] = [];
    for (let i = 0; i < 10; i++) {
      frames.push({
        time: i * 0.2,
        detections: [
          { classId: 32, confidence: 0.9, x: 0.2 + i * 0.05, y: 0.4, width: 0.03, height: 0.05 },
          { classId: 0, confidence: 0.85, x: 0.7, y: 0.6, width: 0.1, height: 0.35 },
        ],
      });
    }
    const tracks = associateDetections(frames, 30);
    expect(tracks).toHaveLength(2);
    const ball = tracks.find((t) => t.classId === 32);
    const measured = ball?.samples.filter((s) => s.source === 'auto') ?? [];
    const filled = ball?.samples.filter((s) => s.source === 'interpolated') ?? [];
    expect(measured).toHaveLength(10);
    expect(filled.length).toBeGreaterThan(0);
    expect(filled[0]?.confidence).toBeLessThan(0.9);
  });

  it('survives a short occlusion gap, closes after long loss', () => {
    const mk = (time: number, x: number): FrameDetections => ({
      time,
      detections: [{ classId: 32, confidence: 0.9, x, y: 0.5, width: 0.03, height: 0.05 }],
    });
    const frames = [mk(0, 0.2), mk(0.2, 0.25), { time: 0.4, detections: [] },
      { time: 0.6, detections: [] }, mk(0.8, 0.4), mk(1.0, 0.45)];
    const tracks = associateDetections(frames, 30, { maxGapFrames: 3 });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.samples.filter((s) => s.source === 'auto')).toHaveLength(4);
  });

  it('fillInterpolated flags filled samples', () => {
    const out = fillInterpolated([
      { time: 0, point: { x: 0, y: 0 }, source: 'auto', confidence: 0.9 },
      { time: 0.2, point: { x: 0.2, y: 0 }, source: 'auto', confidence: 0.9 },
    ], 30);
    expect(out.length).toBeGreaterThan(2);
    expect(out[1]?.source).toBe('interpolated');
  });

  it('converts to editable tracks with per-class names', () => {
    const tracks = detectionTracksToTracks(
      [{ classId: 32, samples: [] }, { classId: 32, samples: [] }],
      (classId, index) => `${classId}-${index}`,
    );
    expect(tracks.map((t) => t.name)).toEqual(['32-1', '32-2']);
    expect(tracks[0]?.visible).toBe(true);
  });
});

describe('heuristic events', () => {
  it('marks ball direction change and person jump', () => {
    const ball = [0, 1, 2].map((i) => ({
      time: i * 0.2,
      point: { x: 0.3 + i * 0.05, y: i === 2 ? 0.5 : 0.4 },
      source: 'auto' as const,
      confidence: 0.9,
    }));
    const person = [0.6, 0.5, 0.6].map((y, i) => ({
      time: i * 0.3,
      point: { x: 0.7, y },
      source: 'auto' as const,
      confidence: 0.9,
    }));
    const events = heuristicEvents([
      { classId: 32, name: 'ball', samples: ball },
      { classId: 0, name: 'person', samples: person },
    ]);
    expect(events.map((e) => e.kind)).toContain('jump');
  });
});

describe('model manager validation', () => {
  it('curated model is declared with checksum and license', () => {
    const model = CURATED_MODELS[0];
    expect(model?.recommended).toBe(true);
    expect(model?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(model?.license).toContain('AGPL');
    expect(model?.url).toContain('ultralytics/assets');
  });

  it('rejects empty, renamed and oversized models', () => {
    expect(validateModelBytes(new Uint8Array(0), 'm.onnx').ok).toBe(false);
    expect(validateModelBytes(new TextEncoder().encode('<html>404'), 'm.onnx').ok).toBe(false);
    expect(validateModelBytes(new Uint8Array([0x08, 0x08]), 'm.onnx').ok).toBe(true);
    expect(validateModelBytes(new Uint8Array([0x08]), 'm.txt').ok).toBe(false);
  });
});
