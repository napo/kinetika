// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Style / tool presets (phase 9b): named annotation styles the user can
 * apply in one click from the Annotate inspector. A preset may also pin
 * a drawing tool, a visibility duration and a label pattern (`{n}` is
 * replaced by a running count when applied). Presets live locally
 * (bounded), never in the project file, and can be exported/imported
 * as a small JSON document.
 */

import {
  DEFAULT_LINE_WIDTH,
  DEFAULT_OPACITY,
  MAX_LINE_WIDTH,
  MIN_LINE_WIDTH,
  type AnnotationType,
} from './annotations';

export interface StylePreset {
  id: string;
  name: string;
  /** Drawing tool to activate on apply; null = style only. */
  tool: AnnotationType | null;
  color: string;
  lineWidth: number;
  opacity: number;
  /** Label pattern for new annotations; `{n}` = running count. */
  labelPattern: string;
  /** Visibility duration option ('1'|'3'|'5'|'10'|'always'). */
  durationOption: string;
}

export const MAX_PRESETS = 48;
export const MAX_PRESET_NAME_CHARS = 60;
export const MAX_LABEL_PATTERN_CHARS = 80;

const ANNOTATION_TYPES: readonly AnnotationType[] = [
  'marker', 'line', 'arrow', 'cross', 'angle', 'ellipse', 'rectangle',
  'polygon', 'freehand', 'text', 'stopwatch', 'counter', 'spotlight', 'grid',
];

const DURATION_OPTIONS = ['1', '3', '5', '10', 'always'];

let presetCounter = 0;

export function newPresetId(now = Date.now()): string {
  presetCounter += 1;
  return `preset-${now.toString(36)}-${presetCounter.toString(36)}`;
}

function clampWidth(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MAX_LINE_WIDTH, Math.max(MIN_LINE_WIDTH, value))
    : DEFAULT_LINE_WIDTH;
}

function clampOpacity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0.05, value))
    : DEFAULT_OPACITY;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Defensive parse of one preset; null when unusable. */
export function parsePreset(value: unknown): StylePreset | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  const name =
    typeof value.name === 'string' && value.name.trim().length > 0
      ? value.name.trim().slice(0, MAX_PRESET_NAME_CHARS)
      : null;
  if (!name) return null;
  const tool =
    typeof value.tool === 'string' &&
    ANNOTATION_TYPES.includes(value.tool as AnnotationType)
      ? (value.tool as AnnotationType)
      : null;
  return {
    id: value.id,
    name,
    tool,
    color: typeof value.color === 'string' ? value.color : '#f5a623',
    lineWidth: clampWidth(value.lineWidth),
    opacity: clampOpacity(value.opacity),
    labelPattern:
      typeof value.labelPattern === 'string'
        ? value.labelPattern.slice(0, MAX_LABEL_PATTERN_CHARS)
        : '',
    durationOption:
      typeof value.durationOption === 'string' &&
      DURATION_OPTIONS.includes(value.durationOption)
        ? value.durationOption
        : '3',
  };
}

/** Parse a stored/imported preset list: dedupe by id, bounded. */
export function parsePresets(value: unknown): StylePreset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const presets: StylePreset[] = [];
  for (const entry of value) {
    const preset = parsePreset(entry);
    if (!preset || seen.has(preset.id)) continue;
    seen.add(preset.id);
    presets.push(preset);
    if (presets.length >= MAX_PRESETS) break;
  }
  return presets;
}

/** Insert or replace by id, newest first, bounded. */
export function upsertPreset(
  presets: StylePreset[],
  preset: StylePreset,
): StylePreset[] {
  const rest = presets.filter((p) => p.id !== preset.id);
  return [preset, ...rest].slice(0, MAX_PRESETS);
}

export function removePreset(presets: StylePreset[], id: string): StylePreset[] {
  return presets.filter((p) => p.id !== id);
}

export function renamePreset(
  presets: StylePreset[],
  id: string,
  name: string,
): StylePreset[] {
  const trimmed = name.trim().slice(0, MAX_PRESET_NAME_CHARS);
  if (!trimmed) return presets;
  return presets.map((p) => (p.id === id ? { ...p, name: trimmed } : p));
}

/** Resolve a label pattern: `{n}` becomes the given running count. */
export function resolveLabelPattern(pattern: string, count: number): string {
  return pattern.replaceAll('{n}', String(count));
}

export interface PresetsFile {
  app: 'kinetika';
  kind: 'style-presets';
  formatVersion: 1;
  presets: StylePreset[];
}

export function serializePresets(presets: StylePreset[]): string {
  const file: PresetsFile = {
    app: 'kinetika',
    kind: 'style-presets',
    formatVersion: 1,
    presets: presets.slice(0, MAX_PRESETS),
  };
  return JSON.stringify(file, null, 2);
}

/** Parse an exported presets file (or a bare array); null if foreign. */
export function parsePresetsFile(json: string): StylePreset[] | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (Array.isArray(data)) return parsePresets(data);
  if (!isRecord(data) || data.app !== 'kinetika') return null;
  return parsePresets(data.presets);
}

/**
 * Merge imported presets into the current list: same id replaces,
 * result bounded. Returns the merged list and how many were imported.
 */
export function mergePresets(
  current: StylePreset[],
  imported: StylePreset[],
): { presets: StylePreset[]; imported: number } {
  let merged = current;
  for (const preset of imported) merged = upsertPreset(merged, preset);
  return { presets: merged, imported: imported.length };
}
