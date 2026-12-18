// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { layoutReport, type ReportInput } from './report';

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

function input(keyframeCount: number): ReportInput {
  return {
    videoName: 'partita.mp4',
    dateText: '18/12/2026',
    metaText: '1280x720',
    keyframes: Array.from({ length: keyframeCount }, (_, i) => ({
      timecode: `00:00:0${i}.000`,
      comment: `Commento numero ${i} con un po' di testo da mandare a capo.`,
      jpeg,
      pixelWidth: 1280,
      pixelHeight: 720,
    })),
    annotations: [
      { timecode: '00:00:01.000', typeLabel: 'Linea', label: 'attacco', measurement: '3.20 m' },
    ],
    tracks: [],
    labels: {
      title: 'Report Kinetika',
      video: 'Video',
      date: 'Data',
      keyframesTitle: 'Keyframe',
      noKeyframes: 'Nessun keyframe',
      imageUnavailable: 'Immagine non disponibile',
      annotationsTitle: 'Annotazioni',
      noAnnotations: 'Nessuna annotazione',
      tracksTitle: 'Tracce',
      noTracks: 'Nessuna traccia',
      trackLine: (s) => `${s.name}: ${s.samples}`,
      footer: 'Kinetika',
    },
  };
}

describe('layoutReport', () => {
  it('lays out title, keyframes with images and summaries', () => {
    const pages = layoutReport(input(2));
    const elements = pages.flatMap((p) => p.elements);
    const texts = elements
      .filter((e) => e.kind === 'text')
      .map((e) => (e.kind === 'text' ? e.text : ''));
    expect(texts).toContain('Report Kinetika');
    expect(texts).toContain('Video: partita.mp4');
    expect(texts.some((t) => t.includes('Commento numero 0'))).toBe(true);
    expect(texts.some((t) => t.includes('3.20 m'))).toBe(true);
    expect(texts).toContain('Nessuna traccia');
    expect(elements.filter((e) => e.kind === 'image')).toHaveLength(2);
    // Footer with page number on every page.
    for (const [i, page] of pages.entries()) {
      const footer = page.elements[page.elements.length - 1];
      expect(footer?.kind === 'text' && footer.text).toBe(`Kinetika - ${i + 1}`);
    }
  });

  it('paginates many keyframes without overflowing the page', () => {
    const pages = layoutReport(input(12));
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages) {
      for (const element of page.elements) {
        if (element.kind === 'image') {
          expect(element.y + element.height).toBeLessThanOrEqual(841.89 - 40);
        }
      }
    }
  });

  it('handles empty sections', () => {
    const empty = input(0);
    empty.annotations = [];
    const pages = layoutReport(empty);
    const texts = pages
      .flatMap((p) => p.elements)
      .filter((e) => e.kind === 'text')
      .map((e) => (e.kind === 'text' ? e.text : ''));
    expect(texts).toContain('Nessun keyframe');
    expect(texts).toContain('Nessuna annotazione');
  });
});
