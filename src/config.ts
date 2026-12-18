// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Project constants, modeled on napo/volleyreportxls (src/config.ts):
 * the donation link is a plain external URL contacted only on click,
 * and the contact email is kept reversed and assembled on demand so
 * scrapers do not harvest it from the bundle.
 */

export const PAYPAL_DONATION_URL = 'https://paypal.me/MNapolitano570';

export const GITHUB_REPO_URL = 'https://github.com/napo/kinetika';
export const GITHUB_ISSUES_URL = 'https://github.com/napo/kinetika/issues';

/** Contact email, reversed; assemble only when the user asks. */
const CONTACT_EMAIL_REVERSED = 'moc.liamg@onatilopan.oiziruam';

export function contactEmail(): string {
  return [...CONTACT_EMAIL_REVERSED].reverse().join('');
}

export const AUTHOR_NAME = 'Maurizio Napolitano';
