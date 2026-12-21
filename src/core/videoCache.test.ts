// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  CACHE_MAX_BYTES,
  CACHE_WARN_BYTES,
  cacheEligibility,
  formatBytes,
  parseCachedVideos,
} from './videoCache';

describe('cacheEligibility', () => {
  it('accepts small files without warning', () => {
    expect(cacheEligibility(10 * 1024 * 1024, null, null)).toEqual({
      ok: true, warn: false,
    });
  });
  it('warns above the size threshold', () => {
    expect(cacheEligibility(CACHE_WARN_BYTES + 1, null, null)).toEqual({
      ok: true, warn: true,
    });
  });
  it('refuses a 10 GB match file honestly', () => {
    expect(cacheEligibility(10 * 1024 ** 3, null, null)).toEqual({
      ok: false, reason: 'too-large',
    });
    expect(CACHE_MAX_BYTES).toBeLessThan(10 * 1024 ** 3);
  });
  it('refuses when quota headroom would be exceeded', () => {
    const quota = 2 * 1024 ** 3;
    expect(cacheEligibility(1024 ** 3, quota, quota * 0.5)).toEqual({
      ok: false, reason: 'quota',
    });
  });
});

describe('cached video metadata', () => {
  it('parses valid entries and drops junk', () => {
    const raw = JSON.stringify([
      { key: 'name:a.mp4', name: 'a.mp4', sizeBytes: 5, storedAt: 1, backend: 'opfs' },
      { key: 3 },
      'junk',
    ]);
    expect(parseCachedVideos(raw)).toHaveLength(1);
    expect(parseCachedVideos(null)).toEqual([]);
    expect(parseCachedVideos('{bad')).toEqual([]);
  });
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.0 GB');
  });
});
