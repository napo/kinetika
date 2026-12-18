// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { buildZip, crc32 } from './zip';

const enc = new TextEncoder();

/** Minimal central-directory reader to verify our own archives. */
function readCentral(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // End of central directory is the last 22 bytes (no comment).
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let pos = view.getUint32(end + 16, true);
  const entries: { name: string; crc: number; size: number; offset: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(pos, true)).toBe(0x02014b50);
    const nameLength = view.getUint16(pos + 28, true);
    entries.push({
      name: new TextDecoder().decode(zip.slice(pos + 46, pos + 46 + nameLength)),
      crc: view.getUint32(pos + 16, true),
      size: view.getUint32(pos + 24, true),
      offset: view.getUint32(pos + 42, true),
    });
    pos += 46 + nameLength;
  }
  return entries;
}

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe('buildZip', () => {
  it('writes readable local + central entries with UTF-8 names', () => {
    const zip = buildZip([
      { name: 'frame-0001.png', data: enc.encode('PNGDATA') },
      { name: 'cartella/fotogramma-à.jpg', data: new Uint8Array([1, 2, 3]) },
    ]);
    const entries = readCentral(zip);
    expect(entries.map((e) => e.name)).toEqual([
      'frame-0001.png',
      'cartella/fotogramma-à.jpg',
    ]);
    // Local header at the recorded offset, stored payload intact.
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    for (const entry of entries) {
      expect(view.getUint32(entry.offset, true)).toBe(0x04034b50);
      expect(view.getUint16(entry.offset + 8, true)).toBe(0); // store
      const nameLength = view.getUint16(entry.offset + 26, true);
      const dataStart = entry.offset + 30 + nameLength;
      const data = zip.slice(dataStart, dataStart + entry.size);
      expect(crc32(data)).toBe(entry.crc);
    }
    expect(new TextDecoder().decode(zip.slice(30 + 14, 30 + 14 + 7))).toBe('PNGDATA');
  });

  it('handles an empty archive', () => {
    const zip = buildZip([]);
    expect(zip.length).toBe(22);
    expect(readCentral(zip)).toEqual([]);
  });
});
