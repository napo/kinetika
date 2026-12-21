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
    project.plane = { presetId: 'basketball', width: 28, height: 15, orientation: 90 };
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

  it('round-trips deinterlace and defaults it off in older files', () => {
    const project = emptyProject('match.mp4', null);
    project.deinterlace = true;
    expect(parseProject(serializeProject(project))?.deinterlace).toBe(true);
    const legacy = parseProject(JSON.stringify({ app: 'kinetika', annotations: [] }));
    expect(legacy?.deinterlace).toBe(false);
  });

  it('round-trips the chosen A-B interval, absent in older files', () => {
    const project = emptyProject('match.mp4', null);
    project.interval = { a: 290.5, b: 293, loopOn: true, useForTracking: true };
    expect(parseProject(serializeProject(project))?.interval).toEqual(project.interval);
    const legacy = parseProject(JSON.stringify({ app: 'kinetika', annotations: [] }));
    expect(legacy?.interval).toBeNull();
    const broken = parseProject(JSON.stringify({
      app: 'kinetika', annotations: [],
      interval: { a: -1, b: 'soon', loopOn: 'yes' },
    }));
    expect(broken?.interval).toEqual({ a: null, b: null, loopOn: false, useForTracking: true });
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
    expect(row).toContain(',,'); // plane columns empty
    expect(csv.trim().split('\n')[0]?.split(',')).toHaveLength(16);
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
        plane: { presetId: 'basketball', width: 28, height: 15, orientation: 0 },
        tracks: [],
        angles: [],
        segments: [],
        customTools: [],
        calibrationMode: 'line',
        lineCalibration: { a: { x: 0.1, y: 0.5 }, b: { x: 0.9, y: 0.5 }, meters: 2.43 },
        deinterlace: true,
      },
    };
    const parsed = parseProject(serializeProject(project));
    expect(parsed?.compare?.layout).toBe('overlay');
    expect(parsed?.compare?.sync).toEqual({ anchorA: 10, anchorB: 4, rateRatio: 8 });
    expect(parsed?.compare?.second?.video.name).toBe('b.mp4');
    expect(parsed?.compare?.second?.plane.width).toBe(28);
    expect(parsed?.compare?.second?.deinterlace).toBe(true);
    expect(parsed?.compare?.second?.calibrationMode).toBe('line');
    expect(parsed?.compare?.second?.lineCalibration?.meters).toBe(2.43);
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

describe('phase 6b project data', () => {
  it('round-trips keyframes and new annotation types, loads older files', () => {
    const project = emptyProject('match.mp4', null);
    project.keyframes = [
      {
        id: 'k1', time: 1.5, comment: 'attack, first tempo',
        thumbnail: 'data:image/jpeg;base64,abc',
      },
      { id: 'k2', time: 3, comment: '' },
    ];
    project.annotations = [
      {
        id: 's1', type: 'stopwatch', points: [{ x: 0.1, y: 0.1 }],
        time: 1, endTime: null, color: '#fff', text: 'flight',
        lineWidth: 4, opacity: 0.8, stopwatchStart: 1.2, stopwatchEnd: 2.4,
      },
      {
        id: 'c1', type: 'counter', points: [{ x: 0.9, y: 0.1 }],
        time: 0, endTime: null, color: '#69f0ae', counterValue: 7,
      },
      {
        id: 'p1', type: 'polygon',
        points: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }],
        time: 2, endTime: 6, color: '#40c4ff',
      },
    ];
    const parsed = parseProject(serializeProject(project));
    expect(parsed?.keyframes).toEqual(project.keyframes);
    expect(parsed?.annotations).toEqual(project.annotations);
    const legacy = parseProject(JSON.stringify({ app: 'kinetika', annotations: [MARKER] }));
    expect(legacy?.keyframes).toEqual([]);
    expect(legacy?.annotations).toHaveLength(1);
  });

  it('drops unsafe or oversized keyframe thumbnails, keeps the keyframe', () => {
    const parsed = parseProject(JSON.stringify({
      app: 'kinetika',
      keyframes: [
        { id: 'a', time: 1, comment: 'ok', thumbnail: 'https://example.com/x.jpg' },
        { id: 'b', time: 2, comment: 'big', thumbnail: 'data:image/jpeg;base64,' + 'x'.repeat(70_000) },
        { id: 'c', time: -1, comment: 'bad time' },
      ],
    }));
    expect(parsed?.keyframes.map((k) => k.id)).toEqual(['a', 'b']);
    expect(parsed?.keyframes.every((k) => k.thumbnail === undefined)).toBe(true);
  });

  it('exports keyframes and 6b fields in CSV with stable leading columns', () => {
    const csv = annotationsToCsv(
      [
        {
          id: 's1', type: 'stopwatch', points: [{ x: 0.1, y: 0.1 }],
          time: 1, endTime: null, color: '#fff', text: 'flight',
          stopwatchStart: 1.2, stopwatchEnd: 2.4,
        },
        {
          id: 'r1', type: 'rectangle',
          points: [{ x: 0.25, y: 0.25 }, { x: 0.75, y: 0.75 }],
          time: 2, endTime: null, color: '#fff',
        },
      ],
      calibrationHomography(CALIBRATION),
      1920,
      1080,
      [{ id: 'k1', time: 1.5, comment: 'attack, first tempo' }],
    );
    const lines = csv.trim().split('\n');
    expect(lines[0]?.startsWith('time_s,end_time_s,type,id,label,point_index')).toBe(true);
    expect(lines[0]).toContain('measure2');
    const stopwatchRow = lines.find((line) => line.includes(',stopwatch,'));
    expect(stopwatchRow).toContain('1.200');
    expect(stopwatchRow).toContain('2.400');
    const rectRow = lines.find((line) => line.includes(',rectangle,') && line.includes(',0,'));
    expect(rectRow).toContain('9.000');
    expect(rectRow).toContain('4.500');
    const keyframeRow = lines.find((line) => line.includes(',keyframe,'));
    expect(keyframeRow).toContain('1.500');
    expect(keyframeRow).toContain('"attack, first tempo"');
  });
});

describe('tracked angles in project file (phase 8a)', () => {
  const mkTrack = (id: string) => ({
    id, name: id, color: '#fff', visible: true,
    samples: [{ time: 0, point: { x: 0.5, y: 0.5 }, source: 'manual' as const, confidence: 1 }],
  });
  const knee = {
    id: 'ang-1', name: 'Knee', color: '#f5a623', visible: true,
    vertexTrackId: 'v', armATrackId: 'a', armBTrackId: 'b', reflex: true,
  };

  it('round-trips angles and loads pre-8a files without them', () => {
    const project = emptyProject('match.mp4', null);
    project.tracks = [mkTrack('v'), mkTrack('a'), mkTrack('b')];
    project.angles = [knee];
    expect(parseProject(serializeProject(project))).toEqual(project);
    const legacy = parseProject(JSON.stringify({ app: 'kinetika', tracks: project.tracks }));
    expect(legacy?.angles).toEqual([]);
  });

  it('drops angles with broken track references', () => {
    const parsed = parseProject(JSON.stringify({
      app: 'kinetika',
      tracks: [mkTrack('v'), mkTrack('a')],
      angles: [knee, { ...knee, id: 'bad', vertexTrackId: 3 }],
    }));
    expect(parsed?.angles).toEqual([]);
  });
});

describe('phase 8b project data', () => {
  it('round-trips segments and calibration mode/line', () => {
    const project = emptyProject('match.mp4', null);
    project.tracks = [
      { id: 'hip', name: 'Anca', color: '#fff', visible: true, samples: [] },
      { id: 'knee', name: 'Ginocchio', color: '#fff', visible: true, samples: [] },
    ];
    project.segments = [
      {
        id: 'seg-1', name: 'Anca–Ginocchio', color: '#69f0ae', visible: true,
        fromTrackId: 'hip', toTrackId: 'knee',
        massFraction: 0.1416, comFraction: 0.4095,
      },
    ];
    project.calibrationMode = 'line';
    project.lineCalibration = {
      a: { x: 0.2, y: 0.8 }, b: { x: 0.8, y: 0.8 }, meters: 3,
    };
    // Plane data survives alongside the line mode.
    project.calibration = CALIBRATION;
    const parsed = parseProject(serializeProject(project));
    expect(parsed).toEqual(project);
  });

  it('infers plane mode for older files and drops broken segments', () => {
    const legacy = parseProject(JSON.stringify({
      app: 'kinetika', annotations: [], calibration: CALIBRATION,
    }));
    expect(legacy?.calibrationMode).toBe('plane');
    expect(legacy?.segments).toEqual([]);
    expect(legacy?.lineCalibration).toBeNull();
    const empty = parseProject(JSON.stringify({ app: 'kinetika', annotations: [] }));
    expect(empty?.calibrationMode).toBe('none');
    const broken = parseProject(JSON.stringify({
      app: 'kinetika',
      calibrationMode: 'bogus',
      lineCalibration: { a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, meters: -2 },
      tracks: [{ id: 'hip', name: 'Anca', samples: [] }],
      segments: [
        { id: 'ok', fromTrackId: 'hip', toTrackId: 'hip', massFraction: 2 },
        { id: 'bad', fromTrackId: 'hip', toTrackId: 'ghost' },
        { nope: true },
      ],
    }));
    expect(broken?.calibrationMode).toBe('none');
    expect(broken?.lineCalibration).toBeNull();
    expect(broken?.segments).toHaveLength(1);
    expect(broken?.segments[0]?.massFraction).toBeUndefined();
  });
});
