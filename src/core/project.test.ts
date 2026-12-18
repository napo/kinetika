// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Annotation } from './annotations';
import {
  annotationsToCsv,
  calibrationHomography,
  emptyProject,
  parseProject,
  serializeProject,
  type CalibrationPoint,
} from './project';

const CALIBRATION: CalibrationPoint[] = [
  { targetId: 'corner-0-0', image: { x: 0, y: 0 }, plane: { x: 0, y: 0 } },
  { targetId: 'corner-w-0', image: { x: 1, y: 0 }, plane: { x: 18, y: 0 } },
  { targetId: 'corner-w-h', image: { x: 1, y: 1 }, plane: { x: 18, y: 9 } },
  { targetId: 'corner-0-h', image: { x: 0, y: 1 }, plane: { x: 0, y: 9 } },
];

const MARKER: Annotation = {
  id: 'm1',
  type: 'marker',
  points: [{ x: 0.5, y: 0.5 }],
  time: 1.25,
  endTime: null,
  color: '#f5a623',
  text: 'touch, "one"',
};

describe('project file', () => {
  it('round-trips through JSON', () => {
    const project = emptyProject('match.mp4', '/videos/match.mp4');
    project.annotations = [MARKER];
    project.calibration = CALIBRATION;
    project.plane = { presetId: 'basketball', width: 28, height: 15 };
    const parsed = parseProject(serializeProject(project));
    expect(parsed).toEqual(project);
  });

  it('rejects non-Kinetika payloads and drops broken entries', () => {
    expect(parseProject('not json')).toBeNull();
    expect(parseProject('{"app":"other"}')).toBeNull();
    const parsed = parseProject(
      JSON.stringify({
        app: 'kinetika',
        annotations: [MARKER, { id: 3 }, { ...MARKER, id: 'bad', points: [{ x: 'a', y: 1 }] }],
        calibration: [...CALIBRATION, { nope: true }],
      }),
    );
    expect(parsed?.annotations).toHaveLength(1);
    expect(parsed?.calibration).toHaveLength(4);
    expect(parsed?.plane.width).toBeGreaterThan(0);
  });

  it('round-trips tracks and loads pre-phase-4 files without them', () => {
    const project = emptyProject('match.mp4', null);
    project.tracks = [
      {
        id: 'trk-1', name: 'Ball', color: '#40c4ff', visible: true,
        samples: [
          { time: 0.1, point: { x: 0.2, y: 0.3 }, source: 'manual', confidence: 1 },
          { time: 0.2, point: { x: 0.25, y: 0.3 }, source: 'auto', confidence: 0.87 },
        ],
      },
    ];
    expect(parseProject(serializeProject(project))?.tracks).toEqual(project.tracks);
    const legacy = parseProject(JSON.stringify({ app: 'kinetika', annotations: [] }));
    expect(legacy?.tracks).toEqual([]);
    const broken = parseProject(JSON.stringify({
      app: 'kinetika',
      tracks: [{ id: 'x', samples: [{ time: 'soon' }] }, { nope: true }],
    }));
    expect(broken?.tracks).toHaveLength(1);
    expect(broken?.tracks[0]?.samples).toEqual([]);
  });

  it('recomputes the homography from calibration points', () => {
    expect(calibrationHomography(CALIBRATION)).not.toBeNull();
    expect(calibrationHomography(CALIBRATION.slice(0, 3))).toBeNull();
  });
});

describe('CSV export', () => {
  it('exports image and plane coordinates with quoting', () => {
    const h = calibrationHomography(CALIBRATION);
    const csv = annotationsToCsv([MARKER], h, 1920, 1080);
    const [header, row] = csv.trim().split('\n');
    expect(header).toContain('plane_x_m');
    expect(row).toContain('1.250');
    expect(row).toContain('"touch, ""one"""');
    expect(row).toContain('9.000'); // plane x = center of 18 m
    expect(row).toContain('4.500'); // plane y = center of 9 m
  });

  it('leaves plane columns empty without calibration', () => {
    const csv = annotationsToCsv([MARKER], null, 1920, 1080);
    const row = csv.trim().split('\n')[1];
    expect(row?.endsWith(',,')).toBe(true);
  });
});

describe('compare project (phase 5)', () => {
  it('round-trips second video, sync and layout', () => {
    const project = emptyProject('a.mp4', '/a.mp4');
    project.compare = {
      layout: 'overlay',
      sync: { anchorA: 10, anchorB: 4, rateRatio: 8 },
      overlayOpacity: 0.4,
      blend: true,
      second: {
        video: { name: 'b.mp4', path: '/b.mp4' },
        annotations: [],
        calibration: [],
        plane: { presetId: 'basketball', width: 28, height: 15 },
        tracks: [],
      },
    };
    const parsed = parseProject(serializeProject(project));
    expect(parsed?.compare?.layout).toBe('overlay');
    expect(parsed?.compare?.sync).toEqual({ anchorA: 10, anchorB: 4, rateRatio: 8 });
    expect(parsed?.compare?.second?.video.name).toBe('b.mp4');
    expect(parsed?.compare?.second?.plane.width).toBe(28);
  });

  it('loads pre-phase-5 projects with compare null and sanitizes bad sync', () => {
    const legacy = JSON.stringify({
      app: 'kinetika', formatVersion: 1,
      video: { name: 'a.mp4', path: null },
      annotations: [], calibration: [],
      plane: { presetId: 'volleyball', width: 18, height: 9 }, tracks: [],
    });
    expect(parseProject(legacy)?.compare).toBeNull();
    const broken = JSON.stringify({
      app: 'kinetika',
      compare: { layout: 'nope', sync: { anchorA: -3, rateRatio: 0 }, second: 42 },
    });
    const parsed = parseProject(broken);
    expect(parsed?.compare?.layout).toBe('side');
    expect(parsed?.compare?.sync).toEqual({ anchorA: 0, anchorB: 0, rateRatio: 1 });
    expect(parsed?.compare?.second).toBeNull();
  });
});
