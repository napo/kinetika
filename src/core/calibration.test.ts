// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  assessLineCalibration,
  assessPlaneCalibration,
  calibrationResiduals,
  convexHull,
  lineCalibrationScale,
  polygonArea,
  type CalibrationPointLike,
} from './calibration';
import { computeHomography } from './homography';
import { measureAnnotation, type Annotation } from './annotations';
import { trackKinematics, trackPathLength, tracksToCsv, type Track } from './tracks';

describe('line calibration scale', () => {
  it('derives metres per pixel from a known distance', () => {
    // 0.5 of a 1920px-wide image = 960 px for 4.8 m -> 200 px/m.
    const scale = lineCalibrationScale(
      { a: { x: 0.25, y: 0.5 }, b: { x: 0.75, y: 0.5 }, meters: 4.8 },
      1920,
      1080,
    );
    expect(scale?.pixelLength).toBeCloseTo(960, 9);
    expect(scale?.pixelsPerMeter).toBeCloseTo(200, 9);
    expect(scale?.metersPerPixel).toBeCloseTo(0.005, 12);
  });

  it('rejects degenerate references and warns on short ones', () => {
    expect(
      lineCalibrationScale(
        { a: { x: 0.5, y: 0.5 }, b: { x: 0.5, y: 0.5 }, meters: 1 },
        1920,
        1080,
      ),
    ).toBeNull();
    expect(
      lineCalibrationScale(
        { a: { x: 0, y: 0 }, b: { x: 0.5, y: 0 }, meters: 0 },
        1920,
        1080,
      ),
    ).toBeNull();
    const short = assessLineCalibration(
      { a: { x: 0.5, y: 0.5 }, b: { x: 0.52, y: 0.5 }, meters: 0.1 },
      1920,
      1080,
    );
    expect(short.scale?.pixelLength).toBeCloseTo(38.4, 6);
    expect(short.warnings).toContain('tooShort');
    const fine = assessLineCalibration(
      { a: { x: 0.25, y: 0.5 }, b: { x: 0.75, y: 0.5 }, meters: 4.8 },
      1920,
      1080,
    );
    expect(fine.warnings).toEqual([]);
  });

  it('scales annotation measurements to metres, angles unchanged', () => {
    const line: Annotation = {
      id: 'l1', type: 'line', time: 0, endTime: null, color: '#fff',
      points: [{ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.5 }],
    };
    const measured = measureAnnotation(line, null, 1920, 1080, 0.005);
    expect(measured?.value).toBeCloseTo(4.8, 9);
    expect(measured?.unit).toBe('m');
    expect(measured?.calibration).toBe('line');
    const rectangle: Annotation = {
      id: 'r1', type: 'rectangle', time: 0, endTime: null, color: '#fff',
      points: [{ x: 0.25, y: 0.25 }, { x: 0.75, y: 0.75 }],
    };
    const rect = measureAnnotation(rectangle, null, 1920, 1080, 0.005);
    expect(rect?.value).toBeCloseTo(4.8, 9); // 960 px wide
    expect(rect?.secondaryValue).toBeCloseTo(2.7, 9); // 540 px deep
    const angle: Annotation = {
      id: 'a1', type: 'angle', time: 0, endTime: null, color: '#fff',
      points: [{ x: 0.75, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.25 }],
    };
    expect(measureAnnotation(angle, null, 1920, 1080, 0.005)?.value).toBeCloseTo(90, 6);
    expect(measureAnnotation(line, null, 1920, 1080)?.calibration).toBe('none');
  });

  it('scales track speed and path length to metres', () => {
    // Moves 0.1 of image width (192 px) per second at 200 px/m.
    const track: Track = {
      id: 't1', name: 'Ball', color: '#fff', visible: true,
      samples: [0, 1, 2].map((time) => ({
        time,
        point: { x: 0.2 + 0.1 * time, y: 0.5 },
        source: 'manual' as const,
        confidence: 1,
      })),
    };
    const lineScale = { metersPerPixel: 0.005, imageWidth: 1920, imageHeight: 1080 };
    const kinematics = trackKinematics(track, null, {
      smoothingWindow: 1,
      lineScale,
    });
    expect(kinematics[1]?.speed).toBeCloseTo(0.96, 9);
    expect(kinematics[1]?.plane?.x).toBeCloseTo(0.3 * 1920 * 0.005, 9);
    expect(trackPathLength(track, null, 1, lineScale)).toBeCloseTo(1.92, 9);
    const csv = tracksToCsv([track], null, 30, 1, lineScale);
    expect(csv.split('\n')[0]).toContain('calibration');
    expect(csv).toContain(',line');
    expect(csv).toContain('0.960');
  });
});

const PLANE_POINTS: CalibrationPointLike[] = [
  { targetId: 'corner-0-0', image: { x: 0.1, y: 0.2 }, plane: { x: 0, y: 0 } },
  { targetId: 'corner-w-0', image: { x: 0.9, y: 0.2 }, plane: { x: 18, y: 0 } },
  { targetId: 'corner-w-h', image: { x: 0.9, y: 0.9 }, plane: { x: 18, y: 9 } },
  { targetId: 'corner-0-h', image: { x: 0.1, y: 0.9 }, plane: { x: 0, y: 9 } },
];

describe('plane calibration quality', () => {
  it('reports near-zero residuals for an exact fit', () => {
    const homography = computeHomography(
      PLANE_POINTS.map((p) => ({ from: p.image, to: p.plane })),
    );
    expect(homography).not.toBeNull();
    const residuals = calibrationResiduals(PLANE_POINTS, homography!, 1920, 1080);
    expect(residuals).toHaveLength(4);
    for (const residual of residuals) {
      expect(residual.planeErrorM).toBeLessThan(1e-6);
      expect(residual.imageErrorPx).toBeLessThan(1e-3);
    }
    const quality = assessPlaneCalibration(
      PLANE_POINTS, homography, 1920, 1080, Math.hypot(18, 9),
    );
    expect(quality.coverage).toBeCloseTo(0.8 * 0.7, 9);
    expect(quality.warnings).toEqual([]);
    expect(quality.maxM).toBeLessThan(1e-6);
  });

  it('flags a mis-clicked extra point with a large residual', () => {
    const points: CalibrationPointLike[] = [
      ...PLANE_POINTS,
      // Edge midpoint clicked far from its true image position.
      { targetId: 'edge-top-0.5', image: { x: 0.5, y: 0.45 }, plane: { x: 9, y: 0 } },
    ];
    const homography = computeHomography(
      points.map((p) => ({ from: p.image, to: p.plane })),
    );
    const quality = assessPlaneCalibration(
      points, homography, 1920, 1080, Math.hypot(18, 9),
    );
    expect(quality.warnings).toContain('highResidual');
    const worst = quality.residuals.reduce((a, b) =>
      a.planeErrorM > b.planeErrorM ? a : b,
    );
    expect(worst.targetId).toBe('edge-top-0.5');
    expect(worst.planeErrorM).toBeGreaterThan(0.5);
    expect(quality.meanM).toBeGreaterThan(0);
    expect(quality.rmsM).toBeGreaterThan(quality.meanM!);
  });

  it('detects too few, degenerate, near-collinear and tiny coverage', () => {
    expect(
      assessPlaneCalibration(PLANE_POINTS.slice(0, 3), null, 1920, 1080).warnings,
    ).toContain('tooFewPoints');
    const collinear: CalibrationPointLike[] = [0.1, 0.35, 0.6, 0.9].map((x, i) => ({
      targetId: `c${i}`,
      image: { x, y: 0.5 },
      plane: { x: i * 6, y: 0 },
    }));
    const collinearQuality = assessPlaneCalibration(collinear, null, 1920, 1080);
    expect(collinearQuality.warnings).toContain('degenerate');
    expect(collinearQuality.warnings).toContain('nearCollinear');
    const tiny: CalibrationPointLike[] = [
      { targetId: 'a', image: { x: 0.48, y: 0.48 }, plane: { x: 0, y: 0 } },
      { targetId: 'b', image: { x: 0.52, y: 0.48 }, plane: { x: 18, y: 0 } },
      { targetId: 'c', image: { x: 0.52, y: 0.52 }, plane: { x: 18, y: 9 } },
      { targetId: 'd', image: { x: 0.48, y: 0.52 }, plane: { x: 0, y: 9 } },
    ];
    const tinyHomography = computeHomography(
      tiny.map((p) => ({ from: p.image, to: p.plane })),
    );
    const tinyQuality = assessPlaneCalibration(tiny, tinyHomography, 1920, 1080);
    expect(tinyQuality.coverage).toBeCloseTo(0.0016, 9);
    expect(tinyQuality.warnings).toContain('tinyCoverage');
  });

  it('computes convex hull area', () => {
    const hull = convexHull([
      { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 },
      { x: 0, y: 1 }, { x: 0.5, y: 0.5 },
    ]);
    expect(hull).toHaveLength(4);
    expect(polygonArea(hull)).toBeCloseTo(1, 12);
  });

  it('recovers plane coordinates with a corner outside the frame', () => {
    // Volleyball 18x9, near-left corner off-screen (x<0, y>1): the
    // court is not fully in shot. Coordinates stay unclamped.
    const pairs = [
      { from: { x: -0.18, y: 1.12 }, to: { x: 0, y: 9 } },
      { from: { x: 0.92, y: 0.88 }, to: { x: 18, y: 9 } },
      { from: { x: 0.78, y: 0.30 }, to: { x: 18, y: 0 } },
      { from: { x: 0.08, y: 0.38 }, to: { x: 0, y: 0 } },
      // 3 m attack line intersection, inside the frame.
      { from: { x: 0.255, y: 0.62 }, to: { x: 6, y: 4.5 } },
    ];
    const homography = computeHomography(pairs.slice(0, 4));
    expect(homography).not.toBeNull();
    const points = pairs.slice(0, 4).map((pair, i) => ({
      targetId: `corner-${i}`, image: pair.from, plane: pair.to,
    }));
    const residuals = calibrationResiduals(points, homography as never, 1920, 1080);
    expect(residuals).toHaveLength(4);
    for (const residual of residuals) {
      expect(residual.planeErrorM).toBeLessThan(1e-6);
    }
    const quality = assessPlaneCalibration(
      points,
      homography, 1920, 1080,
    );
    expect(quality.coverage).toBeGreaterThan(0.3);
  });
});
