// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  builtinCustomTools,
  customToolsToCsv,
  measureCustomTool,
  parseCustomToolDef,
  parsePlacedCustomTool,
  translatePlacedCustomTool,
  type PlacedCustomTool,
} from './customTools';
import { computeHomography } from './homography';

const goniometer = builtinCustomTools()[0] as NonNullable<
  ReturnType<typeof builtinCustomTools>[0]
>;

// Right angle at the vertex, arms 0.3 and 0.4 of the width.
const placed: PlacedCustomTool = {
  id: 'placed-1',
  definition: goniometer,
  points: [
    { x: 0.2, y: 0.5 },
    { x: 0.5, y: 0.5 },
    { x: 0.5, y: 0.1 },
  ],
  time: 2,
  endTime: 5,
};

describe('custom tools', () => {
  it('ships valid built-in examples', () => {
    const builtins = builtinCustomTools();
    expect(builtins.length).toBeGreaterThanOrEqual(3);
    for (const def of builtins) {
      expect(parseCustomToolDef(def)).toEqual(def);
    }
  });

  it('rejects broken definitions and drops broken references', () => {
    expect(parseCustomToolDef({ id: 'x', name: 'X', points: [] })).toBeNull();
    const def = parseCustomToolDef({
      id: 'x',
      name: 'X',
      points: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
        { id: 'a', name: 'dup' },
      ],
      segments: [
        { fromId: 'a', toId: 'b' },
        { fromId: 'a', toId: 'ghost' },
      ],
      angles: [{ vertexId: 'a', armAId: 'b', armBId: 'ghost' }],
    });
    expect(def?.points).toHaveLength(2);
    expect(def?.segments).toHaveLength(1);
    expect(def?.angles).toHaveLength(0);
  });

  it('measures segment lengths and angles in pixels', () => {
    const measurements = measureCustomTool(placed, null, 1000, 1000);
    const segments = measurements.filter((m) => m.kind === 'segment');
    const angle = measurements.find((m) => m.kind === 'angle');
    expect(segments.map((s) => Math.round(s.value))).toEqual([300, 400]);
    expect(segments[0]?.unit).toBe('px');
    expect(angle?.value).toBeCloseTo(90, 6);
    expect(angle?.label).toBe('arm A-vertex-arm B');
  });

  it('measures in plane metres with a homography', () => {
    // Image unit square -> 18x9 m plane.
    const homography = computeHomography([
      { from: { x: 0, y: 0 }, to: { x: 0, y: 0 } },
      { from: { x: 1, y: 0 }, to: { x: 18, y: 0 } },
      { from: { x: 1, y: 1 }, to: { x: 18, y: 9 } },
      { from: { x: 0, y: 1 }, to: { x: 0, y: 9 } },
    ]);
    expect(homography).not.toBeNull();
    const measurements = measureCustomTool(placed, homography, 1000, 1000);
    const segments = measurements.filter((m) => m.kind === 'segment');
    expect(segments[0]?.value).toBeCloseTo(0.3 * 18, 6);
    expect(segments[1]?.value).toBeCloseTo(0.4 * 9, 6);
    expect(segments[0]?.unit).toBe('m');
    expect(segments[0]?.calibration).toBe('plane');
  });

  it('applies line calibration scale to lengths', () => {
    // 500 px per metre on a 1000px image: 300px arm = 0.6 m.
    const measurements = measureCustomTool(placed, null, 1000, 1000, 1 / 500);
    const segments = measurements.filter((m) => m.kind === 'segment');
    expect(segments[0]?.value).toBeCloseTo(0.6, 6);
    expect(segments[0]?.calibration).toBe('line');
  });

  it('round-trips placements and rejects point-count mismatch', () => {
    expect(parsePlacedCustomTool(JSON.parse(JSON.stringify(placed)))).toEqual(placed);
    expect(
      parsePlacedCustomTool({ ...placed, points: placed.points.slice(0, 2) }),
    ).toBeNull();
    expect(parsePlacedCustomTool({ ...placed, time: -1 })).toBeNull();
  });

  it('translates as a unit and exports CSV rows', () => {
    const moved = translatePlacedCustomTool(placed, 0.1, -0.05);
    expect(moved.points[0]).toEqual({ x: 0.30000000000000004, y: 0.45 });
    const csv = customToolsToCsv([placed], null, 1000, 1000);
    const rows = csv.trim().split('\n');
    expect(rows[0]).toContain('tool,id,kind,label');
    expect(rows).toHaveLength(4); // header + 2 segments + 1 angle
    expect(rows[3]).toContain('angle');
    expect(rows[3]).toContain('90.000');
  });
});
