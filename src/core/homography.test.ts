// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  applyHomography,
  computeHomography,
  invertHomography,
  reprojectionError,
  type Correspondence,
  type Homography,
  type Point,
} from './homography';

/** Synthetic broadcast view: plane corners seen in perspective. */
const IMAGE_CORNERS: Point[] = [
  { x: 0.18, y: 0.38 }, // (0,0) far-left
  { x: 0.82, y: 0.38 }, // (18,0) far-right
  { x: 0.97, y: 0.92 }, // (18,9) near-right
  { x: 0.03, y: 0.92 }, // (0,9) near-left
];
const PLANE_CORNERS: Point[] = [
  { x: 0, y: 0 },
  { x: 18, y: 0 },
  { x: 18, y: 9 },
  { x: 0, y: 9 },
];

function cornerPairs(): Correspondence[] {
  return IMAGE_CORNERS.map((from, i) => ({ from, to: PLANE_CORNERS[i] as Point }));
}

describe('computeHomography', () => {
  it('maps the four plane corners exactly', () => {
    const h = computeHomography(cornerPairs());
    expect(h).not.toBeNull();
    IMAGE_CORNERS.forEach((image, i) => {
      const plane = applyHomography(h as Homography, image);
      expect(plane?.x).toBeCloseTo((PLANE_CORNERS[i] as Point).x, 6);
      expect(plane?.y).toBeCloseTo((PLANE_CORNERS[i] as Point).y, 6);
    });
  });

  it('maps the plane center to the image center of the trapezoid', () => {
    const h = computeHomography(cornerPairs()) as Homography;
    const inverse = invertHomography(h) as Homography;
    const centerImage = applyHomography(inverse, { x: 9, y: 4.5 });
    expect(centerImage?.x).toBeCloseTo(0.5, 6);
    // Perspective: center sits closer to the far side than mid-height.
    expect(centerImage?.y).toBeGreaterThan(0.38);
    expect(centerImage?.y).toBeLessThan(0.65);
    const back = applyHomography(h, centerImage as Point);
    expect(back?.x).toBeCloseTo(9, 6);
    expect(back?.y).toBeCloseTo(4.5, 6);
  });

  it('round-trips arbitrary points through the inverse', () => {
    const h = computeHomography(cornerPairs()) as Homography;
    const inverse = invertHomography(h) as Homography;
    for (const plane of [{ x: 3, y: 2 }, { x: 6, y: 9 }, { x: 15.5, y: 0.5 }]) {
      const image = applyHomography(inverse, plane) as Point;
      const back = applyHomography(h, image);
      expect(back?.x).toBeCloseTo(plane.x, 6);
      expect(back?.y).toBeCloseTo(plane.y, 6);
    }
  });

  it('least-squares fits extra points and reports small error', () => {
    const h0 = computeHomography(cornerPairs()) as Homography;
    const inverse = invertHomography(h0) as Homography;
    const extras: Point[] = [
      { x: 6, y: 0 }, { x: 6, y: 9 }, { x: 12, y: 0 }, { x: 12, y: 9 },
    ];
    const pairs = [
      ...cornerPairs(),
      ...extras.map((plane) => ({
        from: applyHomography(inverse, plane) as Point,
        to: plane,
      })),
    ];
    const h = computeHomography(pairs) as Homography;
    const error = reprojectionError(h, pairs);
    expect(error?.count).toBe(8);
    expect(error?.rms).toBeLessThan(1e-6);
    // A noisy extra point increases but does not break the fit.
    const noisy = pairs.map((p, i) =>
      i === 4 ? { ...p, from: { x: p.from.x + 0.01, y: p.from.y } } : p,
    );
    const hNoisy = computeHomography(noisy) as Homography;
    const noisyError = reprojectionError(hNoisy, noisy);
    expect(noisyError?.rms).toBeGreaterThan(0.01);
    expect(noisyError?.rms).toBeLessThan(0.5);
  });

  it('rejects degenerate input', () => {
    expect(computeHomography(cornerPairs().slice(0, 3))).toBeNull();
    const duplicated = cornerPairs();
    duplicated[3] = { ...(duplicated[0] as Correspondence) };
    expect(computeHomography(duplicated)).toBeNull();
    const collinear: Correspondence[] = [0, 1, 2, 3].map((i) => ({
      from: { x: i * 0.2, y: i * 0.2 },
      to: PLANE_CORNERS[i] as Point,
    }));
    expect(computeHomography(collinear)).toBeNull();
    const nan = cornerPairs();
    nan[0] = { from: { x: Number.NaN, y: 0 }, to: PLANE_CORNERS[0] as Point };
    expect(computeHomography(nan)).toBeNull();
  });
});

