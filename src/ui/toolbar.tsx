// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Contextual annotation toolbar (maintainer first-use feedback,
 * 2026-12-18): tools grouped by purpose with labeled, collapsible
 * sections instead of one long scrolling list. The current mode's
 * tools come first; everything else sits behind a "more tools"
 * expander (the command palette remains the full index). Every
 * button is icon + short label with tooltip and shortcut, so a
 * first-time user is not left guessing at mystery icons.
 */

import { useState } from 'react';
import { useI18n, type TranslationKey } from '../i18n';
import { storageGet, storageSet } from '../platform/storage';

export type ToolId =
  | 'select' | 'pan' | 'marker' | 'line' | 'arrow' | 'cross' | 'angle'
  | 'ellipse' | 'rectangle' | 'polygon' | 'freehand' | 'text'
  | 'stopwatch' | 'counter' | 'spotlight' | 'grid' | 'custom' | 'eraser' | 'calibrate' | 'track';

export interface ToolDef {
  id: ToolId;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
  /** Single-letter keyboard shortcut (shown in tooltip). */
  shortcut: string;
}

export const TOOL_DEFS: readonly ToolDef[] = [
  { id: 'select', labelKey: 'tools.select', hintKey: 'tools.hintSelect', shortcut: 'V' },
  { id: 'pan', labelKey: 'tools.pan', hintKey: 'tools.hintPan', shortcut: 'H' },
  { id: 'eraser', labelKey: 'tools.eraser', hintKey: 'tools.hintEraser', shortcut: 'B' },
  { id: 'marker', labelKey: 'tools.marker', hintKey: 'tools.hintMarker', shortcut: 'M' },
  { id: 'line', labelKey: 'tools.line', hintKey: 'tools.hintLine', shortcut: 'L' },
  { id: 'arrow', labelKey: 'tools.arrow', hintKey: 'tools.hintArrow', shortcut: 'A' },
  { id: 'cross', labelKey: 'tools.cross', hintKey: 'tools.hintCross', shortcut: 'X' },
  { id: 'freehand', labelKey: 'tools.freehand', hintKey: 'tools.hintFreehand', shortcut: 'D' },
  { id: 'text', labelKey: 'tools.text', hintKey: 'tools.hintText', shortcut: 'T' },
  { id: 'ellipse', labelKey: 'tools.ellipse', hintKey: 'tools.hintEllipse', shortcut: 'E' },
  { id: 'rectangle', labelKey: 'tools.rectangle', hintKey: 'tools.hintRectangle', shortcut: 'R' },
  { id: 'polygon', labelKey: 'tools.polygon', hintKey: 'tools.hintPolygon', shortcut: 'P' },
  { id: 'angle', labelKey: 'tools.angle', hintKey: 'tools.hintAngle', shortcut: 'G' },
  { id: 'custom', labelKey: 'tools.custom', hintKey: 'tools.hintCustomNone', shortcut: 'U' },
  { id: 'stopwatch', labelKey: 'tools.stopwatch', hintKey: 'tools.hintStopwatch', shortcut: 'S' },
  { id: 'counter', labelKey: 'tools.counter', hintKey: 'tools.hintCounter', shortcut: 'N' },
  { id: 'spotlight', labelKey: 'tools.spotlight', hintKey: 'tools.hintSpotlight', shortcut: 'Q' },
  { id: 'grid', labelKey: 'tools.grid', hintKey: 'tools.hintGrid', shortcut: 'W' },
  { id: 'calibrate', labelKey: 'tools.calibrate', hintKey: 'calibration.dragHint', shortcut: 'Y' },
  { id: 'track', labelKey: 'tools.track', hintKey: 'tools.hintTrack', shortcut: 'J' },
];

export const TOOL_SHORTCUTS: Readonly<Record<string, ToolId>> = Object.fromEntries(
  TOOL_DEFS.map((def) => [def.shortcut.toLowerCase(), def.id]),
);

export interface ToolGroup {
  id: string;
  labelKey: TranslationKey;
  tools: readonly ToolId[];
  /** Collapsed by default until the user opens it once. */
  secondary?: boolean;
}

export const TOOL_GROUPS: readonly ToolGroup[] = [
  { id: 'select', labelKey: 'tools.groupSelect', tools: ['select', 'pan', 'eraser'] },
  { id: 'draw', labelKey: 'tools.groupDraw', tools: ['marker', 'line', 'arrow', 'cross', 'freehand', 'text'] },
  { id: 'shapes', labelKey: 'tools.groupShapes', tools: ['ellipse', 'rectangle', 'polygon', 'spotlight', 'grid'], secondary: true },
  { id: 'measure', labelKey: 'tools.groupMeasure', tools: ['angle', 'custom'] },
  { id: 'time', labelKey: 'tools.groupTime', tools: ['stopwatch', 'counter'], secondary: true },
  { id: 'track', labelKey: 'tools.groupTrack', tools: ['calibrate', 'track'] },
];

/** Group order per mode: the mode's own tools first. */
const MODE_GROUP_ORDER: Record<string, readonly string[]> = {
  observe: ['select', 'draw', 'shapes', 'measure', 'time', 'track'],
  annotate: ['select', 'draw', 'shapes', 'measure', 'time', 'track'],
  measure: ['track', 'select', 'measure', 'draw', 'shapes', 'time'],
  compare: ['select', 'draw', 'shapes', 'measure', 'time', 'track'],
  export: ['select', 'draw', 'shapes', 'measure', 'time', 'track'],
  capture: ['select', 'draw', 'shapes', 'measure', 'time', 'track'],
};

const OPEN_STATE_KEY = 'kinetika-tool-groups-open';

function loadOpenState(): Record<string, boolean> {
  try {
    const raw = storageGet(OPEN_STATE_KEY);
    if (raw) return JSON.parse(raw) as Record<string, boolean>;
  } catch {
    // Best effort.
  }
  return {};
}

/** Simple stroke icons (24x24), drawn in currentColor. */
const ICON_PATHS: Record<ToolId, string> = {
  select: 'M6 3l13 9-7 1.5L9 20z',
  pan: 'M12 3v18M3 12h18M12 3l-3 3m3-3l3 3M12 21l-3-3m3 3l3-3M3 12l3-3M3 12l3 3M21 12l-3-3m3 3l-3 3',
  eraser: 'M5 15l8-9 6 6-5 5H8l-3-2zM3 21h18',
  marker: 'M12 21s-6-5.5-6-10a6 6 0 1 1 12 0c0 4.5-6 10-6 10zM12 13a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  line: 'M5 19L19 5M5 19h.01M19 5h.01',
  arrow: 'M4 20L18 6M10 5h9v9',
  cross: 'M12 4v16M4 12h16',
  freehand: 'M4 18c4-1 3-8 7-8s3 5 6 4 3-6 3-6',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  ellipse: 'M12 5a8 7 0 1 0 0 14 8 7 0 0 0 0-14z',
  rectangle: 'M4 6h16v12H4z',
  polygon: 'M12 4l7 5-3 9H8L5 9z',
  angle: 'M4 20L20 20M4 20L16 6M9 20a7 7 0 0 1 3-5',
  custom: 'M5 5h6v6H5zM13 13h6v6h-6zM11 8h6M16 11v2',
  stopwatch: 'M12 8a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 12v4l3 2M9 3h6M12 3v5',
  counter: 'M5 5h14v14H5zM9 15V9l-2 2',
  spotlight: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  grid: 'M4 4h16v16H4zM4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16',
  calibrate: 'M4 20L8 6h8l4 14M6.5 13h11M12 6v14',
  track: 'M4 18c5-8 9-9 16-12M4 18h.01M9 13.5h.01M14 10h.01M20 6h.01',
};

function ToolIcon({ id }: { id: ToolId }) {
  return (
    <svg
      className="tool-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICON_PATHS[id]} />
    </svg>
  );
}

export interface ToolbarProps {
  mode: string;
  /** Tools relevant to the current mode, shown prominently. */
  modeTools: readonly ToolId[];
  activeTool: ToolId;
  disabled: boolean;
  onSelect: (tool: ToolId) => void;
}

export function Toolbar({ mode, modeTools, activeTool, disabled, onSelect }: ToolbarProps) {
  const { t } = useI18n();
  const [openState, setOpenState] = useState<Record<string, boolean>>(loadOpenState);
  const [moreOpen, setMoreOpen] = useState(false);

  const isOpen = (group: ToolGroup): boolean =>
    openState[group.id] ?? !group.secondary;
  const toggleGroup = (group: ToolGroup) => {
    setOpenState((prev) => {
      const next = { ...prev, [group.id]: !(prev[group.id] ?? !group.secondary) };
      try {
        storageSet(OPEN_STATE_KEY, JSON.stringify(next));
      } catch {
        // Best effort.
      }
      return next;
    });
  };

  const defOf = (id: ToolId): ToolDef =>
    TOOL_DEFS.find((def) => def.id === id) as ToolDef;

  const renderButton = (id: ToolId) => {
    const def = defOf(id);
    const active = activeTool === id;
    return (
      <button
        key={id}
        type="button"
        className={active ? 'tool-button active' : 'tool-button'}
        aria-pressed={active}
        disabled={disabled}
        title={`${t(def.labelKey)} (${def.shortcut}) — ${t(def.hintKey)}`}
        onClick={() => onSelect(id)}
      >
        <ToolIcon id={id} />
        <span className="tool-button-label">{t(def.labelKey)}</span>
      </button>
    );
  };

  const order = MODE_GROUP_ORDER[mode] ?? MODE_GROUP_ORDER.annotate as readonly string[];
  const groups = order
    .map((id) => TOOL_GROUPS.find((group) => group.id === id) as ToolGroup)
    .map((group) => ({
      group,
      tools: group.tools.filter((id) => modeTools.includes(id)),
    }))
    .filter((entry) => entry.tools.length > 0);
  const moreTools = TOOL_DEFS
    .map((def) => def.id)
    .filter((id) => !modeTools.includes(id));

  return (
    <div className="toolbar">
      {groups.map(({ group, tools }) => {
        const open = isOpen(group) || tools.includes(activeTool);
        return (
          <div className="tool-group" key={group.id}>
            <button
              type="button"
              className="tool-group-header"
              aria-expanded={open}
              onClick={() => toggleGroup(group)}
            >
              <span>{t(group.labelKey)}</span>
              <span aria-hidden="true">{open ? '▾' : '▸'}</span>
            </button>
            {open && <div className="tool-grid">{tools.map(renderButton)}</div>}
          </div>
        );
      })}
      {moreTools.length > 0 && (
        <div className="tool-group">
          <button
            type="button"
            className="tool-group-header"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            <span>{t('tools.moreTools')}</span>
            <span aria-hidden="true">{moreOpen ? '▾' : '▸'}</span>
          </button>
          {moreOpen && <div className="tool-grid">{moreTools.map(renderButton)}</div>}
        </div>
      )}
    </div>
  );
}
