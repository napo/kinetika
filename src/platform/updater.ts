// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Signed auto-update (desktop only), packaging step.
 *
 * The Tauri updater plugin checks the `latest.json` manifest published
 * in the newest GitHub Release and verifies the minisign signature
 * before installing. On the web build this module is inert: the page
 * itself is always the latest deploy, and the service worker prompts
 * when a new shell is ready (see src/platform/pwa.ts).
 *
 * Linux honesty: the updater can replace an AppImage in place; deb/rpm
 * installs update through the package manager or a fresh download, so
 * the banner says so instead of promising a self-update.
 */

import { isTauri } from './openVideo';

export interface AvailableUpdate {
  version: string;
  currentVersion: string;
  /** Release notes from the manifest, when present. */
  notes: string | null;
  /** Download + install; progress 0..1 (null when size is unknown). */
  install: (onProgress: (fraction: number | null) => void) => Promise<void>;
}

export type UpdateCheckResult =
  | { status: 'unavailable' } // web build: nothing to check
  | { status: 'none' } // already on the latest version
  | { status: 'available'; update: AvailableUpdate }
  | { status: 'error'; message: string };

/**
 * Development-only mock so the banner can be screenshotted and tested
 * without a published release: set localStorage
 * `kinetika-mock-update` to a version string in a dev build.
 */
function mockUpdate(): AvailableUpdate | null {
  if (!import.meta.env.DEV) return null;
  try {
    const version = localStorage.getItem('kinetika-mock-update');
    if (!version) return null;
    return {
      version,
      currentVersion: __APP_VERSION__,
      notes: 'Mock update for development screenshots.',
      install: async (onProgress) => {
        for (const fraction of [0.25, 0.6, 1]) {
          onProgress(fraction);
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      },
    };
  } catch {
    return null;
  }
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const mock = mockUpdate();
  if (mock) return { status: 'available', update: mock };
  if (!isTauri()) return { status: 'unavailable' };
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check();
    if (!update) return { status: 'none' };
    return {
      status: 'available',
      update: {
        version: update.version,
        currentVersion: update.currentVersion,
        notes: update.body ?? null,
        install: async (onProgress) => {
          let downloaded = 0;
          let total: number | null = null;
          await update.downloadAndInstall((event) => {
            if (event.event === 'Started') {
              total = event.data.contentLength ?? null;
              onProgress(total ? 0 : null);
            } else if (event.event === 'Progress') {
              downloaded += event.data.chunkLength;
              onProgress(total ? Math.min(1, downloaded / total) : null);
            } else if (event.event === 'Finished') {
              onProgress(1);
            }
          });
          const { relaunch } = await import('@tauri-apps/plugin-process');
          await relaunch();
        },
      },
    };
  } catch (error) {
    // Offline, no release yet, signature mismatch: report honestly,
    // never block the app.
    return {
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
