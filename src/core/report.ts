// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * PDF report layout (phase 7a): turns keyframe images, comments and
 * summary tables into laid-out PDF pages (core/pdf.ts renders them).
 * All strings arrive already localized from the caller, so the
 * report follows the UI language. Pure and unit-tested for
 * pagination; image bytes are embedded as JPEG.
 */

import {
  estimateTextWidth,
  wrapText,
  type TrackSummary,
} from './exportPlan';
import {
  PDF_PAGE_HEIGHT,
  PDF_PAGE_WIDTH,
  type PdfElement,
  type PdfPage,
} from './pdf';

export interface ReportKeyframe {
  timecode: string;
  comment: string;
  /** Annotated frame as JPEG bytes; null renders a placeholder note. */
  jpeg: Uint8Array | null;
  pixelWidth: number;
  pixelHeight: number;
}

export interface ReportAnnotationRow {
  timecode: string;
  typeLabel: string;
  label: string;
  measurement: string;
}

export interface ReportLabels {
  title: string;
  video: string;
  date: string;
  keyframesTitle: string;
  noKeyframes: string;
  imageUnavailable: string;
  annotationsTitle: string;
  noAnnotations: string;
  tracksTitle: string;
  noTracks: string;
  trackLine: (summary: TrackSummary) => string;
  footer: string;
}

export interface ReportInput {
  videoName: string;
  dateText: string;
  metaText: string;
  keyframes: ReportKeyframe[];
  annotations: ReportAnnotationRow[];
  tracks: TrackSummary[];
  labels: ReportLabels;
}

const MARGIN = 42;
const CONTENT_WIDTH = PDF_PAGE_WIDTH - MARGIN * 2;
const TOP = 48;
const BOTTOM = PDF_PAGE_HEIGHT - 48;
const INK: readonly [number, number, number] = [0.08, 0.1, 0.12];
const MUTED: readonly [number, number, number] = [0.35, 0.4, 0.45];
const ACCENT: readonly [number, number, number] = [0.85, 0.55, 0.05];

class PageFlow {
  pages: PdfPage[] = [];
  private elements: PdfElement[] = [];
  y = TOP;

  constructor(private readonly footer: string) {}

  private newPage() {
    this.elements.push({
      kind: 'text',
      x: MARGIN,
      y: PDF_PAGE_HEIGHT - 28,
      size: 8,
      color: MUTED,
      text: `${this.footer} - ${this.pages.length + 1}`,
    });
    this.pages.push({ elements: this.elements });
    this.elements = [];
    this.y = TOP;
  }

  /** Ensure `height` points fit; start a new page otherwise. */
  ensure(height: number) {
    if (this.y + height > BOTTOM && this.y > TOP) this.newPage();
  }

  text(
    text: string,
    options: { size?: number; bold?: boolean; color?: readonly [number, number, number]; leading?: number; x?: number } = {},
  ) {
    const size = options.size ?? 10.5;
    const leading = options.leading ?? size * 1.35;
    this.ensure(leading);
    this.elements.push({
      kind: 'text',
      x: options.x ?? MARGIN,
      y: this.y + size,
      size,
      bold: options.bold,
      color: options.color ?? INK,
      text,
    });
    this.y += leading;
  }

  wrapped(
    text: string,
    options: { size?: number; bold?: boolean; color?: readonly [number, number, number] } = {},
  ) {
    const size = options.size ?? 10.5;
    const lines = wrapText(text, CONTENT_WIDTH, (s) =>
      estimateTextWidth(s, size, options.bold),
    );
    for (const line of lines) {
      if (line === '') this.y += size * 0.7;
      else this.text(line, options);
    }
  }

  rule() {
    this.ensure(10);
    this.elements.push({
      kind: 'rule',
      x: MARGIN,
      y: this.y + 2,
      width: CONTENT_WIDTH,
      color: ACCENT,
    });
    this.y += 10;
  }

  image(jpeg: Uint8Array, pixelWidth: number, pixelHeight: number, maxHeight: number) {
    const aspect = pixelWidth > 0 && pixelHeight > 0 ? pixelWidth / pixelHeight : 16 / 9;
    let width = CONTENT_WIDTH;
    let height = width / aspect;
    if (height > maxHeight) {
      height = maxHeight;
      width = height * aspect;
    }
    this.ensure(height + 6);
    this.elements.push({
      kind: 'image',
      x: MARGIN + (CONTENT_WIDTH - width) / 2,
      y: this.y,
      width,
      height,
      jpeg,
      pixelWidth,
      pixelHeight,
    });
    this.y += height + 6;
  }

  gap(points: number) {
    this.y += points;
  }

  finish(): PdfPage[] {
    this.newPage();
    return this.pages;
  }
}

/** Lay out the full report; returns pages ready for buildPdf. */
export function layoutReport(input: ReportInput): PdfPage[] {
  const { labels } = input;
  const flow = new PageFlow(labels.footer);

  flow.text(labels.title, { size: 20, bold: true });
  flow.rule();
  flow.text(`${labels.video}: ${input.videoName}`, { size: 11 });
  flow.text(`${labels.date}: ${input.dateText}`, { size: 11, color: MUTED });
  if (input.metaText) flow.text(input.metaText, { size: 11, color: MUTED });
  flow.gap(14);

  flow.text(labels.keyframesTitle, { size: 14, bold: true });
  flow.gap(4);
  if (input.keyframes.length === 0) {
    flow.text(labels.noKeyframes, { color: MUTED });
  }
  for (const keyframe of input.keyframes) {
    // Keep image + caption together when they fit on one page.
    flow.ensure(240);
    if (keyframe.jpeg) {
      flow.image(keyframe.jpeg, keyframe.pixelWidth, keyframe.pixelHeight, 300);
    } else {
      flow.text(labels.imageUnavailable, { color: MUTED });
    }
    flow.text(keyframe.timecode, { size: 11, bold: true, color: ACCENT });
    if (keyframe.comment.trim()) flow.wrapped(keyframe.comment.trim());
    flow.gap(16);
  }

  flow.gap(6);
  flow.text(labels.annotationsTitle, { size: 14, bold: true });
  flow.gap(4);
  if (input.annotations.length === 0) {
    flow.text(labels.noAnnotations, { color: MUTED });
  }
  for (const row of input.annotations) {
    const parts = [row.timecode, row.typeLabel];
    if (row.label) parts.push(row.label);
    if (row.measurement) parts.push(row.measurement);
    flow.wrapped(parts.join('  ·  '), { size: 10 });
  }

  flow.gap(14);
  flow.text(labels.tracksTitle, { size: 14, bold: true });
  flow.gap(4);
  if (input.tracks.length === 0) {
    flow.text(labels.noTracks, { color: MUTED });
  }
  for (const summary of input.tracks) {
    flow.wrapped(labels.trackLine(summary), { size: 10 });
  }

  return flow.finish();
}
