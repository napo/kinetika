// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * About + FAQ view, modeled on napo/volleyreportxls (FaqView +
 * UpdateNotice): what the project is, who made it (email assembled
 * on reveal, anti-spam), honest "still in development" notice,
 * accordion FAQ, and a PayPal donation button that is a plain
 * external link — PayPal is contacted only on click, nothing nags.
 */

import { useState } from 'react';
import { useI18n, type TranslationKey } from '../i18n';
import {
  AUTHOR_NAME,
  GITHUB_ISSUES_URL,
  GITHUB_REPO_URL,
  PAYPAL_DONATION_URL,
  contactEmail,
} from '../config';

const FAQ_ITEMS: readonly { q: TranslationKey; a: TranslationKey }[] = [
  { q: 'faq.whatQ', a: 'faq.whatA' },
  { q: 'faq.sportsQ', a: 'faq.sportsA' },
  { q: 'faq.desktopWebQ', a: 'faq.desktopWebA' },
  { q: 'faq.proxyQ', a: 'faq.proxyA' },
  { q: 'faq.storageQ', a: 'faq.storageA' },
  { q: 'faq.calibrationQ', a: 'faq.calibrationA' },
  { q: 'faq.trackingQ', a: 'faq.trackingA' },
  { q: 'faq.kvaQ', a: 'faq.kvaA' },
  { q: 'faq.updatesQ', a: 'faq.updatesA' },
  { q: 'faq.licenseQ', a: 'faq.licenseA' },
  { q: 'faq.bugsQ', a: 'faq.bugsA' },
  { q: 'faq.supportQ', a: 'faq.supportA' },
];

/** Donation link button (About/FAQ and update banner only). */
export function DonateButton({ className }: { className?: string }) {
  const { t } = useI18n();
  return (
    <a
      className={className ?? 'donate-button'}
      href={PAYPAL_DONATION_URL}
      target="_blank"
      rel="noreferrer"
      title={t('about.donateTitle')}
    >
      {t('about.donate')}
    </a>
  );
}

export function AboutView({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  const [emailRevealed, setEmailRevealed] = useState(false);

  return (
    <div className="about-backdrop" role="presentation" onClick={onClose}>
      <div
        className="about-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('about.title')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="about-header">
          <h2>{t('about.title')}</h2>
          <button type="button" onClick={onClose} aria-label={t('about.close')}>
            ×
          </button>
        </div>
        <p>{t('about.intro', { version: __APP_VERSION__ })}</p>
        <p>{t('about.localFirst')}</p>
        <p className="about-author">
          {t('about.byAuthor', { author: AUTHOR_NAME })}{' '}
          {emailRevealed ? (
            <a href={`mailto:${contactEmail()}`}>{contactEmail()}</a>
          ) : (
            <button
              type="button"
              className="link-button"
              onClick={() => setEmailRevealed(true)}
            >
              {t('about.showEmail')}
            </button>
          )}
        </p>
        <p className="hint-text warning-text">{t('about.inDevelopment')}</p>
        <p>
          <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
            {t('about.sourceCode')}
          </a>
          {' · '}
          <a href={GITHUB_ISSUES_URL} target="_blank" rel="noreferrer">
            {t('about.reportBug')}
          </a>
        </p>

        <h3>{t('faq.title')}</h3>
        <div className="faq-list">
          {FAQ_ITEMS.map((item, index) => {
            const open = openIndex === index;
            return (
              <div className="faq-item" key={item.q}>
                <button
                  type="button"
                  className="faq-question"
                  aria-expanded={open}
                  onClick={() => setOpenIndex(open ? null : index)}
                >
                  <span>{t(item.q)}</span>
                  <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                </button>
                {open && <p className="faq-answer">{t(item.a)}</p>}
              </div>
            );
          })}
        </div>

        <div className="about-support">
          <p>{t('about.supportText')}</p>
          <DonateButton />
        </div>
      </div>
    </div>
  );
}
