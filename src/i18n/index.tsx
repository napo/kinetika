// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Minimal typed i18n layer. English is the source/fallback dictionary;
 * Italian must cover the same keys (compile-time checked). Default
 * language comes from the system/browser (it -> Italian, else English);
 * the user's choice persists in localStorage.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { en, type TranslationKey } from './en';
import { it } from './it';

export type Language = 'en' | 'it';
export type { TranslationKey };

/**
 * Language menu data (volleyreportxls flag-dropdown pattern): adding a
 * language later is data-only here plus a dictionary and a drawn flag.
 * Labels are endonyms, shown as-is in every UI language.
 */
export const LANGUAGES: readonly {
  id: Language;
  label: string;
  flag: 'gb' | 'it';
}[] = [
  { id: 'it', label: 'Italiano', flag: 'it' },
  { id: 'en', label: 'English', flag: 'gb' },
];

const STORAGE_KEY = 'kinetika-lang';

/**
 * Language also lives in a cookie: localStorage is origin-scoped,
 * so a dev-server port change (5173 -> 5174) silently reset the UI
 * to English. Cookies ignore the port and survive that.
 */
function readLanguageCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|; )kinetika-lang=([^;]*)/);
  return match ? decodeURIComponent(match[1] as string) : null;
}

function writeLanguageCookie(language: Language): void {
  if (typeof document === 'undefined') return;
  document.cookie =
    `kinetika-lang=${encodeURIComponent(language)}; max-age=31536000; path=/; SameSite=Lax`;
}
const DICTIONARIES: Record<Language, Record<TranslationKey, string>> = { en, it };

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'it';
}

/** Pure default-language rule, unit-tested. */
export function detectLanguage(
  stored: string | null,
  systemLanguage: string | readonly string[] | null | undefined,
): Language {
  if (isLanguage(stored)) return stored;
  // Desktop webviews (WebKitGTK in particular) often report en-US as
  // the primary language even on an Italian system, while the full
  // navigator.languages list still contains Italian: any Italian
  // entry wins over the English fallback. An explicit stored choice
  // always wins over detection.
  const candidates =
    typeof systemLanguage === 'string'
      ? [systemLanguage]
      : (systemLanguage ?? []);
  return candidates.some((entry) => entry?.toLowerCase().startsWith('it'))
    ? 'it'
    : 'en';
}

/** Pure translator with {placeholder} interpolation and English fallback. */
export function translate(
  language: Language,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  let text = DICTIONARIES[language][key] ?? en[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

interface I18nContextValue {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  language: 'en',
  setLanguage: () => undefined,
  t: (key, vars) => translate('en', key, vars),
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() =>
    detectLanguage(
      // Cookie wins: it is port-independent, while a stale
      // localStorage 'en' on a new dev port must not override the
      // maintainer's Italian choice (and then overwrite the cookie).
      readLanguageCookie() ??
        (typeof localStorage !== 'undefined'
          ? localStorage.getItem(STORAGE_KEY)
          : null),
      typeof navigator !== 'undefined'
        ? (navigator.languages?.length ? navigator.languages : navigator.language)
        : null,
    ),
  );

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage unavailable (private mode): language still applies now.
    }
    writeLanguageCookie(next);
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
    writeLanguageCookie(language);
    try {
      localStorage.setItem(STORAGE_KEY, language);
    } catch {
      // Best effort persistence only.
    }
  }, [language]);

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      setLanguage,
      t: (key, vars) => translate(language, key, vars),
    }),
    [language, setLanguage],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
