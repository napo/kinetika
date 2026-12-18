// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { buildPdf, encodeWinAnsi } from './pdf';

const latin1 = (bytes: Uint8Array) =>
  [...bytes].map((b) => String.fromCharCode(b)).join('');

describe('encodeWinAnsi', () => {
  it('keeps Italian accents and maps typographic punctuation', () => {
    expect([...encodeWinAnsi('però è così')]).toEqual([
      0x70, 0x65, 0x72, 0xf2, 0x20, 0xe8, 0x20, 0x63, 0x6f, 0x73, 0xec,
    ]);
    expect([...encodeWinAnsi('“a” — b…')]).toEqual([
      0x93, 0x61, 0x94, 0x20, 0x97, 0x20, 0x62, 0x85,
    ]);
    expect([...encodeWinAnsi('🏐')]).toEqual([0x3f]);
  });
});

describe('buildPdf', () => {
  it('produces a structurally valid document with text and image', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    const pdf = buildPdf(
      [
        {
          elements: [
            { kind: 'text', x: 42, y: 60, size: 20, bold: true, text: 'Report (test) \\ però' },
            { kind: 'rule', x: 42, y: 80, width: 500 },
            {
              kind: 'image', x: 42, y: 100, width: 500, height: 281,
              jpeg, pixelWidth: 1280, pixelHeight: 720,
            },
          ],
        },
        { elements: [{ kind: 'text', x: 42, y: 60, size: 11, text: 'Pagina 2' }] },
      ],
      'Titolo',
    );
    const text = latin1(pdf);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/Type /Catalog');
    expect(text).toContain('/Count 2');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text).toContain('/Width 1280');
    // Escaped parentheses/backslash in the literal string.
    expect(text).toContain('Report \\(test\\) \\\\ per\xf2');
    // xref offsets point at real objects.
    const xrefAt = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    expect(text.slice(xrefAt, xrefAt + 4)).toBe('xref');
    const offsets = [...text.slice(xrefAt).matchAll(/^(\d{10}) 00000 n/gm)].map(
      (m) => Number(m[1]),
    );
    expect(offsets.length).toBeGreaterThan(5);
    offsets.forEach((offset, i) => {
      expect(text.slice(offset, offset + 12)).toContain(`${i + 1} 0 obj`);
    });
  });
});
