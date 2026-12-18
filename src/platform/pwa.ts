// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * PWA registration (web build only): offline app shell + update
 * prompt. Inert on desktop (Tauri has its own signed updater) and in
 * dev. The callback fires when a new service worker is waiting, so
 * the UI can offer a reload instead of silently serving a stale app.
 */

import { isTauri } from './openVideo';

export function registerPwa(onUpdateReady: () => void): void {
  if (isTauri() || import.meta.env.DEV) return;
  if (!('serviceWorker' in navigator)) return;
  const base = import.meta.env.BASE_URL || './';
  navigator.serviceWorker
    .register(`${base}sw.js`, { scope: base })
    .then((registration) => {
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            onUpdateReady();
          }
        });
      });
    })
    .catch(() => {
      // Offline shell is a bonus; the app works without it.
    });
}

export async function applyPwaUpdate(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    registration?.waiting?.postMessage('skip-waiting');
  } catch {
    // Fall through to a plain reload.
  }
  window.location.reload();
}
