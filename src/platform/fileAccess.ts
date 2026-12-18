// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * File System Access API (web build, packaging step).
 *
 * Where the browser supports it (Chrome/Edge), opening a video keeps
 * a FileSystemFileHandle so recent files can be reopened later with
 * a permission prompt instead of re-picking, and saving a project
 * writes to a real file the user chose. Handles persist in
 * IndexedDB (they are structured-cloneable). Everywhere else the
 * callers fall back to the classic file input / download, and the UI
 * says re-picking is needed. Nothing is uploaded either way.
 */

interface FileHandleLike {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  queryPermission?: (descriptor: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (descriptor: { mode: 'read' }) => Promise<PermissionState>;
  createWritable?: () => Promise<{
    write: (data: string) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

interface WindowWithPickers {
  showOpenFilePicker?: (options?: unknown) => Promise<FileHandleLike[]>;
  showSaveFilePicker?: (options?: unknown) => Promise<FileHandleLike>;
}

const DB_NAME = 'kinetika-handles';
const STORE = 'handles';

export function fileAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as WindowWithPickers).showOpenFilePicker === 'function'
  );
}

/** Pick a video via File System Access; null when unsupported/cancelled. */
export async function pickVideoFileAccess(): Promise<{
  file: File;
  handle: FileHandleLike;
} | null> {
  const picker = (window as WindowWithPickers).showOpenFilePicker;
  if (!picker) return null;
  try {
    const [handle] = await picker({
      types: [
        {
          description: 'Video',
          accept: {
            'video/*': ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.mpg', '.mpeg', '.ts'],
          },
        },
      ],
      multiple: false,
    });
    if (!handle) return null;
    return { file: await handle.getFile(), handle };
  } catch {
    return null; // Cancelled or denied: caller falls back.
  }
}

/** Save text to a user-chosen file; false when unsupported/cancelled. */
export async function saveTextFileAccess(
  suggestedName: string,
  text: string,
): Promise<boolean> {
  const picker = (window as WindowWithPickers).showSaveFilePicker;
  if (!picker) return false;
  try {
    const handle = await picker({
      suggestedName,
      types: [{ description: 'Kinetika project', accept: { 'application/json': ['.json'] } }],
    });
    if (!handle.createWritable) return false;
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
    return true;
  } catch {
    return false;
  }
}

function openHandleDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Remember a handle under the video name for recent-file reopen. */
export async function rememberHandle(name: string, handle: unknown): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  try {
    db.transaction(STORE, 'readwrite').objectStore(STORE).put(handle, name);
  } catch {
    // Best-effort.
  }
}

/**
 * Reopen a remembered recent file, asking permission when the
 * browser requires it. Null when unknown/denied/unsupported.
 */
export async function reopenHandle(name: string): Promise<File | null> {
  const db = await openHandleDb();
  if (!db) return null;
  const handle = await new Promise<FileHandleLike | null>((resolve) => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(name);
      request.onsuccess = () => resolve((request.result as FileHandleLike) ?? null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  if (!handle || typeof handle.getFile !== 'function') return null;
  try {
    if (handle.queryPermission) {
      let state = await handle.queryPermission({ mode: 'read' });
      if (state === 'prompt' && handle.requestPermission) {
        state = await handle.requestPermission({ mode: 'read' });
      }
      if (state !== 'granted') return null;
    }
    return await handle.getFile();
  } catch {
    return null;
  }
}
