// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  MAX_PRESETS,
  mergePresets,
  parsePreset,
  parsePresets,
  parsePresetsFile,
  removePreset,
  renamePreset,
  resolveLabelPattern,
  serializePresets,
  upsertPreset,
  type StylePreset,
} from './presets';

const base: StylePreset = {
  id: 'p1',
  name: 'Attack arrow',
  tool: 'arrow',
  color: '#ff5252',
  lineWidth: 4,
  opacity: 0.8,
  labelPattern: 'Attack {n}',
  durationOption: '5',
};

describe('style presets', () => {
  it('parses defensively and clamps style values', () => {
    expect(parsePreset(base)).toEqual(base);
    expect(parsePreset({ ...base, lineWidth: 99, opacity: 7 })).toMatchObject({
      lineWidth: 10,
      opacity: 1,
    });
    expect(parsePreset({ ...base, tool: 'laser' })).toMatchObject({ tool: null });
    expect(parsePreset({ ...base, durationOption: '42' })).toMatchObject({
      durationOption: '3',
    });
    expect(parsePreset({ id: 'x' })).toBeNull();
    expect(parsePreset('nope')).toBeNull();
  });

  it('dedupes by id and bounds the list', () => {
    const many = Array.from({ length: MAX_PRESETS + 10 }, (_, i) => ({
      ...base,
      id: `p${i}`,
    }));
    expect(parsePresets([...many, base, base])).toHaveLength(MAX_PRESETS);
    expect(parsePresets('junk')).toEqual([]);
  });

  it('upserts newest first, renames and removes', () => {
    const other = { ...base, id: 'p2', name: 'Other' };
    let list = upsertPreset([base], other);
    expect(list.map((p) => p.id)).toEqual(['p2', 'p1']);
    list = upsertPreset(list, { ...base, name: 'Updated' });
    expect(list.map((p) => p.name)).toEqual(['Updated', 'Other']);
    list = renamePreset(list, 'p2', '  Renamed  ');
    expect(list[1]?.name).toBe('Renamed');
    expect(renamePreset(list, 'p2', '   ')).toEqual(list);
    expect(removePreset(list, 'p1').map((p) => p.id)).toEqual(['p2']);
  });

  it('resolves the {n} label pattern', () => {
    expect(resolveLabelPattern('Attack {n}', 3)).toBe('Attack 3');
    expect(resolveLabelPattern('{n}/{n}', 2)).toBe('2/2');
    expect(resolveLabelPattern('plain', 9)).toBe('plain');
  });

  it('round-trips the export file and rejects foreign JSON', () => {
    const json = serializePresets([base]);
    expect(parsePresetsFile(json)).toEqual([base]);
    expect(parsePresetsFile(JSON.stringify([base]))).toEqual([base]);
    expect(parsePresetsFile('{"app":"other","presets":[]}')).toBeNull();
    expect(parsePresetsFile('not json')).toBeNull();
  });

  it('merges imports replacing same ids', () => {
    const { presets, imported } = mergePresets(
      [base],
      [{ ...base, name: 'Imported' }, { ...base, id: 'p9', name: 'New' }],
    );
    expect(imported).toBe(2);
    expect(presets.map((p) => p.name).sort()).toEqual(['Imported', 'New']);
  });
});
