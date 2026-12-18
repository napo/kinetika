// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  COLORBLIND_PALETTE,
  DEFAULT_PALETTE,
  a11yAttributes,
  defaultA11y,
  paletteFor,
  parseA11y,
} from './a11y';

const calm = { prefersContrast: false, prefersReducedMotion: false };
const systemNeeds = { prefersContrast: true, prefersReducedMotion: true };

describe('accessibility settings', () => {
  it('defaults come from system media preferences', () => {
    expect(defaultA11y(calm).highContrast).toBe(false);
    expect(defaultA11y(calm).reducedMotion).toBe(false);
    expect(defaultA11y(systemNeeds).highContrast).toBe(true);
    expect(defaultA11y(systemNeeds).reducedMotion).toBe(true);
    expect(defaultA11y(calm).theme).toBe('kinetika');
  });

  it('explicit persisted choices win over system defaults', () => {
    const parsed = parseA11y(
      JSON.stringify({ highContrast: false, reducedMotion: false, textSize: 2 }),
      systemNeeds,
    );
    expect(parsed.highContrast).toBe(false);
    expect(parsed.reducedMotion).toBe(false);
    expect(parsed.textSize).toBe(2);
  });

  it('malformed persisted data falls back to defaults', () => {
    expect(parseA11y('not json', systemNeeds)).toEqual(defaultA11y(systemNeeds));
    expect(parseA11y('{"textSize":9,"theme":"pink","colorblind":"yes"}', calm)).toEqual(
      defaultA11y(calm),
    );
    expect(parseA11y(null, calm)).toEqual(defaultA11y(calm));
  });

  it('migrates the legacy theme key', () => {
    expect(parseA11y(null, calm, 'system').theme).toBe('system');
    expect(parseA11y('{"theme":"kinetika"}', calm, 'system').theme).toBe(
      'kinetika',
    );
  });

  it('attributes expose every choice for CSS', () => {
    const attrs = a11yAttributes({
      ...defaultA11y(calm),
      colorblind: true,
      textSize: 1,
      dyslexicFont: true,
      explanations: true,
    });
    expect(attrs['data-colorblind']).toBe('true');
    expect(attrs['data-text-size']).toBe('1');
    expect(attrs['data-font']).toBe('dyslexic');
    expect(attrs['data-explanations']).toBe('always');
  });
});

describe('colorblind palette', () => {
  it('contains blue and orange and no red/green pair from the default set', () => {
    expect(COLORBLIND_PALETTE).toContain('#0072b2');
    expect(COLORBLIND_PALETTE).toContain('#e69f00');
    expect(COLORBLIND_PALETTE).not.toContain('#ff5252');
    expect(COLORBLIND_PALETTE).not.toContain('#69f0ae');
    expect(new Set(COLORBLIND_PALETTE).size).toBe(COLORBLIND_PALETTE.length);
    expect(paletteFor(true)).toBe(COLORBLIND_PALETTE);
    expect(paletteFor(false)).toBe(DEFAULT_PALETTE);
  });

  it('every color is pairwise distinguishable by RGB distance', () => {
    const rgb = (hex: string) =>
      [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (let i = 0; i < COLORBLIND_PALETTE.length; i++) {
      for (let j = i + 1; j < COLORBLIND_PALETTE.length; j++) {
        const a = rgb(COLORBLIND_PALETTE[i] as string);
        const b = rgb(COLORBLIND_PALETTE[j] as string);
        const dist = Math.hypot(
          (a[0] as number) - (b[0] as number),
          (a[1] as number) - (b[1] as number),
          (a[2] as number) - (b[2] as number),
        );
        expect(dist).toBeGreaterThan(60);
      }
    }
  });
});
