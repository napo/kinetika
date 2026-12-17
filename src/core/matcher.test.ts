// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  extractTemplate,
  matchTemplate,
  rgbaToGray,
  type GrayImage,
} from './matcher';

/** Deterministic pseudo-noise so tests are stable. */
function noise(seed: number): number {
  const value = Math.sin(seed * 127.1) * 43758.5453;
  return (value - Math.floor(value)) * 24 - 12;
}

/** Gray frame with a bright textured square centered at (cx, cy). */
function frameWithSquare(
  width: number,
  height: number,
  cx: number,
  cy: number,
  size = 14,
): GrayImage {
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[y * width + x] = 60 + noise(y * width + x);
    }
  }
  const half = Math.floor(size / 2);
  for (let y = cy - half; y < cy - half + size; y++) {
    for (let x = cx - half; x < cx - half + size; x++) {
      // Textured patch: gradient + checker so NCC has structure to lock on.
      data[y * width + x] =
        150 + (x - cx) * 4 + ((x + y) % 2 === 0 ? 25 : -25) + noise(x * 31 + y * 17);
    }
  }
  return { width, height, data };
}

describe('template matcher', () => {
  it('converts RGBA to grayscale', () => {
    const gray = rgbaToGray(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1);
    expect(gray.data[0]).toBeCloseTo(76.245, 2);
  });

  it('rejects flat or out-of-bounds templates', () => {
    const flat: GrayImage = {
      width: 20, height: 20, data: new Float32Array(400).fill(128),
    };
    expect(extractTemplate(flat, 10, 10, 11)).toBeNull();
    const frame = frameWithSquare(80, 60, 40, 30);
    expect(extractTemplate(frame, 2, 2, 21)).toBeNull();
  });

  it('tracks a moving square across frames', () => {
    const width = 160;
    const height = 120;
    let cx = 40;
    let cy = 60;
    const first = frameWithSquare(width, height, cx, cy);
    const template = extractTemplate(first, cx, cy, 21);
    expect(template).not.toBeNull();
    // Move +3 px/frame in x, -1 in y; search around the prediction.
    for (let frame = 1; frame <= 8; frame++) {
      const predictedX = cx + 3;
      const predictedY = cy - 1;
      const image = frameWithSquare(width, height, predictedX, predictedY);
      const match = matchTemplate(
        image, template as NonNullable<typeof template>, predictedX, predictedY, 10,
      );
      expect(match).not.toBeNull();
      expect(Math.abs((match?.x ?? 0) - predictedX)).toBeLessThanOrEqual(1);
      expect(Math.abs((match?.y ?? 0) - predictedY)).toBeLessThanOrEqual(1);
      expect(match?.score ?? 0).toBeGreaterThan(0.8);
      cx = Math.round(match?.x ?? predictedX);
      cy = Math.round(match?.y ?? predictedY);
    }
  });

  it('scores low when the target disappears (lost track)', () => {
    const width = 160;
    const height = 120;
    const first = frameWithSquare(width, height, 80, 60);
    const template = extractTemplate(first, 80, 60, 21);
    const empty: GrayImage = {
      width,
      height,
      data: Float32Array.from({ length: width * height }, (_, i) => 60 + noise(i)),
    };
    const match = matchTemplate(
      empty, template as NonNullable<typeof template>, 80, 60, 12,
    );
    expect(match?.score ?? 1).toBeLessThan(0.5);
  });
});
