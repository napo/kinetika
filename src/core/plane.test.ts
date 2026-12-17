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

  it('draws boundary and preset markings only at preset size', () => {
    const volleyball = planePreset('volleyball');
    const lines = planeLines(volleyball, volleyball);
    expect(lines.filter((l) => l.kind === 'boundary')).toHaveLength(4);
    expect(lines.filter((l) => l.kind === 'marking')).toHaveLength(3);
    const resized = planeLines({ width: 20, height: 10 }, volleyball);
    expect(resized.filter((l) => l.kind === 'marking')).toHaveLength(0);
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
