// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Results as a table (maintainer, 2026-12-21): sortable columns,
 * text/type filter, checkbox selection (page / all filtered /
 * individual) with bulk delete, and pagination. Default sort keeps
 * ball flights pinned first; clicking a row highlights the track
 * on the video. Sort/filter/page-size prefs persist locally.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_RESULTS_PREFS,
  RESULTS_PAGE_SIZES,
  filterResultsRows,
  paginateResultsRows,
  parseResultsPrefs,
  pruneSelection,
  selectIds,
  sortResultsRows,
  toggleSelection,
  type ResultsPrefs,
  type ResultsRow,
  type ResultsSortKey,
  type ResultsTypeFilter,
} from '../core/resultsTable';
import type { TranslationKey } from '../i18n';
import type { TrackKind, TrackVisibilityMode } from '../core/tracks';

export interface ResultsTableRow extends ResultsRow {
  color: string;
  /** Per-track override; null = follow the global mode. */
  visibilityMode: TrackVisibilityMode | null;
}

export const VISIBILITY_LABELS: Record<TrackVisibilityMode, TranslationKey> = {
  always: 'tracks.visibilityAlways',
  interval: 'tracks.visibilityInterval',
  near: 'tracks.visibilityNear',
  hidden: 'tracks.visibilityHidden',
};

export interface ResultsTableProps {
  rows: ResultsTableRow[];
  selectedTrackId: string | null;
  /** Unit labels for path / max-speed columns. */
  pathUnit: string;
  speedUnit: string;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  onRowClick: (id: string) => void;
  /** Global visibility mode for tracks without an override. */
  globalVisibility: TrackVisibilityMode;
  onGlobalVisibility: (mode: TrackVisibilityMode) => void;
  onVisibilityMode: (id: string, mode: TrackVisibilityMode | null) => void;
  onColor: (id: string, color: string) => void;
  onDeleteMany: (ids: string[]) => void;
}

const PREFS_KEY = 'kinetika-results-table-v1';

const COLUMNS: { key: ResultsSortKey; label: TranslationKey }[] = [
  { key: 'name', label: 'results.colName' },
  { key: 'type', label: 'results.colType' },
  { key: 'samples', label: 'results.colSamples' },
  { key: 'duration', label: 'results.colDuration' },
  { key: 'residual', label: 'results.colResidual' },
  { key: 'confidence', label: 'results.colConfidence' },
  { key: 'path', label: 'results.colPath' },
  { key: 'maxSpeed', label: 'results.colMaxSpeed' },
];

const TYPE_LABELS: Record<TrackKind, TranslationKey> = {
  ball: 'results.typeBall',
  person: 'results.typePerson',
  generic: 'results.typeGeneric',
};

function loadPrefs(): ResultsPrefs {
  try {
    return parseResultsPrefs(window.localStorage.getItem(PREFS_KEY));
  } catch {
    return { ...DEFAULT_RESULTS_PREFS };
  }
}

export function ResultsTable(props: ResultsTableProps) {
  const { t } = props;
  const [prefs, setPrefs] = useState<ResultsPrefs>(loadPrefs);
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const pageCheckboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Storage unavailable: prefs simply do not persist.
    }
  }, [prefs]);

  // Selection never points at deleted rows.
  useEffect(() => {
    setSelected((current) =>
      pruneSelection(current, props.rows.map((row) => row.id)),
    );
  }, [props.rows]);

  const filtered = useMemo(
    () => filterResultsRows(props.rows, text, prefs.typeFilter),
    [props.rows, text, prefs.typeFilter],
  );
  const sorted = useMemo(
    () => sortResultsRows(filtered, prefs.sortKey, prefs.sortDir),
    [filtered, prefs.sortKey, prefs.sortDir],
  );
  const { pageRows, page: shownPage, pageCount, total } = paginateResultsRows(
    sorted, page, prefs.pageSize,
  );
  const rowById = useMemo(
    () => new Map(props.rows.map((row) => [row.id, row])),
    [props.rows],
  );
  const pageIds = pageRows.map((row) => row.id);
  const pageSelected = pageIds.filter((id) => selected.has(id)).length;

  useEffect(() => {
    if (pageCheckboxRef.current) {
      pageCheckboxRef.current.indeterminate =
        pageSelected > 0 && pageSelected < pageIds.length;
    }
  }, [pageSelected, pageIds.length]);

  const toggleSort = (key: ResultsSortKey) => {
    setPrefs((current) =>
      current.sortKey === key
        ? { ...current, sortDir: current.sortDir === 'asc' ? 'desc' : 'asc' }
        : { ...current, sortKey: key, sortDir: 'asc' },
    );
    setPage(1);
  };

  const deleteSelected = () => {
    const ids = [...selected];
    if (ids.length === 0) return;
    if (!window.confirm(t('results.deleteConfirm', { count: ids.length }))) return;
    props.onDeleteMany(ids);
    setSelected(new Set());
  };

  const fmt = (value: number | null, digits: number) =>
    value === null ? '—' : value.toFixed(digits);

  return (
    <div className="results-table-wrap">
      <div className="results-table-controls">
        <input
          type="search"
          value={text}
          placeholder={t('results.filter')}
          aria-label={t('results.filter')}
          onChange={(e) => {
            setText(e.target.value);
            setPage(1);
          }}
        />
        <select
          value={prefs.typeFilter}
          aria-label={t('results.colType')}
          onChange={(e) => {
            setPrefs((current) => ({
              ...current,
              typeFilter: e.target.value as ResultsTypeFilter,
            }));
            setPage(1);
          }}
        >
          <option value="all">{t('results.typeAll')}</option>
          <option value="ball">{t('results.typeBall')}</option>
          <option value="person">{t('results.typePerson')}</option>
          <option value="generic">{t('results.typeGeneric')}</option>
        </select>
        <select
          value={prefs.sortKey}
          aria-label={t('results.sortPinned')}
          onChange={(e) => toggleSort(e.target.value as ResultsSortKey)}
        >
          <option value="pinned">{t('results.sortPinned')}</option>
          {COLUMNS.map((column) => (
            <option key={column.key} value={column.key}>
              {t(column.label)}
            </option>
          ))}
        </select>
      </div>
      <div className="results-table-actions">
        <button
          type="button"
          onClick={() => setSelected((current) => selectIds(current, pageIds))}
        >
          {t('results.selectPage')}
        </button>
        <button
          type="button"
          onClick={() =>
            setSelected((current) =>
              selectIds(current, sorted.map((row) => row.id)),
            )
          }
        >
          {t('results.selectAll')}
        </button>
        <span role="status">{t('results.selectedCount', { count: selected.size })}</span>
        <button
          type="button"
          className="danger"
          disabled={selected.size === 0}
          onClick={deleteSelected}
        >
          {t('results.deleteSelected', { count: selected.size })}
        </button>
      </div>
      <div className="results-table-actions">
        <label className="field">
          {t('tracks.visibilityGlobal')}
          <select
            value={props.globalVisibility}
            aria-label={t('tracks.visibilityGlobal')}
            onChange={(e) =>
              props.onGlobalVisibility(e.target.value as TrackVisibilityMode)
            }
          >
            {(Object.keys(VISIBILITY_LABELS) as TrackVisibilityMode[]).map((mode) => (
              <option key={mode} value={mode}>{t(VISIBILITY_LABELS[mode])}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="danger"
          disabled={props.rows.length === 0}
          onClick={() => {
            if (!window.confirm(t('results.deleteAllConfirm', { count: props.rows.length }))) return;
            props.onDeleteMany(props.rows.map((row) => row.id));
            setSelected(new Set());
          }}
        >
          {t('results.deleteAll', { count: props.rows.length })}
        </button>
      </div>
      <p className="hint-text">{t('tracks.visibilityGlobalHint')}</p>
      <p className="hint-text">{t('results.rowHint')}</p>
      <div className="results-table-scroll">
        <table className="results-table">
          <thead>
            <tr>
              <th scope="col">
                <input
                  ref={pageCheckboxRef}
                  type="checkbox"
                  checked={pageIds.length > 0 && pageSelected === pageIds.length}
                  aria-label={t('results.selectPage')}
                  title={t('results.selectPage')}
                  onChange={(e) =>
                    setSelected((current) =>
                      e.target.checked
                        ? selectIds(current, pageIds)
                        : new Set([...current].filter((id) => !pageIds.includes(id))),
                    )
                  }
                />
              </th>
              {COLUMNS.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={
                    prefs.sortKey === column.key
                      ? prefs.sortDir === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : undefined
                  }
                >
                  <button
                    type="button"
                    className="results-sort-button"
                    onClick={() => toggleSort(column.key)}
                  >
                    {t(column.label)}
                    {column.key === 'path' && ` (${props.pathUnit})`}
                    {column.key === 'maxSpeed' && ` (${props.speedUnit})`}
                    {prefs.sortKey === column.key &&
                      (prefs.sortDir === 'asc' ? ' ▲' : ' ▼')}
                  </button>
                </th>
              ))}
              <th scope="col">{t('tracks.visible')}</th>
              <th scope="col">{t('tools.color')}</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((sortedRow) => {
              const row = rowById.get(sortedRow.id) ?? (sortedRow as ResultsTableRow);
              return (
                <tr
                  key={row.id}
                  className={[
                    row.id === props.selectedTrackId ? 'selected' : '',
                    row.isBall ? 'ball-track' : '',
                  ].join(' ').trim()}
                  onClick={() => props.onRowClick(row.id)}
                >
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selected.has(row.id)}
                      aria-label={t('results.selectRow', { name: row.name })}
                      onChange={() =>
                        setSelected((current) => toggleSelection(current, row.id))
                      }
                    />
                  </td>
                  <td className="results-name">
                    <span
                      className={row.isBall ? 'ball-dot' : 'annotation-dot'}
                      style={{ background: row.color }}
                      aria-hidden="true"
                    />
                    {row.name}
                    {row.segments > 1 && ` (${row.segments})`}
                    {row.invalidCount > 0 && (
                      <span
                        className="plane-invalid-warning"
                        title={t('tracks.planeInvalid', { count: row.invalidCount })}
                      >
                        {' ⚠'}
                      </span>
                    )}
                  </td>
                  <td>{t(TYPE_LABELS[row.type])}</td>
                  <td>{row.samples}</td>
                  <td>{row.duration.toFixed(2)}</td>
                  <td>{fmt(row.residual, 1)}</td>
                  <td>{fmt(row.confidence, 2)}</td>
                  <td>{row.path.toFixed(2)}</td>
                  <td>{fmt(row.maxSpeed, 2)}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <select
                      value={row.visibilityMode ?? 'follow'}
                      aria-label={t('tracks.visibilityFor', { name: row.name })}
                      title={t('tracks.visibilityFor', { name: row.name })}
                      onChange={(e) =>
                        props.onVisibilityMode(
                          row.id,
                          e.target.value === 'follow'
                            ? null
                            : (e.target.value as TrackVisibilityMode),
                        )
                      }
                    >
                      <option value="follow">{t('tracks.visibilityFollow')}</option>
                      {(Object.keys(VISIBILITY_LABELS) as TrackVisibilityMode[]).map((mode) => (
                        <option key={mode} value={mode}>{t(VISIBILITY_LABELS[mode])}</option>
                      ))}
                    </select>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="color"
                      value={row.color}
                      aria-label={t('tools.color')}
                      onChange={(e) => props.onColor(row.id, e.target.value)}
                    />
                  </td>
                </tr>
              );
            })}
            {pageRows.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length + 3}>{t('results.noRows')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="results-table-pager">
        <button
          type="button"
          disabled={shownPage <= 1}
          aria-label={t('results.prevPage')}
          onClick={() => setPage(shownPage - 1)}
        >
          ‹
        </button>
        <span role="status">
          {t('results.pageInfo', { page: shownPage, pages: pageCount, total })}
        </span>
        <button
          type="button"
          disabled={shownPage >= pageCount}
          aria-label={t('results.nextPage')}
          onClick={() => setPage(shownPage + 1)}
        >
          ›
        </button>
        <label className="field">
          {t('results.pageSize')}
          <select
            value={prefs.pageSize}
            onChange={(e) => {
              setPrefs((current) => ({
                ...current,
                pageSize: Number(e.target.value),
              }));
              setPage(1);
            }}
          >
            {RESULTS_PAGE_SIZES.map((size) => (
              <option key={size} value={size}>{size}</option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
