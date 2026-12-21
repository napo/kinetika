// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure model for the Results table (maintainer, 2026-12-21): rows are
 * tracks/flights, sortable by column, filterable by text and type,
 * selectable individually or in bulk for deletion, and paginated.
 * Ball tracks stay pinned first in the default sort so a flight is
 * never lost among person rows; any explicit column sort takes over.
 */

import { isBallTrack, type Track, type TrackKind } from './tracks';

export type ResultsSortKey =
  | 'pinned'
  | 'name'
  | 'type'
  | 'samples'
  | 'duration'
  | 'residual'
  | 'confidence'
  | 'path'
  | 'maxSpeed';

export type ResultsTypeFilter = 'all' | TrackKind;

export interface ResultsRow {
  id: string;
  name: string;
  type: TrackKind;
  isBall: boolean;
  samples: number;
  /** Last minus first sample time, seconds (0 with <2 samples). */
  duration: number;
  /** Ball-flight fit residual px, null when not a fitted flight. */
  residual: number | null;
  /** Flight mean confidence, else mean sample confidence, else null. */
  confidence: number | null;
  /** Path length in the caller's unit (m calibrated, normalized else). */
  path: number;
  /** Max speed in the caller's unit/s, null when not computable. */
  maxSpeed: number | null;
  /** Samples outside the calibrated plane (speed not valid there). */
  invalidCount: number;
  /** Flight segment count for stitched ball tracks (0 otherwise). */
  segments: number;
}

export interface ResultsPrefs {
  sortKey: ResultsSortKey;
  sortDir: 'asc' | 'desc';
  typeFilter: ResultsTypeFilter;
  pageSize: number;
}

export const DEFAULT_RESULTS_PREFS: ResultsPrefs = {
  sortKey: 'pinned',
  sortDir: 'asc',
  typeFilter: 'all',
  pageSize: 10,
};

export const RESULTS_PAGE_SIZES = [5, 10, 25, 50] as const;

const SORT_KEYS: ResultsSortKey[] = [
  'pinned', 'name', 'type', 'samples', 'duration',
  'residual', 'confidence', 'path', 'maxSpeed',
];

/** Defensive parse of persisted prefs; unknown values fall back. */
export function parseResultsPrefs(raw: string | null): ResultsPrefs {
  if (!raw) return { ...DEFAULT_RESULTS_PREFS };
  try {
    const data = JSON.parse(raw) as Partial<ResultsPrefs>;
    return {
      sortKey: SORT_KEYS.includes(data.sortKey as ResultsSortKey)
        ? (data.sortKey as ResultsSortKey)
        : DEFAULT_RESULTS_PREFS.sortKey,
      sortDir: data.sortDir === 'desc' ? 'desc' : 'asc',
      typeFilter: ['all', 'ball', 'person', 'generic'].includes(
        data.typeFilter as string,
      )
        ? (data.typeFilter as ResultsTypeFilter)
        : 'all',
      pageSize: (RESULTS_PAGE_SIZES as readonly number[]).includes(
        data.pageSize as number,
      )
        ? (data.pageSize as number)
        : DEFAULT_RESULTS_PREFS.pageSize,
    };
  } catch {
    return { ...DEFAULT_RESULTS_PREFS };
  }
}

export function resultsRow(
  track: Track,
  metrics: { path: number; maxSpeed: number | null; invalidCount: number },
): ResultsRow {
  const times = track.samples.map((sample) => sample.time);
  const confidences = track.samples
    .map((sample) => sample.confidence)
    .filter(Number.isFinite);
  return {
    id: track.id,
    name: track.name,
    type: track.kind ?? (isBallTrack(track) ? 'ball' : 'generic'),
    isBall: isBallTrack(track),
    samples: track.samples.length,
    duration: times.length >= 2 ? Math.max(...times) - Math.min(...times) : 0,
    residual: track.flight ? track.flight.residualPx : null,
    confidence: track.flight
      ? track.flight.meanConfidence
      : confidences.length > 0
        ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
        : null,
    path: metrics.path,
    maxSpeed: metrics.maxSpeed,
    invalidCount: metrics.invalidCount,
    segments: track.flight?.segments?.length ?? 0,
  };
}

/** Text (name) + type filter; text match is case-insensitive. */
export function filterResultsRows(
  rows: readonly ResultsRow[],
  text: string,
  typeFilter: ResultsTypeFilter,
): ResultsRow[] {
  const needle = text.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (typeFilter === 'all' || row.type === typeFilter) &&
      (needle === '' || row.name.toLowerCase().includes(needle)),
  );
}

function compareNullable(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1; // nulls last, either direction applied outside
  if (b === null) return -1;
  return a - b;
}

/**
 * Sort rows. 'pinned' keeps ball first then original order (the
 * default). Explicit keys sort by value with name as tie-break;
 * null residual/confidence/speed always sink to the bottom.
 */
export function sortResultsRows(
  rows: readonly ResultsRow[],
  sortKey: ResultsSortKey,
  sortDir: 'asc' | 'desc',
): ResultsRow[] {
  const sign = sortDir === 'desc' ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      if (sortKey === 'pinned') {
        if (a.row.isBall !== b.row.isBall) return a.row.isBall ? -1 : 1;
        return a.index - b.index;
      }
      let cmp = 0;
      switch (sortKey) {
        case 'name':
          cmp = a.row.name.localeCompare(b.row.name);
          break;
        case 'type':
          cmp = a.row.type.localeCompare(b.row.type);
          break;
        case 'samples':
          cmp = a.row.samples - b.row.samples;
          break;
        case 'duration':
          cmp = a.row.duration - b.row.duration;
          break;
        case 'residual':
          cmp = compareNullable(a.row.residual, b.row.residual);
          if (a.row.residual === null || b.row.residual === null) return cmp;
          break;
        case 'confidence':
          cmp = compareNullable(a.row.confidence, b.row.confidence);
          if (a.row.confidence === null || b.row.confidence === null) return cmp;
          break;
        case 'path':
          cmp = a.row.path - b.row.path;
          break;
        case 'maxSpeed':
          cmp = compareNullable(a.row.maxSpeed, b.row.maxSpeed);
          if (a.row.maxSpeed === null || b.row.maxSpeed === null) return cmp;
          break;
      }
      if (cmp !== 0) return cmp * sign;
      return a.row.name.localeCompare(b.row.name) || a.index - b.index;
    })
    .map((entry) => entry.row);
}

export interface ResultsPage {
  pageRows: ResultsRow[];
  /** Clamped 1-based page actually shown. */
  page: number;
  pageCount: number;
  total: number;
}

export function paginateResultsRows(
  rows: readonly ResultsRow[],
  page: number,
  pageSize: number,
): ResultsPage {
  const size = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const clamped = Math.min(Math.max(1, page), pageCount);
  return {
    pageRows: rows.slice((clamped - 1) * size, clamped * size),
    page: clamped,
    pageCount,
    total: rows.length,
  };
}

/** Toggle one id in a selection set (returns a new set). */
export function toggleSelection(
  selected: ReadonlySet<string>,
  id: string,
): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Add every id (select page / select all filtered) to the selection. */
export function selectIds(
  selected: ReadonlySet<string>,
  ids: readonly string[],
): Set<string> {
  const next = new Set(selected);
  for (const id of ids) next.add(id);
  return next;
}

/** Drop ids that no longer exist (after deletion or filter changes). */
export function pruneSelection(
  selected: ReadonlySet<string>,
  existingIds: readonly string[],
): Set<string> {
  const existing = new Set(existingIds);
  return new Set([...selected].filter((id) => existing.has(id)));
}
