// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  CURATED_MODELS,
  associateDetections,
  classifyDownloadError,
  decodeYoloOutput,
  detectionTracksToTracks,
  downloadFallbackAction,
  fillInterpolated,
  heuristicEvents,
  letterboxParams,
  nonMaxSuppression,
  rgbaToTensor,
  offsetTileDetections,
  sampleTimes,
  summarizeDetections,
  tileRects,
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

describe('model download error classification', () => {
  it('classifies CORS/network, HTTP status and checksum distinctly', () => {
    expect(classifyDownloadError(new Error('download_cors_or_network')).code)
      .toBe('download_cors_or_network');
    expect(classifyDownloadError(new TypeError('Failed to fetch')).code)
      .toBe('download_cors_or_network');
    expect(classifyDownloadError(new Error('download_http:404')))
      .toEqual({ code: 'download_http', httpStatus: 404 });
    expect(classifyDownloadError(new Error('model_checksum')).code)
      .toBe('model_checksum');
    expect(classifyDownloadError(new Error('model_not-onnx')).code)
      .toBe('model_not-onnx');
    expect(classifyDownloadError(new Error(
      'error loading dynamically imported module: http://localhost:5173/node_modules/.vite/deps/onnxruntime-web.js',
    )).code).toBe('module_load');
    expect(classifyDownloadError(new Error('boom')).code)
      .toBe('download_unknown');
  });

  it('guides web CORS failures to manual download, desktop to retry', () => {
    expect(downloadFallbackAction('download_cors_or_network', false))
      .toBe('guided-manual');
    expect(downloadFallbackAction('download_cors_or_network', true))
      .toBe('retry');
    expect(downloadFallbackAction('download_http', false)).toBe('retry');
    expect(downloadFallbackAction('model_checksum', false)).toBe('none');
  });
});

describe('detection diagnostics and tiling', () => {
  it('reports per-class counts and max confidence (COCO ball = 32)', () => {
    const frames: FrameDetections[] = [
      { time: 0, detections: [
        { classId: 0, confidence: 0.9, x: 0.5, y: 0.5, width: 0.1, height: 0.3 },
        { classId: 0, confidence: 0.7, x: 0.2, y: 0.5, width: 0.1, height: 0.3 },
      ]},
      { time: 0.1, detections: [
        { classId: 32, confidence: 0.31, x: 0.6, y: 0.3, width: 0.02, height: 0.03 },
      ]},
    ];
    const summary = summarizeDetections(frames, [0, 32]);
    expect(summary[0]).toEqual({ classId: 0, count: 2, maxConfidence: 0.9, maxSimultaneous: 2 });
    expect(summary[1]).toEqual({ classId: 32, count: 1, maxConfidence: 0.31, maxSimultaneous: 1 });
    // Zero-ball case drives the retry hint in the UI.
    expect(summarizeDetections(frames.slice(0, 1), [32])[0]?.count).toBe(0);
  });

  it('tiles overlap and map a small ball back to frame coordinates', () => {
    const tiles = tileRects(854, 480);
    expect(tiles).toHaveLength(4);
    expect(tiles[0]?.width).toBeGreaterThan(854 / 2);
    const ball = { classId: 32, confidence: 0.4, x: 0.5, y: 0.5, width: 0.04, height: 0.06 };
    const mapped = offsetTileDetections([ball], tiles[3]!, 854, 480);
    expect(mapped[0]?.x).toBeGreaterThan(0.5);
    expect(mapped[0]?.y).toBeGreaterThan(0.5);
    expect(mapped[0]?.width).toBeLessThan(ball.width);
  });
});

describe('association sanity', () => {
  const person = (x: number, y: number) => ({
    classId: 0, confidence: 0.9, x, y, width: 0.08, height: 0.3,
  });

  it('rejects implausible person jumps instead of diagonal links', () => {
    // Two people far apart alternating detections: no track may
    // teleport across the frame between samples.
    const frames: FrameDetections[] = [0, 0.125, 0.25, 0.375].map((time, i) => ({
      time,
      detections: [person(i % 2 === 0 ? 0.15 : 0.85, 0.5)],
    }));
    const tracks = associateDetections(frames, 30, { minSamples: 2 });
    for (const track of tracks) {
      const xs = track.samples.filter((s) => s.source === 'auto').map((s) => s.point.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.2);
    }
  });

  it('keeps identities through a crossing and merges fragments', () => {
    const frames: FrameDetections[] = [];
    for (let i = 0; i < 8; i++) {
      const t = i * 0.125;
      const detections = [person(0.3 + i * 0.03, 0.5), person(0.7 - i * 0.03, 0.52)];
      // Person A occluded for two samples mid-way.
      frames.push({ time: t, detections: i === 3 || i === 4 ? [detections[1]!] : detections });
    }
    const tracks = associateDetections(frames, 30, { minSamples: 3 });
    expect(tracks).toHaveLength(2);
    const measured = tracks.map((tr) => tr.samples.filter((s) => s.source === 'auto').length);
    expect(Math.min(...measured)).toBeGreaterThanOrEqual(6);
  });

  it('tracks a small fast ball (12px at 854px) across samples', () => {
    const frames: FrameDetections[] = [];
    for (let i = 0; i < 6; i++) {
      frames.push({
        time: i * 0.125,
        detections: [{
          classId: 32, confidence: 0.35,
          x: 0.2 + i * 0.09, y: 0.3 - i * 0.02,
          width: 12 / 854, height: 12 / 480,
        }],
      });
    }
    const tracks = associateDetections(frames, 30, { minSamples: 3 });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.classId).toBe(32);
    expect(tracks[0]?.samples.filter((s) => s.source === 'auto')).toHaveLength(6);
  });

  it('minSamples hides 1-2 sample fragments', () => {
    const frames: FrameDetections[] = [
      { time: 0, detections: [person(0.5, 0.5)] },
      { time: 0.125, detections: [person(0.51, 0.5)] },
    ];
    expect(associateDetections(frames, 30, { minSamples: 3 })).toHaveLength(0);
    // Persons always need >= 5 measured samples (fragment filter):
    // 19 tracks for 12 players was the maintainer's real result.
    expect(associateDetections(frames, 30, { minSamples: 2 })).toHaveLength(0);
  });

  it('dedupes simultaneous duplicate person tracks', () => {
    // Same person detected twice per frame (offset boxes), plus a
    // second real person: 3 detections/frame, 2 people.
    const frames: FrameDetections[] = [];
    for (let i = 0; i < 12; i++) {
      const t = i / 15;
      frames.push({
        time: t,
        detections: [
          person(0.3 + i * 0.01, 0.55),
          person(0.315 + i * 0.01, 0.56),
          person(0.75 - i * 0.008, 0.55),
        ],
      });
    }
    const tracks = associateDetections(frames, 30, { minSamples: 3 });
    expect(tracks).toHaveLength(2);
    const summary = summarizeDetections(frames, [0]);
    expect(summary[0]?.maxSimultaneous).toBe(3);
  });

  it('merges person fragments across a 1.2s occlusion gap', () => {
    const frames: FrameDetections[] = [];
    for (let i = 0; i < 8; i++) {
      frames.push({ time: i / 15, detections: [person(0.3 + i * 0.01, 0.55)] });
    }
    for (let i = 0; i < 8; i++) {
      frames.push({ time: 1.2 + i / 15, detections: [person(0.38 + i * 0.01, 0.55)] });
    }
    const tracks = associateDetections(frames, 30, { minSamples: 3 });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.samples.filter((x) => x.source === 'auto')).toHaveLength(16);
  });

  it('drops short stationary person fragments, keeps long ones', () => {
    const frames: FrameDetections[] = [];
    for (let i = 0; i < 6; i++) {
      frames.push({ time: i / 15, detections: [person(0.9, 0.4)] });
    }
    // 6 samples over 0.33s, no travel: bench noise.
    expect(associateDetections(frames, 30, { minSamples: 3 })).toHaveLength(0);
    const long: FrameDetections[] = [];
    for (let i = 0; i < 30; i++) {
      long.push({ time: i / 15, detections: [person(0.9, 0.4)] });
    }
    expect(associateDetections(long, 30, { minSamples: 3 })).toHaveLength(1);
  });
});

import { inferencePlan, shouldInfer } from './detection';
describe('inferencePlan', () => {
  it('exclusion-only YOLO is sparse, 640, untiled', () => {
    const plan = inferencePlan({ method: 'both', playerTracks: false, inputSize: 960, tiling: true });
    expect(plan).toEqual({ yoloStride: 3, inputSize: 640, tiling: false });
    expect([0,1,2,3,4,45].filter((i) => shouldInfer(plan, i, 46))).toEqual([0,3,45]);
  });
  it('player tracks keep full inference', () => {
    expect(inferencePlan({ method: 'both', playerTracks: true, inputSize: 960, tiling: true }))
      .toEqual({ yoloStride: 1, inputSize: 960, tiling: true });
  });
});
