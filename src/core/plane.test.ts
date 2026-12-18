// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  PLANE_PRESETS,
  calibrationTargets,
  isInsidePlane,
  planeGridLines,
  planeGridStep,
  planeLines,
  planePreset,
} from './plane';

describe('plane presets', () => {
  it('covers common sports surfaces plus custom', () => {
    const ids = PLANE_PRESETS.map((p) => p.id);
    expect(ids).toEqual([
      'volleyball', 'basketball', 'futsal', 'tennis-doubles', 'soccer', 'custom',
    ]);
    expect(planePreset('volleyball')).toMatchObject({ width: 18, height: 9 });
    expect(planePreset('basketball')).toMatchObject({ width: 28, height: 15 });
    expect(planePreset('tennis-doubles')).toMatchObject({ width: 23.77, height: 10.97 });
    expect(planePreset('soccer')).toMatchObject({ width: 105, height: 68 });
    expect(planePreset('unknown').id).toBe('custom');
  });

  it('draws the plane boundary (markings live in courts.ts)', () => {
    const lines = planeLines({ width: 18, height: 9 });
    expect(lines).toHaveLength(4);
    expect(lines.every((l) => l.kind === 'boundary')).toBe(true);
  });

  it('adapts grid step to plane size', () => {
    expect(planeGridStep({ width: 18, height: 9 })).toBe(1);
    expect(planeGridStep({ width: 40, height: 20 })).toBe(5);
    expect(planeGridStep({ width: 105, height: 68 })).toBe(10);
    expect(planeGridLines({ width: 18, height: 9 }).length).toBeGreaterThan(20);
  });
});

describe('calibration targets', () => {
  it('starts with the four corners, then edge extras', () => {
    const targets = calibrationTargets({ width: 28, height: 15 });
    expect(targets.slice(0, 4).every((t) => t.corner)).toBe(true);
    expect(targets[0]?.plane).toEqual({ x: 0, y: 0 });
    expect(targets[1]?.plane).toEqual({ x: 28, y: 0 });
    expect(targets[2]?.plane).toEqual({ x: 28, y: 15 });
    expect(targets[3]?.plane).toEqual({ x: 0, y: 15 });
    expect(targets.length).toBe(10);
    expect(targets[5]?.plane).toEqual({ x: 7, y: 15 });
  });

  it('checks inside/outside', () => {
    expect(isInsidePlane({ width: 18, height: 9 }, { x: 9, y: 4.5 })).toBe(true);
    expect(isInsidePlane({ width: 18, height: 9 }, { x: 19, y: 4.5 })).toBe(false);
  });
});

describe('plane orientation', () => {
  const spec = { width: 18, height: 9 };

  it('swaps width/height roles at 90/270 only', async () => {
    const { orientedPlaneSpec, nextOrientation } = await import('./plane');
    expect(orientedPlaneSpec(spec, 0)).toEqual({ width: 18, height: 9 });
    expect(orientedPlaneSpec(spec, 90)).toEqual({ width: 9, height: 18 });
    expect(orientedPlaneSpec(spec, 180)).toEqual({ width: 18, height: 9 });
    expect(orientedPlaneSpec(spec, 270)).toEqual({ width: 9, height: 18 });
    expect(nextOrientation(270)).toBe(0);
  });

  it('remaps points between orientations, distances invariant', async () => {
    const { remapPlanePoint, rotatePlanePoint, unrotatePlanePoint } =
      await import('./plane');
    const a = { x: 6, y: 0 };
    const b = { x: 12, y: 9 };
    for (const orientation of [90, 180, 270] as const) {
      const ra = remapPlanePoint(a, spec, 0, orientation);
      const rb = remapPlanePoint(b, spec, 0, orientation);
      expect(Math.hypot(rb.x - ra.x, rb.y - ra.y)).toBeCloseTo(
        Math.hypot(b.x - a.x, b.y - a.y),
        9,
      );
      // Round trip back to horizontal is identity.
      expect(remapPlanePoint(ra, spec, orientation, 0)).toEqual(a);
      expect(unrotatePlanePoint(rotatePlanePoint(a, spec, orientation), spec, orientation))
        .toEqual(a);
    }
    // Known point: attack-line/sideline (6,0) at 90 -> (9,6).
    expect(remapPlanePoint(a, spec, 0, 90)).toEqual({ x: 9, y: 6 });
  });

  it('homography fit after rotation recovers oriented coordinates', async () => {
    const { remapPlanePoint } = await import('./plane');
    const { computeHomography, applyHomography } = await import('./homography');
    // Vertical court in frame: near baseline wide at bottom, far
    // baseline narrow at top (camera behind the baseline).
    const imageCorners = [
      { x: 0.08, y: 0.95 }, { x: 0.92, y: 0.95 },
      { x: 0.68, y: 0.18 }, { x: 0.32, y: 0.18 },
    ];
    const orientedCorners = [
      { x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 18 }, { x: 0, y: 18 },
    ];
    const homography = computeHomography(
      imageCorners.map((image, i) => ({
        from: image,
        to: orientedCorners[i] as { x: number; y: number },
      })),
    );
    expect(homography).not.toBeNull();
    // Centre of the court maps near image centre, depth 9.
    const centreImage = { x: 0.5, y: 0.52 };
    const mapped = applyHomography(homography as never, centreImage);
    expect(mapped?.x).toBeCloseTo(4.5, 0);
    expect(mapped?.y).toBeGreaterThan(6);
    expect(mapped?.y).toBeLessThan(12);
    // Rotating the same clicks back to horizontal keeps the fit:
    // remapped plane corners are the canonical rectangle.
    const canonical = orientedCorners.map((p) => remapPlanePoint(p, spec, 90, 0));
    expect(canonical).toContainEqual({ x: 0, y: 9 });
    expect(canonical).toContainEqual({ x: 18, y: 0 });
  });
});
