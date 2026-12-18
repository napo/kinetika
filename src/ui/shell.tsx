// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Phase 6a shell components: work modes, the slim tool rail, the
 * command palette and the observation (view) panel. The stage stays the
 * protagonist; the rail switches modes, the inspector shows only what
 * the current mode needs, and every action is also reachable through
 * the palette. All strings come from the i18n dictionaries.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { TranslationKey } from '../i18n';
import { isDefaultView, type ViewState } from '../core/viewTransform';

export type Mode = 'observe' | 'annotate' | 'measure' | 'compare' | 'export' | 'capture';

export type Translate = (
  key: TranslationKey,
  vars?: Record<string, string | number>,
) => string;

export const MODES: readonly {
  id: Mode;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
}[] = [
  { id: 'observe', labelKey: 'modes.observe', hintKey: 'modes.observeHint' },
  { id: 'annotate', labelKey: 'modes.annotate', hintKey: 'modes.annotateHint' },
  { id: 'measure', labelKey: 'modes.measure', hintKey: 'modes.measureHint' },
  { id: 'compare', labelKey: 'modes.compare', hintKey: 'modes.compareHint' },
  { id: 'export', labelKey: 'modes.export', hintKey: 'modes.exportHint' },
  { id: 'capture', labelKey: 'modes.capture', hintKey: 'modes.captureHint' },
];

function ModeIcon({ mode }: { mode: Mode }) {
  const common = {
    width: 20,
    height: 20,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (mode) {
    case 'observe':
      return (
        <svg {...common}>
          <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case 'annotate':
      return (
        <svg {...common}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      );
    case 'measure':
      return (
        <svg {...common}>
          <path d="M3 17 17 3l4 4L7 21l-4-4Z" />
          <path d="m8 16 1.5 1.5M11 13l1.5 1.5M14 10l1.5 1.5" />
        </svg>
      );
    case 'compare':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="8" height="14" rx="1.5" />
          <rect x="13" y="5" width="8" height="14" rx="1.5" />
        </svg>
      );
    case 'export':
      return (
        <svg {...common}>
          <path d="M12 3v12" />
          <path d="m7 10 5 5 5-5" />
          <path d="M4 21h16" />
        </svg>
      );
    case 'capture':
      return (
        <svg {...common}>
          <rect x="3" y="7" width="13" height="11" rx="2" />
          <path d="m16 11 5-3v9l-5-3" />
          <circle cx="9.5" cy="12.5" r="2.5" />
        </svg>
      );
  }
}

export interface RailProps {
  mode: Mode;
  onMode: (mode: Mode) => void;
  onPalette: () => void;
  onFocus: () => void;
  /** Phase 9a library home (recents, favorites, last session). */
  libraryOpen: boolean;
  onLibrary: () => void;
  t: Translate;
}

/** Slim left rail: mode switcher plus palette/focus shortcuts. */
export function Rail({ mode, onMode, onPalette, onFocus, libraryOpen, onLibrary, t }: RailProps) {
  return (
    <nav className="rail" aria-label={t('modes.label')}>
      <button
        type="button"
        className={`rail-button${libraryOpen ? ' active' : ''}`}
        title={t('library.title')}
        aria-pressed={libraryOpen}
        onClick={onLibrary}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m3 10 9-7 9 7" />
          <path d="M5 9v11h14V9" />
          <path d="M9 20v-6h6v6" />
        </svg>
        <span>{t('library.open')}</span>
      </button>
      {MODES.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`rail-button${mode === item.id && !libraryOpen ? ' active' : ''}`}
          title={`${t(item.labelKey)} - ${t(item.hintKey)}`}
          aria-pressed={mode === item.id && !libraryOpen}
          onClick={() => onMode(item.id)}
        >
          <ModeIcon mode={item.id} />
          <span>{t(item.labelKey)}</span>
        </button>
      ))}
      <div className="rail-spacer" />
      <button
        type="button"
        className="rail-button"
        title={t('shell.paletteTitle')}
        onClick={onPalette}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <span>{t('shell.palette')}</span>
      </button>
      <button
        type="button"
        className="rail-button"
        title={t('shell.focusTitle')}
        onClick={onFocus}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        </svg>
        <span>{t('shell.focus')}</span>
      </button>
    </nav>
  );
}

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  disabled?: boolean;
  run: () => void;
}

export interface CommandPaletteProps {
  commands: PaletteCommand[];
  onClose: () => void;
  t: Translate;
}

/** Searchable command palette (Ctrl/Cmd+K): filter, arrows, Enter, Esc. */
export function CommandPalette({ commands, onClose, t }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const enabled = commands.filter((command) => !command.disabled);
    if (!needle) return enabled;
    return enabled.filter(
      (command) =>
        command.label.toLowerCase().includes(needle) ||
        command.id.toLowerCase().includes(needle),
    );
  }, [commands, query]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  const choose = (command: PaletteCommand | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-label={t('palette.label')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder={t('palette.placeholder')}
          aria-label={t('palette.label')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(i + 1, matches.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(matches[index]);
            }
          }}
        />
        <ul className="palette-list">
          {matches.length === 0 && (
            <li className="palette-empty">{t('palette.empty')}</li>
          )}
          {matches.map((command, i) => (
            <li key={command.id}>
              <button
                type="button"
                className={i === index ? 'palette-item active' : 'palette-item'}
                onMouseEnter={() => setIndex(i)}
                onClick={() => choose(command)}
              >
                <span>{command.label}</span>
                {command.hint && <span className="palette-hint">{command.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export interface ObservationPanelProps {
  view: ViewState;
  disabled: boolean;
  onZoomStep: (factor: number) => void;
  onResetView: () => void;
  onMirror: () => void;
  onRotate: (direction: 1 | -1) => void;
  onAdjust: (patch: Partial<ViewState>) => void;
  t: Translate;
}

/** Zoom/pan/mirror/rotate/brightness/contrast for the active pane. */
export function ObservationPanel({
  view,
  disabled,
  onZoomStep,
  onResetView,
  onMirror,
  onRotate,
  onAdjust,
  t,
}: ObservationPanelProps) {
  return (
    <section aria-label={t('observe.title')}>
      <h2>{t('observe.title')}</h2>
      <div className="tool-options">
        <div className="group" role="group" aria-label={t('observe.zoom')}>
          <button
            type="button"
            disabled={disabled || view.zoom <= 1}
            onClick={() => onZoomStep(1 / 1.5)}
            title={t('observe.zoomOut')}
          >
            −
          </button>
          <span className="view-state">
            {t('observe.viewState', {
              zoom: view.zoom.toFixed(2).replace(/\.?0+$/, ''),
              rotation: view.rotation,
            })}
          </span>
          <button
            type="button"
            disabled={disabled || view.zoom >= 8}
            onClick={() => onZoomStep(1.5)}
            title={t('observe.zoomIn')}
          >
            +
          </button>
        </div>
        <label className="field">
          {t('observe.zoom')}
          <input
            type="range"
            min={1}
            max={8}
            step={0.05}
            value={view.zoom}
            disabled={disabled}
            onChange={(e) => onAdjust({ zoom: Number(e.target.value) })}
          />
        </label>
        <div className="group">
          <button
            type="button"
            className={view.mirror ? 'active' : ''}
            disabled={disabled}
            onClick={onMirror}
            aria-pressed={view.mirror}
          >
            {t('observe.mirror')}
          </button>
          <button type="button" disabled={disabled} onClick={() => onRotate(-1)}>
            {t('observe.rotateLeft')}
          </button>
          <button type="button" disabled={disabled} onClick={() => onRotate(1)}>
            {t('observe.rotateRight')}
          </button>
        </div>
        <label className="field">
          {t('observe.brightness')}
          <input
            type="range"
            min={0.5}
            max={1.5}
            step={0.02}
            value={view.brightness}
            disabled={disabled}
            onChange={(e) => onAdjust({ brightness: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          {t('observe.contrast')}
          <input
            type="range"
            min={0.5}
            max={1.5}
            step={0.02}
            value={view.contrast}
            disabled={disabled}
            onChange={(e) => onAdjust({ contrast: Number(e.target.value) })}
          />
        </label>
        <div className="group">
          <button
            type="button"
            disabled={disabled || isDefaultView(view)}
            onClick={onResetView}
          >
            {t('observe.resetView')}
          </button>
          <button
            type="button"
            disabled={disabled || (view.brightness === 1 && view.contrast === 1)}
            onClick={() => onAdjust({ brightness: 1, contrast: 1 })}
          >
            {t('observe.resetAdjust')}
          </button>
        </div>
        <p className="hint-text">{t('observe.panHint')}</p>
      </div>
    </section>
  );
}
