// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Language flag dropdown and accessibility menu, following the
 * maintainer's volleyreportxls pattern: flags drawn as inline SVG
 * (no remote requests, local-first), accessibility button next to the
 * language opening a panel of switches. Theme lives inside the
 * accessibility panel so there is one coherent appearance control.
 */

import { useEffect, useRef, useState } from 'react';
import { LANGUAGES, type Language } from '../i18n';
import type { A11ySettings, TextSize, ThemeChoice } from '../core/a11y';
import type { Translate } from './shell';

/** Drawn flags: simplified but recognizable, rounded like the logo. */
export function LanguageFlag({ flag }: { flag: 'gb' | 'it' }) {
  const clipId = `flag-clip-${flag}`;
  return (
    <svg
      width="22"
      height="16"
      viewBox="0 0 22 16"
      aria-hidden="true"
      className="language-flag"
    >
      <defs>
        <clipPath id={clipId}>
          <rect width="22" height="16" rx="3" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {flag === 'it' ? (
          <>
            <rect width="7.34" height="16" fill="#009246" />
            <rect x="7.33" width="7.34" height="16" fill="#ffffff" />
            <rect x="14.66" width="7.34" height="16" fill="#ce2b37" />
          </>
        ) : (
          <>
            <rect width="22" height="16" fill="#012169" />
            <path d="M0 0 22 16M22 0 0 16" stroke="#ffffff" strokeWidth="3.2" />
            <path d="M0 0 22 16M22 0 0 16" stroke="#c8102e" strokeWidth="1.1" />
            <path d="M11 0v16M0 8h22" stroke="#ffffff" strokeWidth="5.2" />
            <path d="M11 0v16M0 8h22" stroke="#c8102e" strokeWidth="3" />
          </>
        )}
      </g>
      <rect
        width="21"
        height="15"
        x="0.5"
        y="0.5"
        rx="3"
        fill="none"
        stroke="rgba(0,0,0,0.35)"
      />
    </svg>
  );
}

export interface LanguageMenuProps {
  language: Language;
  onLanguage: (language: Language) => void;
  t: Translate;
}

/** Flag + name button opening a keyboard-accessible language list. */
export function LanguageMenu({ language, onLanguage, t }: LanguageMenuProps) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = LANGUAGES.find((lang) => lang.id === language) ?? LANGUAGES[0];

  useEffect(() => {
    if (!open) return;
    setIndex(Math.max(0, LANGUAGES.findIndex((lang) => lang.id === language)));
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open, language]);

  const choose = (next: Language) => {
    onLanguage(next);
    setOpen(false);
  };

  return (
    <div className="menu-root" ref={rootRef}>
      <button
        type="button"
        className="menu-button icon-only"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t('app.language')}: ${current?.label ?? ''}`}
        title={`${t('app.language')}: ${current?.label ?? ''}`}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {current && <LanguageFlag flag={current.flag} />}
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul
          className="menu-panel language-panel"
          role="listbox"
          aria-label={t('app.language')}
          tabIndex={-1}
          ref={(node) => node?.focus()}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
            else if (event.key === 'ArrowDown') {
              event.preventDefault();
              setIndex((i) => Math.min(i + 1, LANGUAGES.length - 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setIndex((i) => Math.max(i - 1, 0));
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              const lang = LANGUAGES[index];
              if (lang) choose(lang.id);
            }
          }}
        >
          {LANGUAGES.map((lang, i) => (
            <li key={lang.id}>
              <button
                type="button"
                role="option"
                aria-selected={lang.id === language}
                className={`menu-item${i === index ? ' active' : ''}`}
                onMouseEnter={() => setIndex(i)}
                onClick={() => choose(lang.id)}
              >
                <LanguageFlag flag={lang.flag} />
                <span>{lang.label}</span>
                {lang.id === language && <span className="menu-check" aria-hidden="true">✓</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function A11yIcon() {
  return (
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
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="7" r="1.6" fill="currentColor" stroke="none" />
      <path d="M6.5 10.5c1.8.6 3.6.9 5.5.9s3.7-.3 5.5-.9" />
      <path d="M12 11.4v3.1l-2.4 4M12 14.5l2.4 4" />
    </svg>
  );
}

interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function A11ySwitch({ label, checked, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="a11y-switch"
      onClick={() => onChange(!checked)}
    >
      <span>{label}</span>
      <span className={`switch-track${checked ? ' on' : ''}`} aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </button>
  );
}

export interface AccessibilityMenuProps {
  settings: A11ySettings;
  onChange: (patch: Partial<A11ySettings>) => void;
  /** Open state can be driven by the command palette. */
  openSignal: number;
  t: Translate;
}

export function AccessibilityMenu({
  settings,
  onChange,
  openSignal,
  t,
}: AccessibilityMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openSignal > 0) setOpen(true);
  }, [openSignal]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const textSizes: { id: TextSize; labelKey: Parameters<Translate>[0] }[] = [
    { id: 0, labelKey: 'a11y.textNormal' },
    { id: 1, labelKey: 'a11y.textLarge' },
    { id: 2, labelKey: 'a11y.textExtraLarge' },
  ];
  const themes: { id: ThemeChoice; labelKey: Parameters<Translate>[0] }[] = [
    { id: 'kinetika', labelKey: 'theme.kinetika' },
    { id: 'system', labelKey: 'theme.system' },
  ];

  return (
    <div className="menu-root" ref={rootRef}>
      <button
        type="button"
        className="menu-button icon-only"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('a11y.open')}
        title={t('a11y.open')}
        onClick={() => setOpen((value) => !value)}
      >
        <A11yIcon />
      </button>
      {open && (
        <div
          className="menu-panel a11y-panel"
          role="dialog"
          aria-label={t('a11y.title')}
        >
          <h2>{t('a11y.title')}</h2>
          <div className="a11y-row">
            <span>{t('theme.label')}</span>
            <div className="segmented" role="group" aria-label={t('theme.label')}>
              {themes.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  className={settings.theme === theme.id ? 'active' : ''}
                  aria-pressed={settings.theme === theme.id}
                  onClick={() => onChange({ theme: theme.id })}
                >
                  {t(theme.labelKey)}
                </button>
              ))}
            </div>
          </div>
          <div className="a11y-row">
            <span>{t('a11y.textSize')}</span>
            <div className="segmented" role="group" aria-label={t('a11y.textSize')}>
              {textSizes.map((size) => (
                <button
                  key={size.id}
                  type="button"
                  className={settings.textSize === size.id ? 'active' : ''}
                  aria-pressed={settings.textSize === size.id}
                  onClick={() => onChange({ textSize: size.id })}
                >
                  {t(size.labelKey)}
                </button>
              ))}
            </div>
          </div>
          <A11ySwitch
            label={t('a11y.colorblind')}
            checked={settings.colorblind}
            onChange={(colorblind) => onChange({ colorblind })}
          />
          <A11ySwitch
            label={t('a11y.highContrast')}
            checked={settings.highContrast}
            onChange={(highContrast) => onChange({ highContrast })}
          />
          <A11ySwitch
            label={t('a11y.reducedMotion')}
            checked={settings.reducedMotion}
            onChange={(reducedMotion) => onChange({ reducedMotion })}
          />
          <A11ySwitch
            label={t('a11y.legibleFont')}
            checked={settings.legibleFont}
            onChange={(legibleFont) => onChange({ legibleFont })}
          />
          <A11ySwitch
            label={t('a11y.dyslexicFont')}
            checked={settings.dyslexicFont}
            onChange={(dyslexicFont) => onChange({ dyslexicFont })}
          />
          <A11ySwitch
            label={t('a11y.explanations')}
            checked={settings.explanations}
            onChange={(explanations) => onChange({ explanations })}
          />
          <A11ySwitch
            label={t('a11y.dataTables')}
            checked={settings.dataTables}
            onChange={(dataTables) => onChange({ dataTables })}
          />
          <p className="hint-text">{t('a11y.fontNote')}</p>
        </div>
      )}
    </div>
  );
}
