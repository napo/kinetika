// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Browser-private video copy (opt-in): Firefox has no File System
 * Access handles and web pages cannot remember a local path, so the
 * only way to reopen without a picker is keeping a copy in origin
 * private storage (OPFS, IndexedDB fallback). Pure eligibility rules
 * here; platform/videoCache.ts owns the storage side effects.
 */

export interface CachedVideoMeta {
  /** Recent-video key this copy belongs to. */
  key: string;
  name: string;
  sizeBytes: number;
  storedAt: number;
  backend: 'opfs' | 'indexeddb';
}

/** Above this, warn before copying: it duplicates the file on disk. */
export const CACHE_WARN_BYTES = 500 * 1024 * 1024;
/**
 * Hard cap: browser quotas are typically a fraction of free disk and
 * a 10 GB match file would usually be refused or evicted. Desktop
 * (remembered path) is the honest route for multi-GB files.
 */
export const CACHE_MAX_BYTES = 4 * 1024 * 1024 * 1024;

export type CacheEligibility =
  | { ok: true; warn: boolean }
  | { ok: false; reason: 'too-large' | 'quota' };

export function cacheEligibility(
  sizeBytes: number,
  quotaBytes: number | null,
  usageBytes: number | null,
): CacheEligibility {
  if (sizeBytes > CACHE_MAX_BYTES) return { ok: false, reason: 'too-large' };
  if (quotaBytes !== null && usageBytes !== null) {
    // Keep 10% headroom so analysis snapshots keep working.
    if (usageBytes + sizeBytes > quotaBytes * 0.9) {
      return { ok: false, reason: 'quota' };
    }
  }
  return { ok: true, warn: sizeBytes > CACHE_WARN_BYTES };
}

export function parseCachedVideos(raw: string | null): CachedVideoMeta[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter(
      (item): item is CachedVideoMeta =>
        typeof item === 'object' && item !== null &&
        typeof (item as CachedVideoMeta).key === 'string' &&
        typeof (item as CachedVideoMeta).name === 'string' &&
        typeof (item as CachedVideoMeta).sizeBytes === 'number' &&
        ((item as CachedVideoMeta).backend === 'opfs' ||
          (item as CachedVideoMeta).backend === 'indexeddb'),
    );
  } catch {
    return [];
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = units[0] as string;
  for (const next of units.slice(1)) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}
