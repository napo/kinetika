// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  filterResultsRows,
  paginateResultsRows,
  parseResultsPrefs,
  pruneSelection,
  resultsRow,
  selectIds,
  sortResultsRows,
  toggleSelection,
  type ResultsRow,
} from './resultsTable';
import type { Track } from './tracks';

function track(partial: Partial<Track>): Track {
  return {
    id: 't1', name: 'Track', color: '#fff', visible: true, samples: [],
    ...partial,
  };
}

function row(partial: Partial<ResultsRow>): ResultsRow {
  return {
    id: 'r', name: 'Row', type: 'generic', isBall: false, samples: 0,
    duration: 0, residual: null, confidence: null, path: 0,
    maxSpeed: null, invalidCount: 0, segments: 0, ...partial,
  };
}

describe('resultsRow', () => {
  it('derives duration, mean confidence and flight diagnostics', () => {
    const ball = resultsRow(
      track({
        kind: 'ball',
        samples: [
          { time: 2, point: { x: 0, y: 0 }, source: 'auto', confidence: 0.8 },
          { time: 3.5, point: { x: 0, y: 0 }, source: 'auto', confidence: 0.6 },
        ],
        flight: {
          measuredPoints: 2, durationSeconds: 1.5, residualPx: 4.7,
          meanConfidence: 0.81, gravityPx: 900,
          segments: [
            { measuredPoints: 1, durationSeconds: 0.7, residualPx: 3, meanConfidence: 0.9, gravityPx: 900 },
            { measuredPoints: 1, durationSeconds: 0.8, residualPx: 6, meanConfidence: 0.7, gravityPx: 900 },
          ],
        },
      }),
      { path: 1.2, maxSpeed: 3, invalidCount: 0 },
    );
    expect(ball.type).toBe('ball');
    expect(ball.duration).toBe(1.5);
    expect(ball.residual).toBe(4.7);
    expect(ball.confidence).toBe(0.81);
    expect(ball.segments).toBe(2);
  });

  it('falls back to mean sample confidence and generic type', () => {
    const manual = resultsRow(
      track({
        samples: [
          { time: 0, point: { x: 0, y: 0 }, source: 'manual', confidence: 1 },
          { time: 1, point: { x: 0, y: 0 }, source: 'manual', confidence: 0.5 },
        ],
      }),
      { path: 0, maxSpeed: null, invalidCount: 2 },
    );
    expect(manual.type).toBe('generic');
    expect(manual.confidence).toBe(0.75);
    expect(manual.residual).toBeNull();
  });
});

describe('filterResultsRows', () => {
  const rows = [
    row({ id: 'a', name: 'Palla (movimento) 1', type: 'ball', isBall: true }),
    row({ id: 'b', name: 'Persona 1', type: 'person' }),
    row({ id: 'c', name: 'Persona 2', type: 'person' }),
  ];
  it('filters by text case-insensitively and by type', () => {
    expect(filterResultsRows(rows, 'palla', 'all').map((r) => r.id)).toEqual(['a']);
    expect(filterResultsRows(rows, 'PERSONA', 'person')).toHaveLength(2);
    expect(filterResultsRows(rows, '', 'ball').map((r) => r.id)).toEqual(['a']);
    expect(filterResultsRows(rows, 'zzz', 'all')).toEqual([]);
  });
});

describe('sortResultsRows', () => {
  const rows = [
    row({ id: 'p1', name: 'Persona 1', type: 'person', samples: 30, residual: null, confidence: 0.9 }),
    row({ id: 'ball', name: 'Palla 1', type: 'ball', isBall: true, samples: 7, residual: 4.7, confidence: 0.81 }),
    row({ id: 'p2', name: 'Persona 2', type: 'person', samples: 10, residual: null, confidence: 0.5 }),
  ];
  it('pinned default keeps ball first, rest in original order', () => {
    expect(sortResultsRows(rows, 'pinned', 'asc').map((r) => r.id))
      .toEqual(['ball', 'p1', 'p2']);
  });
  it('sorts numerically asc/desc with name tie-break', () => {
    expect(sortResultsRows(rows, 'samples', 'asc').map((r) => r.id))
      .toEqual(['ball', 'p2', 'p1']);
    expect(sortResultsRows(rows, 'samples', 'desc').map((r) => r.id))
      .toEqual(['p1', 'p2', 'ball']);
    expect(sortResultsRows(rows, 'name', 'asc').map((r) => r.id))
      .toEqual(['ball', 'p1', 'p2']);
  });
  it('null residual/confidence sink last in both directions', () => {
    expect(sortResultsRows(rows, 'residual', 'asc')[0]?.id).toBe('ball');
    expect(sortResultsRows(rows, 'residual', 'desc')[0]?.id).toBe('ball');
    const withNull = [...rows, row({ id: 'x', name: 'X', confidence: null })];
    expect(sortResultsRows(withNull, 'confidence', 'desc').at(-1)?.id).toBe('x');
    expect(sortResultsRows(withNull, 'confidence', 'asc').at(-1)?.id).toBe('x');
  });
});

describe('paginateResultsRows', () => {
  const rows = Array.from({ length: 23 }, (_, i) => row({ id: `r${i}` }));
  it('pages and clamps out-of-range pages', () => {
    expect(paginateResultsRows(rows, 1, 10).pageRows).toHaveLength(10);
    const last = paginateResultsRows(rows, 99, 10);
    expect(last.page).toBe(3);
    expect(last.pageCount).toBe(3);
    expect(last.pageRows).toHaveLength(3);
    expect(paginateResultsRows([], 5, 10)).toEqual({
      pageRows: [], page: 1, pageCount: 1, total: 0,
    });
  });
});

describe('selection helpers', () => {
  it('toggles, selects page/all and prunes deleted ids', () => {
    let selected = toggleSelection(new Set(), 'a');
    selected = selectIds(selected, ['b', 'c']);
    expect([...selected].sort()).toEqual(['a', 'b', 'c']);
    selected = toggleSelection(selected, 'b');
    expect([...selected].sort()).toEqual(['a', 'c']);
    expect([...pruneSelection(selected, ['c', 'd'])]).toEqual(['c']);
  });
});

describe('parseResultsPrefs', () => {
  it('accepts valid prefs and falls back on garbage', () => {
    expect(parseResultsPrefs(null).sortKey).toBe('pinned');
    expect(parseResultsPrefs('not json').pageSize).toBe(10);
    const parsed = parseResultsPrefs(JSON.stringify({
      sortKey: 'confidence', sortDir: 'desc', typeFilter: 'ball', pageSize: 25,
    }));
    expect(parsed).toEqual({
      sortKey: 'confidence', sortDir: 'desc', typeFilter: 'ball', pageSize: 25,
    });
    expect(parseResultsPrefs(JSON.stringify({ sortKey: 'nope', pageSize: 7 })))
      .toMatchObject({ sortKey: 'pinned', pageSize: 10 });
  });
});
