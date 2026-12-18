// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { buildXlsx, columnLetters, escapeXml, sanitizeSheetName } from './xlsx';

/** Extract stored (uncompressed) entries from our ZIP by name. */
function unzipStored(zip: Uint8Array): Map<string, string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const files = new Map<string, string>();
  let pos = 0;
  while (pos + 30 <= zip.length && view.getUint32(pos, true) === 0x04034b50) {
    const size = view.getUint32(pos + 18, true);
    const nameLength = view.getUint16(pos + 26, true);
    const name = new TextDecoder().decode(zip.slice(pos + 30, pos + 30 + nameLength));
    const dataStart = pos + 30 + nameLength;
    files.set(name, new TextDecoder().decode(zip.slice(dataStart, dataStart + size)));
    pos = dataStart + size;
  }
  return files;
}

describe('xlsx helpers', () => {
  it('escapes XML and sanitizes sheet names', () => {
    expect(escapeXml('<a> & "b"')).toBe('&lt;a&gt; &amp; &quot;b&quot;');
    expect(sanitizeSheetName('Tracce [1]/2', 'Sheet')).toBe('Tracce  1  2');
    expect(sanitizeSheetName('///', 'Sheet1')).toBe('Sheet1');
    expect(sanitizeSheetName('x'.repeat(40), 'S')).toHaveLength(31);
  });

  it('computes column letters', () => {
    expect(columnLetters(0)).toBe('A');
    expect(columnLetters(25)).toBe('Z');
    expect(columnLetters(26)).toBe('AA');
    expect(columnLetters(27)).toBe('AB');
  });
});

describe('buildXlsx', () => {
  it('builds a workbook whose parts parse and carry the cell values', () => {
    const xlsx = buildXlsx([
      {
        name: 'Annotazioni',
        rows: [
          ['time_s', 'type', 'label'],
          [1.5, 'line', 'però <ok> & "citato"'],
          [2, 'marker', null],
        ],
      },
      { name: 'Annotazioni', rows: [['x']] }, // duplicate name
    ]);
    const files = unzipStored(xlsx);
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    const workbook = files.get('xl/workbook.xml') as string;
    expect(workbook).toContain('name="Annotazioni"');
    expect(workbook).toContain('name="Annotazioni 2"');
    const sheet = files.get('xl/worksheets/sheet1.xml') as string;
    expect(sheet).toContain('<c r="A2"><v>1.5</v></c>');
    expect(sheet).toContain('però &lt;ok&gt; &amp; &quot;citato&quot;');
    expect(sheet).not.toContain('C3'); // null cell omitted
    // Every part is well-formed enough: balanced worksheet tags.
    expect(sheet.startsWith('<?xml')).toBe(true);
    expect(sheet.trimEnd().endsWith('</worksheet>')).toBe(true);
  });
});
