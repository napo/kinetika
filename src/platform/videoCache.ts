// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Browser-private video copies (opt-in), for browsers without File
 * System Access handles (Firefox/Safari): the user explicitly asks
 * to keep a copy in origin-private storage — OPFS where available,
 * IndexedDB Blob fallback — so reopening an analysis needs no file
 * picker. Nothing is uploaded; copies are listed and deletable in
 * the Library. Desktop never uses this: it remembers the real path.
 */

import {
  cacheEligibility,
  parseCachedVideos,
  type CachedVideoMeta,
} from '../core/videoCache';
import { storageGet, storageSet } from './storage';

const META_KEY = 'kinetika-cached-videos-v1';
const DB_NAME = 'kinetika-video-cache';
const STORE = 'videos';

export function listCachedVideos(): CachedVideoMeta[] {
  return parseCachedVideos(storageGet(META_KEY));
}

function saveMeta(list: CachedVideoMeta[]): void {
  storageSet(META_KEY, JSON.stringify(list));
}

export function cachedVideoFor(key: string): CachedVideoMeta | null {
  return listCachedVideos().find((item) => item.key === key) ?? null;
}

interface OpfsRoot {
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<{
    getFile: () => Promise<File>;
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
  removeEntry: (name: string) => Promise<void>;
}

async function opfsRoot(): Promise<OpfsRoot | null> {
  try {
    const storage = navigator.storage as StorageManager & {
      getDirectory?: () => Promise<OpfsRoot>;
    };
    return storage.getDirectory ? await storage.getDirectory() : null;
  } catch {
    return null;
  }
}

function cacheFileName(key: string): string {
  return `video-${encodeURIComponent(key)}`;
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPut(key: string, blob: Blob): Promise<boolean> {
  return openDb().then(
    (db) =>
      new Promise<boolean>((resolve) => {
        if (!db) return resolve(false);
        try {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(blob, key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      }),
  );
}

function idbGet(key: string): Promise<Blob | null> {
  return openDb().then(
    (db) =>
      new Promise<Blob | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
          request.onsuccess = () => resolve((request.result as Blob) ?? null);
          request.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

function idbDelete(key: string): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve) => {
        if (!db) return resolve();
        try {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      }),
  );
}

export type StoreCacheResult =
  | { ok: true; meta: CachedVideoMeta }
  | { ok: false; reason: 'too-large' | 'quota' | 'failed' };

/**
 * Copy a picked file into browser-private storage. Caller shows the
 * size warning first (cacheEligibility warn) — this is opt-in only.
 */
export async function storeCachedVideo(
  key: string,
  file: File,
): Promise<StoreCacheResult> {
  let quota: number | null = null;
  let usage: number | null = null;
  try {
    const estimate = await navigator.storage?.estimate?.();
    quota = estimate?.quota ?? null;
    usage = estimate?.usage ?? null;
  } catch {
    // Estimate unavailable: the hard cap still applies.
  }
  const eligibility = cacheEligibility(file.size, quota, usage);
  if (!eligibility.ok) return { ok: false, reason: eligibility.reason };
  try {
    await navigator.storage?.persist?.().catch(() => false);
  } catch {
    // Best-effort against eviction.
  }
  const root = await opfsRoot();
  let backend: CachedVideoMeta['backend'] | null = null;
  if (root) {
    try {
      const handle = await root.getFileHandle(cacheFileName(key), { create: true });
      const writable = await handle.createWritable();
      await writable.write(file);
      await writable.close();
      backend = 'opfs';
    } catch {
      backend = null;
    }
  }
  if (!backend && (await idbPut(key, file))) backend = 'indexeddb';
  if (!backend) return { ok: false, reason: 'failed' };
  const meta: CachedVideoMeta = {
    key,
    name: file.name,
    sizeBytes: file.size,
    storedAt: Date.now(),
    backend,
  };
  saveMeta([...listCachedVideos().filter((item) => item.key !== key), meta]);
  return { ok: true, meta };
}

/** Open a cached copy as a File, or null when absent/evicted. */
export async function openCachedVideo(key: string): Promise<File | null> {
  const meta = cachedVideoFor(key);
  if (!meta) return null;
  try {
    if (meta.backend === 'opfs') {
      const root = await opfsRoot();
      if (!root) return null;
      const handle = await root.getFileHandle(cacheFileName(key));
      const file = await handle.getFile();
      return new File([file], meta.name, { type: file.type || 'video/mp4' });
    }
    const blob = await idbGet(key);
    return blob
      ? new File([blob], meta.name, { type: blob.type || 'video/mp4' })
      : null;
  } catch {
    return null;
  }
}

export async function deleteCachedVideo(key: string): Promise<void> {
  const meta = cachedVideoFor(key);
  saveMeta(listCachedVideos().filter((item) => item.key !== key));
  if (meta?.backend === 'opfs') {
    const root = await opfsRoot();
    await root?.removeEntry(cacheFileName(key)).catch(() => undefined);
  } else {
    await idbDelete(key);
  }
}
