// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { courtAnchors, courtMarkings, hasCourtMarkings } from './courts';
import { applyHomography, computeHomography } from './homography';

const marking = (preset: string, w: number, h: number, id: string) =>
  courtMarkings(preset, { width: w, height: h }).find((m) => m.id === id);

describe('court markings geometry', () => {
  it('volleyball: center line and 3 m attack lines at x=6 and x=12', () => {
    expect(marking('volleyball', 18, 9, 'center-line')?.points[0]?.x).toBe(9);
    expect(marking('volleyball', 18, 9, 'attack-line-left')?.points[0]?.x).toBe(6);
    expect(marking('volleyball', 18, 9, 'attack-line-right')?.points[0]?.x).toBe(12);
  });

  it('basketball: center circle radius 1.80, points on the circle', () => {
    const circleMarking = marking('basketball', 28, 15, 'center-circle');
    expect(circleMarking).toBeDefined();
    expect(circleMarking?.points.length).toBeGreaterThan(64);
    for (const p of circleMarking?.points ?? []) {
      expect(Math.hypot(p.x - 14, p.y - 7.5)).toBeCloseTo(1.8, 6);
    }
  });

  it('basketball: three-point arc stays 6.75 m from the hoop point', () => {
    const three = marking('basketball', 28, 15, 'three-point-left');
    expect(three).toBeDefined();
    // Corner lines 0.90 m from the sidelines.
    expect(three?.points[0]).toEqual({ x: 0, y: 0.9 });
    expect(three?.points[three.points.length - 1]).toEqual({ x: 0, y: 14.1 });
    const arcPoints = (three?.points ?? []).slice(2, -2);
    expect(arcPoints.length).toBeGreaterThan(40);
    for (const p of arcPoints) {
      expect(Math.hypot(p.x - 1.575, p.y - 7.5)).toBeCloseTo(6.75, 6);
    }
    // Lane 5.80 x 4.90 and hoop projection 1.575 from the endline.
    const lane = marking('basketball', 28, 15, 'lane-left');
    expect(lane?.points).toContainEqual({ x: 5.8, y: 7.5 - 2.45 });
    expect(marking('basketball', 28, 15, 'hoop-left')?.points[0])
      .toEqual({ x: 1.575, y: 7.5 });
  });

  it('futsal: center circle r=3, penalty spots at 6 m and 10 m', () => {
    const circleMarking = marking('futsal', 40, 20, 'center-circle');
    for (const p of circleMarking?.points ?? []) {
      expect(Math.hypot(p.x - 20, p.y - 10)).toBeCloseTo(3, 6);
    }
    expect(marking('futsal', 40, 20, 'penalty-spot-left')?.points[0])
      .toEqual({ x: 6, y: 10 });
    expect(marking('futsal', 40, 20, 'second-penalty-spot-right')?.points[0])
      .toEqual({ x: 30, y: 10 });
    const area = marking('futsal', 40, 20, 'penalty-area-left');
    expect(area?.points[0]?.x).toBeCloseTo(0, 6);
    expect(Math.max(...(area?.points.map((p) => p.x) ?? []))).toBeCloseTo(6, 6);
  });

  it('tennis: service lines 6.40 m from net, singles sidelines 8.23', () => {
    expect(marking('tennis-doubles', 23.77, 10.97, 'service-line-left')
      ?.points[0]?.x).toBeCloseTo(11.885 - 6.4, 6);
    expect(marking('tennis-doubles', 23.77, 10.97, 'service-line-right')
      ?.points[0]?.x).toBeCloseTo(11.885 + 6.4, 6);
    const top = marking('tennis-doubles', 23.77, 10.97, 'singles-sideline-top');
    const bottom = marking('tennis-doubles', 23.77, 10.97, 'singles-sideline-bottom');
    expect((bottom?.points[0]?.y ?? 0) - (top?.points[0]?.y ?? 0))
      .toBeCloseTo(8.23, 6);
  });

  it('soccer: penalty spot 11 m, boxes and center circle r=9.15', () => {
    expect(marking('soccer', 105, 68, 'penalty-spot-left')?.points[0])
      .toEqual({ x: 11, y: 34 });
    const box = marking('soccer', 105, 68, 'penalty-box-left');
    expect(box?.points).toContainEqual({ x: 16.5, y: 34 - 20.16 });
    const circleMarking = marking('soccer', 105, 68, 'center-circle');
    for (const p of circleMarking?.points ?? []) {
      expect(Math.hypot(p.x - 52.5, p.y - 34)).toBeCloseTo(9.15, 6);
    }
    // Penalty arc points are 9.15 m from the spot and outside the box.
    const arcMarking = marking('soccer', 105, 68, 'penalty-arc-left');
    for (const p of arcMarking?.points ?? []) {
      expect(Math.hypot(p.x - 11, p.y - 34)).toBeCloseTo(9.15, 6);
      expect(p.x).toBeGreaterThanOrEqual(16.5 - 1e-9);
    }
  });

  it('custom preset has no markings or anchors', () => {
    expect(hasCourtMarkings('custom')).toBe(false);
    expect(courtMarkings('custom', { width: 10, height: 10 })).toEqual([]);
    expect(courtAnchors('custom', { width: 10, height: 10 })).toEqual([]);
  });
});

describe('edited dimensions keep regulation offsets', () => {
  it('volleyball attack lines stay 3 m from center on a 16 m court', () => {
    expect(marking('volleyball', 16, 8, 'attack-line-left')?.points[0]?.x).toBe(5);
    expect(marking('volleyball', 16, 8, 'attack-line-right')?.points[0]?.x).toBe(11);
  });

  it('basketball lane stays anchored to the endline when resized', () => {
    const lane = marking('basketball', 26, 14, 'lane-right');
    expect(lane?.points).toContainEqual({ x: 26 - 5.8, y: 7 - 2.45 });
  });

  it('markings outside a shrunk plane are clipped to it', () => {
    const markings = courtMarkings('soccer', { width: 30, height: 20 });
    for (const m of markings) {
      for (const p of m.points) {
        expect(p.x).toBeGreaterThanOrEqual(-1e-9);
        expect(p.x).toBeLessThanOrEqual(30 + 1e-9);
        expect(p.y).toBeGreaterThanOrEqual(-1e-9);
        expect(p.y).toBeLessThanOrEqual(20 + 1e-9);
      }
    }
  });
});

describe('court anchors', () => {
  it('volleyball anchors sit on center/attack line intersections', () => {
    const anchors = courtAnchors('volleyball', { width: 18, height: 9 });
    const byId = new Map(anchors.map((a) => [a.id, a.plane]));
    expect(byId.get('anchor-volleyball-center-top')).toEqual({ x: 9, y: 0 });
    expect(byId.get('anchor-volleyball-attack-left-bottom')).toEqual({ x: 6, y: 9 });
    expect(byId.get('anchor-volleyball-attack-right-top')).toEqual({ x: 12, y: 0 });
  });

  it('every preset anchor lies inside the plane with a label key', () => {
    for (const [preset, w, h] of [
      ['volleyball', 18, 9], ['basketball', 28, 15], ['futsal', 40, 20],
      ['tennis-doubles', 23.77, 10.97], ['soccer', 105, 68],
    ] as const) {
      const anchors = courtAnchors(preset, { width: w, height: h });
      expect(anchors.length).toBeGreaterThanOrEqual(6);
      for (const a of anchors) {
        expect(a.labelKey.length).toBeGreaterThan(0);
        expect(a.plane.x).toBeGreaterThanOrEqual(0);
        expect(a.plane.x).toBeLessThanOrEqual(w);
        expect(a.plane.y).toBeGreaterThanOrEqual(0);
        expect(a.plane.y).toBeLessThanOrEqual(h);
      }
    }
  });
});

describe('projection through a homography', () => {
  it('a projected circle stays finite and ordered (perspective ellipse)', () => {
    // Plane corners -> a trapezoid in normalized image coordinates.
    const homography = computeHomography([
      { from: { x: 0, y: 0 }, to: { x: 0.08, y: 0.82 } },
      { from: { x: 28, y: 0 }, to: { x: 0.92, y: 0.82 } },
      { from: { x: 28, y: 15 }, to: { x: 0.68, y: 0.3 } },
      { from: { x: 0, y: 15 }, to: { x: 0.32, y: 0.3 } },
    ]);
    expect(homography).not.toBeNull();
    const circleMarking = marking('basketball', 28, 15, 'center-circle');
    const projected = (circleMarking?.points ?? []).map((p) =>
      homography ? applyHomography(homography, p) : null);
    expect(projected.every((p) => p !== null)).toBe(true);
    for (const p of projected) {
      expect(Number.isFinite(p?.x)).toBe(true);
      expect(Number.isFinite(p?.y)).toBe(true);
    }
    // Ordered: consecutive projected points never jump across the image.
    for (let i = 1; i < projected.length; i++) {
      const a = projected[i - 1] as { x: number; y: number };
      const b = projected[i] as { x: number; y: number };
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThan(0.05);
    }
  });
});

describe('court orientation rotation', () => {
  const spec = { width: 18, height: 9 };

  it('volleyball vertical: attack lines become horizontal at depths 6 and 12', () => {
    const markings = courtMarkings('volleyball', spec, 90);
    const left = markings.find((m) => m.id === 'attack-line-left');
    const right = markings.find((m) => m.id === 'attack-line-right');
    const center = markings.find((m) => m.id === 'center-line');
    // Horizontal lines spanning the 9 m width, at 3 m either side of
    // the centre depth 9 along the 18 m axis.
    for (const [marking, depth] of [[left, 6], [right, 12], [center, 9]] as const) {
      expect(marking?.points.map((p) => p.y)).toEqual([depth, depth]);
      expect(marking?.points.map((p) => p.x).sort((a, b) => a - b)).toEqual([0, 9]);
    }
  });

  it('anchors rotate with the court', () => {
    const anchors = courtAnchors('volleyball', spec, 90);
    const attack = anchors.find((a) => a.id === 'anchor-volleyball-attack-left-top');
    // Canonical (6, 0) -> oriented (9, 6).
    expect(attack?.plane).toEqual({ x: 9, y: 6 });
    for (const anchor of anchors) {
      expect(anchor.plane.x).toBeGreaterThanOrEqual(0);
      expect(anchor.plane.x).toBeLessThanOrEqual(9);
      expect(anchor.plane.y).toBeGreaterThanOrEqual(0);
      expect(anchor.plane.y).toBeLessThanOrEqual(18);
    }
  });

  it('180 rotation mirrors markings, 270 mirrors 90', () => {
    const at180 = courtMarkings('volleyball', spec, 180)
      .find((m) => m.id === 'attack-line-left');
    expect(at180?.points[0]?.x).toBe(12);
    const at270 = courtMarkings('volleyball', spec, 270)
      .find((m) => m.id === 'attack-line-left');
    expect(at270?.points.map((p) => p.y)).toEqual([12, 12]);
  });
});
