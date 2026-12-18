// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Minimal PDF writer (phase 7a report export).
 *
 * Just enough PDF 1.4 for a printable report: A4 pages, Helvetica /
 * Helvetica-Bold text (WinAnsi encoding, so Italian accents work),
 * horizontal rules and embedded JPEG images (DCTDecode, no
 * recompression). Coordinates are points with a top-left origin,
 * like the rest of the UI; the writer flips them to PDF space.
 * Hand-rolled on purpose: no runtime dependency for one document.
 */

export interface PdfText {
  kind: 'text';
  x: number;
  /** Baseline position from the top of the page. */
  y: number;
  size: number;
  bold?: boolean;
  /** RGB 0..1. Default near-black. */
  color?: readonly [number, number, number];
  text: string;
}

export interface PdfImage {
  kind: 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  /** Raw JPEG bytes. */
  jpeg: Uint8Array;
  /** Pixel dimensions of the JPEG. */
  pixelWidth: number;
  pixelHeight: number;
}

export interface PdfRule {
  kind: 'rule';
  x: number;
  y: number;
  width: number;
  color?: readonly [number, number, number];
}

export type PdfElement = PdfText | PdfImage | PdfRule;

export interface PdfPage {
  elements: PdfElement[];
}

export const PDF_PAGE_WIDTH = 595.28; // A4
export const PDF_PAGE_HEIGHT = 841.89;

/**
 * Encode a JS string to WinAnsi (CP1252) bytes. Characters outside
 * WinAnsi become '?'; the common typographic punctuation that CP1252
 * has in 0x80-0x9F is mapped explicitly.
 */
export function encodeWinAnsi(text: string): Uint8Array {
  const extra = new Map<number, number>([
    [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84],
    [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
    [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
    [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
    [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
    [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
    [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
  ]);
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) bytes.push(code);
    else bytes.push(extra.get(code) ?? 0x3f);
  }
  return new Uint8Array(bytes);
}

/** Escape WinAnsi bytes for a PDF literal string. */
function pdfString(text: string): Uint8Array {
  const raw = encodeWinAnsi(text);
  const out: number[] = [0x28]; // (
  for (const byte of raw) {
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out.push(0x5c);
    if (byte < 0x20) {
      const octal = byte.toString(8).padStart(3, '0');
      out.push(0x5c, ...[...octal].map((c) => c.charCodeAt(0)));
    } else {
      out.push(byte);
    }
  }
  out.push(0x29); // )
  return new Uint8Array(out);
}

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);
const num = (value: number): string => {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
};

/** Build a complete PDF document from laid-out pages. */
export function buildPdf(pages: readonly PdfPage[], title: string): Uint8Array {
  // Object plan: 1 catalog, 2 pages, 3/4 fonts, then per page a page
  // object + content stream, with image XObjects allocated as needed.
  interface Obj {
    body: Uint8Array;
  }
  const objects: Obj[] = [];
  const addObject = (body: Uint8Array): number => {
    objects.push({ body });
    return objects.length; // 1-based object number
  };
  const streamObject = (dict: string, data: Uint8Array): Uint8Array => {
    const head = ascii(`<< ${dict} /Length ${data.length} >>\nstream\n`);
    const tail = ascii('\nendstream');
    const out = new Uint8Array(head.length + data.length + tail.length);
    out.set(head, 0);
    out.set(data, head.length);
    out.set(tail, head.length + data.length);
    return out;
  };

  // Reserve 1 (catalog) and 2 (pages); fill them in at the end.
  addObject(new Uint8Array());
  addObject(new Uint8Array());
  const fontRegular = addObject(
    ascii('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
  );
  const fontBold = addObject(
    ascii('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
  );

  const pageObjectNumbers: number[] = [];
  for (const page of pages) {
    const content: Uint8Array[] = [];
    const xobjects: string[] = [];
    let imageIndex = 0;
    for (const element of page.elements) {
      if (element.kind === 'text') {
        const [r, g, b] = element.color ?? [0.08, 0.1, 0.12];
        content.push(
          ascii(
            `BT /${element.bold ? 'F2' : 'F1'} ${num(element.size)} Tf ` +
              `${num(r)} ${num(g)} ${num(b)} rg ` +
              `${num(element.x)} ${num(PDF_PAGE_HEIGHT - element.y)} Td `,
          ),
          pdfString(element.text),
          ascii(' Tj ET\n'),
        );
      } else if (element.kind === 'rule') {
        const [r, g, b] = element.color ?? [0.75, 0.78, 0.82];
        const y = PDF_PAGE_HEIGHT - element.y;
        content.push(
          ascii(
            `${num(r)} ${num(g)} ${num(b)} RG 0.7 w ` +
              `${num(element.x)} ${num(y)} m ${num(element.x + element.width)} ${num(y)} l S\n`,
          ),
        );
      } else {
        imageIndex += 1;
        const name = `Im${imageIndex}`;
        const objectNumber = addObject(
          streamObject(
            `/Type /XObject /Subtype /Image /Width ${element.pixelWidth} ` +
              `/Height ${element.pixelHeight} /ColorSpace /DeviceRGB ` +
              `/BitsPerComponent 8 /Filter /DCTDecode`,
            element.jpeg,
          ),
        );
        xobjects.push(`/${name} ${objectNumber} 0 R`);
        const y = PDF_PAGE_HEIGHT - element.y - element.height;
        content.push(
          ascii(
            `q ${num(element.width)} 0 0 ${num(element.height)} ` +
              `${num(element.x)} ${num(y)} cm /${name} Do Q\n`,
          ),
        );
      }
    }
    const contentLength = content.reduce((sum, chunk) => sum + chunk.length, 0);
    const contentBytes = new Uint8Array(contentLength);
    let pos = 0;
    for (const chunk of content) {
      contentBytes.set(chunk, pos);
      pos += chunk.length;
    }
    const contentObject = addObject(streamObject('', contentBytes));
    const resources =
      `<< /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >>` +
      (xobjects.length > 0 ? ` /XObject << ${xobjects.join(' ')} >>` : '') +
      ' >>';
    const pageObject = addObject(
      ascii(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PDF_PAGE_WIDTH)} ${num(PDF_PAGE_HEIGHT)}] ` +
          `/Resources ${resources} /Contents ${contentObject} 0 R >>`,
      ),
    );
    pageObjectNumbers.push(pageObject);
  }

  const infoObject = addObject(
    (() => {
      const head = ascii('<< /Title ');
      const titleBytes = pdfString(title);
      const tail = ascii(' /Producer (Kinetika) >>');
      const out = new Uint8Array(head.length + titleBytes.length + tail.length);
      out.set(head, 0);
      out.set(titleBytes, head.length);
      out.set(tail, head.length + titleBytes.length);
      return out;
    })(),
  );

  objects[0] = { body: ascii('<< /Type /Catalog /Pages 2 0 R >>') };
  objects[1] = {
    body: ascii(
      `<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] ` +
        `/Count ${pageObjectNumbers.length} >>`,
    ),
  };

  const chunks: Uint8Array[] = [ascii('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')];
  const offsets: number[] = [];
  let length = (chunks[0] as Uint8Array).length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const head = ascii(`${index + 1} 0 obj\n`);
    const tail = ascii('\nendobj\n');
    chunks.push(head, object.body, tail);
    length += head.length + object.body.length + tail.length;
  });
  const xrefOffset = length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  xref +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoObject} 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(ascii(xref));

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
