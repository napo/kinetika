// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { en } from './en';
import { it as italian } from './it';
import { detectLanguage, translate } from './index';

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
