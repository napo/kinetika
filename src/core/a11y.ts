// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Accessibility preferences (volleyreportxls pattern, adapted): a
 * persisted set of choices applied as data attributes on <html> and
 * CSS variables. System media queries provide the defaults; an
 * explicit user choice always wins. Pure and unit-tested: the DOM
 * application lives in the app shell.
 */

export type ThemeChoice = 'kinetika' | 'system';
export type TextSize = 0 | 1 | 2;

export interface A11ySettings {
  /** Kinetika navy/gold, or follow the OS light/dark preference. */
  theme: ThemeChoice;
  /** Blue/orange family instead of red/green for new items and status. */
  colorblind: boolean;
  /** 0 = normal, 1 = large, 2 = extra large UI text. */
  textSize: TextSize;
  highContrast: boolean;
  reducedMotion: boolean;
  /** High-legibility system font stack (no remote fonts, local-first). */
  legibleFont: boolean;
  /** Dyslexia-friendly font stack plus wider letter/word spacing. */
  dyslexicFont: boolean;
  /** Guidance explanations stay visible instead of being dismissible. */
  explanations: boolean;
  /** Chart values always shown as a data table, not only on hover. */
  dataTables: boolean;
}

export interface MediaDefaults {
  prefersContrast: boolean;
  prefersReducedMotion: boolean;
}

export const A11Y_STORAGE_KEY = 'kinetika-a11y';
/** Pre-a11y theme storage, migrated on first load. */
export const LEGACY_THEME_KEY = 'kinetika-theme';

export function defaultA11y(media: MediaDefaults): A11ySettings {
  return {
    theme: 'kinetika',
    colorblind: false,
    textSize: 0,
    highContrast: media.prefersContrast,
    reducedMotion: media.prefersReducedMotion,
    legibleFont: false,
    dyslexicFont: false,
    explanations: false,
    dataTables: false,
  };
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Parse persisted settings defensively: unknown or malformed fields
 * fall back to the media-derived defaults, never throw.
 */
export function parseA11y(
  raw: string | null,
  media: MediaDefaults,
  legacyTheme?: string | null,
): A11ySettings {
  const base = defaultA11y(media);
  if (legacyTheme === 'system' || legacyTheme === 'kinetika') {
    base.theme = legacyTheme;
  }
  if (!raw) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return base;
  }
  if (!parsed || typeof parsed !== 'object') return base;
  const value = parsed as Record<string, unknown>;
  return {
    theme:
      value.theme === 'system' || value.theme === 'kinetika'
        ? value.theme
        : base.theme,
    colorblind: bool(value.colorblind, base.colorblind),
    textSize:
      value.textSize === 1 || value.textSize === 2 ? value.textSize : 0,
    highContrast: bool(value.highContrast, base.highContrast),
    reducedMotion: bool(value.reducedMotion, base.reducedMotion),
    legibleFont: bool(value.legibleFont, base.legibleFont),
    dyslexicFont: bool(value.dyslexicFont, base.dyslexicFont),
    explanations: bool(value.explanations, base.explanations),
    dataTables: bool(value.dataTables, base.dataTables),
  };
}

/** Data attributes applied on <html>; CSS keys off these. */
export function a11yAttributes(
  settings: A11ySettings,
): Record<string, string> {
  return {
    'data-theme': settings.theme,
    'data-colorblind': settings.colorblind ? 'true' : 'false',
    'data-text-size': String(settings.textSize),
    'data-contrast': settings.highContrast ? 'high' : 'normal',
    'data-motion': settings.reducedMotion ? 'reduced' : 'full',
    'data-font': settings.dyslexicFont
      ? 'dyslexic'
      : settings.legibleFont
        ? 'legible'
        : 'default',
    'data-explanations': settings.explanations ? 'always' : 'dismissible',
  };
}

/**
 * Default colors for new annotations/tracks. The colorblind set is
 * the Okabe-Ito family: blue/orange/yellow/purple, no red-green pair.
 * Existing user-colored items keep their colors; only new defaults
 * and status colors change.
 */
export const DEFAULT_PALETTE = [
  '#f5a623', // amber (brand accent)
  '#ff5252', // red
  '#40c4ff', // light blue
  '#69f0ae', // green
  '#ffffff', // white
  '#e040fb', // magenta
  '#ffd740', // yellow
  '#64ffda', // teal
] as const;

export const COLORBLIND_PALETTE = [
  '#e69f00', // orange
  '#56b4e9', // sky blue
  '#0072b2', // blue
  '#f0e442', // yellow
  '#cc79a7', // reddish purple
  '#ffffff', // white
  '#d55e00', // vermillion
  '#009e73', // bluish green (distinct from vermillion by lightness)
] as const;

export function paletteFor(colorblind: boolean): readonly string[] {
  return colorblind ? COLORBLIND_PALETTE : DEFAULT_PALETTE;
}
