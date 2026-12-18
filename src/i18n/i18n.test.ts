// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from './en';
import { it as italian } from './it';
import { LANGUAGES, detectLanguage, translate } from './index';

describe('i18n dictionaries', () => {
  it('Italian covers exactly the English keys', () => {
    expect(Object.keys(italian).sort()).toEqual(Object.keys(en).sort());
    for (const value of Object.values(italian)) {
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it('interpolates placeholders', () => {
    expect(translate('en', 'proxy.progress', { percent: 42 })).toBe('Proxy 42%');
    expect(translate('it', 'openVideo')).toBe('Apri video');
    expect(translate('en', 'openVideo')).toBe('Open video');
  });
});

describe('detectLanguage', () => {
  it('prefers the stored choice', () => {
    expect(detectLanguage('it', 'en-US')).toBe('it');
    expect(detectLanguage('en', 'it-IT')).toBe('en');
  });

  it('defaults Italian systems to Italian, everything else to English', () => {
    expect(detectLanguage(null, 'it-IT')).toBe('it');
    expect(detectLanguage(null, 'it')).toBe('it');
    expect(detectLanguage(null, 'en-GB')).toBe('en');
    expect(detectLanguage(null, 'de-DE')).toBe('en');
    expect(detectLanguage('fr', undefined)).toBe('en');
  });

  it('finds Italian in the languages list (desktop webviews)', () => {
    expect(detectLanguage(null, ['en-US', 'it-IT'])).toBe('it');
    expect(detectLanguage(null, ['it-IT', 'en-US'])).toBe('it');
    expect(detectLanguage(null, ['en-US', 'de-DE'])).toBe('en');
    expect(detectLanguage('en', ['it-IT'])).toBe('en');
  });
});

describe('hardcoded UI strings audit', () => {
  it('JSX text and label attributes go through t()', () => {
    const root = new URL('../', import.meta.url);
    const files = [
      'App.tsx',
      ...readdirSync(new URL('ui/', root))
        .filter((name) => name.endsWith('.tsx'))
        .map((name) => `ui/${name}`),
    ];
    // Brand name, format names and symbols are not translatable copy.
    const allowed = new Set(['Kinetika', 'PNG', 'JPEG', '⌘K']);
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(new URL(file, root), 'utf8');
      for (const match of source.matchAll(/>([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’ ]*[A-Za-zÀ-ÿ])</g)) {
        const text = (match[1] as string).trim();
        if (!allowed.has(text)) offenders.push(`${file}: JSX text "${text}"`);
      }
      for (const match of source.matchAll(
        /(?:aria-label|title|placeholder)="([A-Za-zÀ-ÿ][^"]*)"/g,
      )) {
        offenders.push(`${file}: attribute "${match[1]}"`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('language menu data', () => {
  it('every language has an endonym label and a drawn flag', () => {
    expect(LANGUAGES.map((lang) => lang.id).sort()).toEqual(['en', 'it']);
    for (const lang of LANGUAGES) {
      expect(lang.label.length).toBeGreaterThan(0);
      expect(['gb', 'it']).toContain(lang.flag);
    }
  });
});
