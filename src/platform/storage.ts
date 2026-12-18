// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Local key/value persistence backed by IndexedDB (packaging step).
 *
 * Library thumbnails, the project autosave and presets outgrow
 * localStorage's few MB, especially in the web build where the
 * library is the user's only home. This layer keeps a synchronous
 * in-memory cache (so existing callers stay synchronous), writes
 * through to IndexedDB, and mirrors to localStorage as fallback.
 * On first run it migrates known keys from localStorage into
 * IndexedDB. Everything is best-effort: private mode or quota
 * failures degrade to localStorage, then to memory only.
 */

const DB_NAME = 'kinetika';
const STORE = 'kv';

/** Keys migrated from localStorage on first IndexedDB run. */
export const MIGRATED_KEYS = [
  'kinetika-library-recent-videos-v1',
  'kinetika-library-recent-projects-v1',
  'kinetika-library-favorite-folders-v1',
  'kinetika-workspace-v1',
  'kinetika-project-autosave-v1',
  'kinetika-style-presets-v1',
  'kinetika-custom-tools-v1',
] as const;

const cache = new Map<string, string>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function idbGetAll(db: IDBDatabase): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    const out = new Map<string, string>();
    try {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const keysRequest = store.getAllKeys();
      const valuesRequest = store.getAll();
      tx.oncomplete = () => {
        const keys = keysRequest.result;
        const values = valuesRequest.result;
        keys.forEach((key, i) => {
          if (typeof key === 'string' && typeof values[i] === 'string') {
            out.set(key, values[i] as string);
          }
        });
        resolve(out);
      };
      tx.onerror = () => resolve(out);
    } catch {
      resolve(out);
    }
  });
}

function idbWrite(key: string, value: string | null): void {
  void openDb().then((db) => {
    if (!db) return;
    try {
      const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      if (value === null) store.delete(key);
      else store.put(value, key);
    } catch {
      // Best-effort.
    }
  });
}

function localRead(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function localWrite(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Quota/private mode: IndexedDB (or memory) still holds it.
  }
}

/**
 * Hydrate the cache from IndexedDB, migrating localStorage values
 * that IndexedDB does not have yet. Call once before first render;
 * resolves quickly even when IndexedDB is unavailable.
 */
export async function initStorage(): Promise<void> {
  const db = await openDb();
  const stored = db ? await idbGetAll(db) : new Map<string, string>();
  for (const [key, value] of stored) cache.set(key, value);
  for (const key of MIGRATED_KEYS) {
    if (cache.has(key)) continue;
    const legacy = localRead(key);
    if (legacy !== null) {
      cache.set(key, legacy);
      if (db) idbWrite(key, legacy);
    }
  }
}

export function storageGet(key: string): string | null {
  return cache.get(key) ?? localRead(key);
}

export function storageSet(key: string, value: string | null): void {
  if (value === null) cache.delete(key);
  else cache.set(key, value);
  idbWrite(key, value);
  localWrite(key, value);
}
