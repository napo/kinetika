// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { Annotation } from './annotations';
import {
  buildSpreadsheetSheets,
  contactSheetLayout,
  exportBaseName,
  exportFilename,
  filenameTimecode,
  planSequence,
  summarizeTracks,
  visibleAnnotations,
  wrapText,
} from './exportPlan';
import type { Track } from './tracks';

describe('export filenames', () => {
  it('sanitizes the video name and appends kind + timestamp', () => {
    expect(exportBaseName('Partita àncora (1).mp4')).toBe('Partita-ancora-1');
    expect(exportBaseName('')).toBe('kinetika');
    expect(exportBaseName(null)).toBe('kinetika');
    const date = new Date(2026, 11, 18, 10, 30, 45);
    expect(exportFilename('match.mp4', 'frame', 'png', date)).toBe(
      'match-frame-20261218-103045.png',
    );
    expect(filenameTimecode(62.5)).toBe('00-01-02.500');
  });
});

describe('planSequence', () => {
  it('samples the range at the capped rate, endpoints included', () => {
    const plan = planSequence(1, 3, 30, 10);
    expect(plan.times).toHaveLength(21);
    expect(plan.times[0]).toBe(1);
    expect(plan.times[20]).toBeCloseTo(3);
    expect(plan.capped).toBe(false);
  });

  it('never exceeds the video fps', () => {
    const plan = planSequence(0, 1, 25, 60);
    expect(plan.times).toHaveLength(26);
  });

  it('bounds the count and reports the cap honestly', () => {
    const plan = planSequence(0, 120, 30, 30);
    expect(plan.requestedCount).toBe(3601);
    expect(plan.capped).toBe(true);
    expect(plan.times).toHaveLength(600);
    expect(plan.times[599]).toBeCloseTo(120);
    expect(plan.fps).toBeCloseTo(599 / 120);
  });

  it('handles a zero-length range', () => {
    expect(planSequence(2, 2, 30, 10).times).toEqual([2]);
  });
});

describe('contactSheetLayout', () => {
  it('grows columns with the keyframe count', () => {
    expect(contactSheetLayout(1, 16 / 9).columns).toBe(1);
    expect(contactSheetLayout(4, 16 / 9).columns).toBe(2);
    expect(contactSheetLayout(9, 16 / 9).columns).toBe(3);
    expect(contactSheetLayout(12, 16 / 9).columns).toBe(4);
    const layout = contactSheetLayout(4, 16 / 9);
    expect(layout.rows).toBe(2);
    expect(layout.imageHeight).toBe(270);
    expect(layout.width).toBe(2 * 480 + 3 * 16);
  });
});

describe('wrapText', () => {
  const measure = (s: string) => s.length * 10;
  it('wraps on word boundaries and keeps paragraphs', () => {
    expect(wrapText('uno due tre quattro', 90, measure)).toEqual([
      'uno due',
      'tre',
      'quattro',
    ]);
    expect(wrapText('a\n\nb', 90, measure)).toEqual(['a', '', 'b']);
  });

  it('truncates with an ellipsis past maxLines', () => {
    const lines = wrapText('uno due tre quattro cinque', 90, measure, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]?.endsWith('…')).toBe(true);
  });
});

const annotation = (patch: Partial<Annotation>): Annotation => ({
  id: 'a1',
  type: 'line',
  points: [
    { x: 0.1, y: 0.2 },
    { x: 0.4, y: 0.2 },
  ],
  time: 1,
  endTime: 4,
  color: '#f5a623',
  ...patch,
});

describe('overlay-at-time selection', () => {
  it('includes only annotations inside their visibility window', () => {
    const all = [
      annotation({ id: 'a', time: 1, endTime: 4 }),
      annotation({ id: 'b', time: 5, endTime: null }),
      annotation({ id: 'c', time: 0, endTime: 0.5 }),
    ];
    expect(visibleAnnotations(all, 2).map((a) => a.id)).toEqual(['a']);
    expect(visibleAnnotations(all, 6).map((a) => a.id)).toEqual(['b']);
  });
});

const track: Track = {
  id: 't1',
  name: 'Palla',
  color: '#40c4ff',
  visible: true,
  samples: [
    { time: 0, point: { x: 0, y: 0 }, source: 'manual', confidence: 1 },
    { time: 1, point: { x: 0.3, y: 0 }, source: 'auto', confidence: 0.9 },
    { time: 2, point: { x: 0.6, y: 0 }, source: 'manual', confidence: 1 },
  ],
};

describe('buildSpreadsheetSheets', () => {
  it('mirrors the CSV columns with numeric cells', () => {
    const sheets = buildSpreadsheetSheets({
      annotations: [annotation({ text: 'attacco' })],
      keyframes: [{ id: 'k1', time: 2, comment: 'stacco' }],
      tracks: [track],
      homography: null,
      imageWidth: 1280,
      imageHeight: 720,
      fps: 30,
      smoothingWindow: 1,
      customTools: [{
        id: 'ct1',
        definition: {
          id: 'def1', name: 'Goniometro', color: '#40c4ff', lineWidth: 2.5, opacity: 1,
          points: [{ id: 'a', name: 'A' }, { id: 'v', name: 'V' }, { id: 'b', name: 'B' }],
          segments: [{ fromId: 'v', toId: 'a' }],
          angles: [{ vertexId: 'v', armAId: 'a', armBId: 'b' }],
        },
        points: [{ x: 0.5, y: 0.1 }, { x: 0.5, y: 0.5 }, { x: 0.9, y: 0.5 }],
        time: 1, endTime: null,
      }],
      sheetNames: { annotations: 'Annotazioni', keyframes: 'Keyframe', tracks: 'Tracce', angles: 'Angoli', segments: 'Segmenti', customTools: 'Strumenti' },
    });
    expect(sheets.map((s) => s.name)).toEqual(['Annotazioni', 'Keyframe', 'Tracce', 'Angoli', 'Segmenti', 'Strumenti']);
    const custom = sheets[5]?.rows ?? [];
    expect(custom).toHaveLength(3); // header + segment + angle
    expect(custom[2]?.[4]).toBe('angle');
    expect(custom[2]?.[6]).toBe(90);
    const ann = sheets[0]?.rows ?? [];
    expect(ann).toHaveLength(3); // header + 2 points
    expect(ann[1]?.[0]).toBe(1);
    expect(ann[1]?.[4]).toBe('attacco');
    // 0.3 * 1280 px line, uncalibrated.
    expect(ann[1]?.[8]).toBe(384);
    expect(ann[1]?.[9]).toBe('px');
    expect(ann[2]?.[8]).toBeNull();
    const keys = sheets[1]?.rows ?? [];
    expect(keys[1]).toEqual([2, '00:00:02.000', 'stacco']);
    const tracks = sheets[2]?.rows ?? [];
    expect(tracks).toHaveLength(4);
    expect(tracks[1]?.[3]).toBe(0); // frame
    expect(tracks[2]?.[12]).toBeCloseTo(0.3); // speed img/s
  });
});

describe('summarizeTracks', () => {
  it('computes path, speeds and units', () => {
    const [summary] = summarizeTracks([track], null, 1);
    expect(summary?.samples).toBe(3);
    expect(summary?.durationSec).toBe(2);
    expect(summary?.pathLength).toBeCloseTo(0.6);
    expect(summary?.maxSpeed).toBeCloseTo(0.3);
    expect(summary?.speedUnit).toBe('img/s');
    expect(summarizeTracks([{ ...track, samples: [] }], null, 1)).toEqual([]);
  });
});
