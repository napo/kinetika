// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure text importers (Kinovea parity): track points from CSV and
 * key images from SRT subtitles. Kinovea also imports TRC and
 * OpenPose pose files; those belong with automatic detection and
 * are declared as remaining gaps in docs/ROADMAP.md.
 */

import type { TrackSample } from './tracks';

export interface CsvTrackImport {
  samples: TrackSample[];
  /** Rows skipped because they did not parse. */
  skipped: number;
  /** True when coordinates looked like pixels and were normalized. */
  normalizedFromPixels: boolean;
}

function parseNumber(raw: string): number {
  return Number(raw.trim().replace(',', '.'));
}

/**
 * Parse `time,x,y` rows (header optional, `;` or `,` or tab
 * separated, extra columns ignored). Coordinates already in 0..1
 * are kept; larger values are treated as pixels and normalized by
 * the given frame size when provided, otherwise by their maximum.
 */
export function parseCsvTrack(
  text: string,
  frameSize?: { width: number; height: number },
): CsvTrackImport {
  const rows: { time: number; x: number; y: number }[] = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[;,\t]/).map((part) => part.trim());
    if (parts.length < 3) {
      skipped += 1;
      continue;
    }
    const [time, x, y] = parts.slice(0, 3).map(parseNumber);
    if (![time, x, y].every((value) => Number.isFinite(value))) {
      // Header row or junk: count only non-header-looking rows.
      if (!/time|tempo/i.test(trimmed)) skipped += 1;
      continue;
    }
    rows.push({ time: time as number, x: x as number, y: y as number });
  }
  rows.sort((a, b) => a.time - b.time);
  const maxX = Math.max(0, ...rows.map((row) => row.x));
  const maxY = Math.max(0, ...rows.map((row) => row.y));
  const pixelLike = maxX > 1.5 || maxY > 1.5;
  const scaleX = pixelLike ? (frameSize?.width ?? maxX) || 1 : 1;
  const scaleY = pixelLike ? (frameSize?.height ?? maxY) || 1 : 1;
  const samples: TrackSample[] = [];
  for (const row of rows) {
    const sample: TrackSample = {
      time: row.time,
      point: {
        x: Math.min(1, Math.max(0, row.x / scaleX)),
        y: Math.min(1, Math.max(0, row.y / scaleY)),
      },
      source: 'manual',
      confidence: 1,
    };
    const last = samples[samples.length - 1];
    if (last && Math.abs(last.time - sample.time) < 1e-6) {
      samples[samples.length - 1] = sample;
    } else {
      samples.push(sample);
    }
  }
  return { samples, skipped, normalizedFromPixels: pixelLike };
}

export interface SrtCue {
  /** Cue start in seconds. */
  time: number;
  /** Cue text, tags stripped, lines joined with a space. */
  text: string;
}

function parseSrtTime(raw: string): number | null {
  const match = raw.trim().match(/(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if (!match) return null;
  const [, h, m, s, ms] = match;
  return (
    Number(h) * 3600 + Number(m) * 60 + Number(s) +
    Number((ms as string).padEnd(3, '0')) / 1000
  );
}

/** Parse SRT subtitles into timed cues (key-image comments). */
export function parseSrt(text: string): SrtCue[] {
  const cues: SrtCue[] = [];
  for (const block of text.replace(/\r\n/g, '\n').split(/\n\n+/)) {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) continue;
    const start = parseSrtTime(
      (lines[timingIndex] as string).split('-->')[0] as string,
    );
    if (start === null) continue;
    const body = lines
      .slice(timingIndex + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();
    cues.push({ time: start, text: body });
  }
  return cues.sort((a, b) => a.time - b.time);
}
