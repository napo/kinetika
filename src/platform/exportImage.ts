// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Image export rendering (phase 7a): composite a video frame with
 * the annotation overlay exactly as drawn on stage (shared
 * drawOverlayScene), build keyframe contact sheets, and trigger
 * browser downloads (same mechanism on web and in the Tauri webview).
 *
 * Deliberate choices, documented in the UI and README: the
 * observation view transform (zoom/pan/mirror/rotate) and
 * brightness/contrast are NOT baked into exports — the full native
 * frame is exported. Selection handles, draft and cursor are not
 * exported either; calibration handles are omitted (the projected
 * grid follows the show-grid setting).
 */

import { contactSheetLayout, wrapText } from '../core/exportPlan';
import { drawOverlayScene, type OverlayScene } from '../ui/overlayDraw';

export type ImageFormat = 'png' | 'jpeg';

/** Download bytes through an anchor, web and desktop webview alike. */
export function downloadBytes(
  filename: string,
  data: Uint8Array,
  mime: string,
): void {
  const blob = new Blob([data.buffer as ArrayBuffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function canvasToBytes(
  canvas: HTMLCanvasElement,
  format: ImageFormat,
  quality = 0.9,
): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      format === 'png' ? 'image/png' : 'image/jpeg',
      quality,
    );
  });
}

/**
 * Composite `drawable` (video element or still image) at native
 * resolution with the overlay scene for the export instant. The
 * caller supplies a scene already filtered to the export time
 * (visible annotations, time = export time); selection/draft/cursor
 * and calibration handles are stripped here regardless.
 */
export interface RenderFrameOptions {
  /** Exact output size (video export: even H.264 dimensions). */
  targetWidth?: number;
  targetHeight?: number;
  /** Caption band burned into the bottom (keyframe pause/slideshow). */
  caption?: string;
  captionTimecode?: string;
}

export function renderAnnotatedFrame(
  drawable: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  scene: OverlayScene,
  maxWidth = 3840,
  options: RenderFrameOptions = {},
): HTMLCanvasElement | null {
  if (sourceWidth <= 0 || sourceHeight <= 0) return null;
  const scaleDown = Math.min(1, maxWidth / sourceWidth);
  const width = options.targetWidth ?? Math.max(2, Math.round(sourceWidth * scaleDown));
  const height =
    options.targetHeight ?? Math.max(2, Math.round(sourceHeight * scaleDown));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(drawable, 0, 0, width, height);
  // Line widths/fonts are CSS pixels at a ~960 px wide stage; scale
  // them with the export resolution so they read the same.
  const scale = Math.max(1, width / 960);
  drawOverlayScene(ctx, width, height, scale, {
    ...scene,
    draft: null,
    selectedId: null,
    selectedTrackId: null,
    calibration: [],
    calibrating: false,
    cursor: null,
  });
  if (options.caption !== undefined || options.captionTimecode) {
    drawCaptionBand(ctx, width, height, scale, options);
  }
  return canvas;
}

/**
 * Bottom caption band for keyframe freeze/slideshow frames:
 * timecode plus the keyframe comment (max two wrapped lines) on a
 * translucent dark strip, sized with the export resolution.
 */
export function drawCaptionBand(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scale: number,
  options: RenderFrameOptions,
): void {
  const pad = Math.round(14 * scale);
  const timecodeSize = Math.round(20 * scale);
  const commentSize = Math.round(19 * scale);
  const lineHeight = Math.round(24 * scale);
  ctx.font = `${commentSize}px system-ui, sans-serif`;
  const lines = options.caption?.trim()
    ? wrapText(options.caption.trim(), width - pad * 2, (s) => ctx.measureText(s).width, 2)
    : [];
  const bandHeight =
    pad + timecodeSize + (lines.length > 0 ? 6 + lines.length * lineHeight : 0) + pad;
  const y = height - bandHeight;
  ctx.fillStyle = 'rgba(10, 13, 17, 0.82)';
  ctx.fillRect(0, y, width, bandHeight);
  ctx.fillStyle = '#f5a623';
  ctx.fillRect(0, y, width, Math.max(2, Math.round(3 * scale)));
  let textY = y + pad + timecodeSize;
  if (options.captionTimecode) {
    ctx.font = `700 ${timecodeSize}px ui-monospace, Consolas, monospace`;
    ctx.fillStyle = '#f5a623';
    ctx.fillText(options.captionTimecode, pad, textY);
  }
  ctx.font = `${commentSize}px system-ui, sans-serif`;
  ctx.fillStyle = '#e8edf2';
  for (const line of lines) {
    textY += lineHeight;
    ctx.fillText(line, pad, textY, width - pad * 2);
  }
}

/** Load an image element from a data URL (desktop still / thumbnail). */
export function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

export interface ContactSheetItem {
  /** Annotated frame canvas, or null when capture failed. */
  frame: HTMLCanvasElement | null;
  timecode: string;
  comment: string;
}

/**
 * Keyframe contact sheet: grid of annotated frames with timecode and
 * comment captions under a title header. Dark theme matching the app.
 */
export function renderContactSheet(
  title: string,
  items: readonly ContactSheetItem[],
  aspect: number,
): HTMLCanvasElement | null {
  if (items.length === 0) return null;
  const layout = contactSheetLayout(items.length, aspect);
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#101418';
  ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.fillStyle = '#f5a623';
  ctx.font = '700 30px system-ui, sans-serif';
  ctx.fillText(title, layout.gap, 44, layout.width - layout.gap * 2);

  items.forEach((item, index) => {
    const col = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    const x = layout.gap + col * (layout.cellWidth + layout.gap);
    const y = layout.headerHeight + layout.gap + row * (layout.imageHeight + layout.captionHeight + layout.gap);
    ctx.fillStyle = '#1a2129';
    ctx.fillRect(x, y, layout.cellWidth, layout.imageHeight);
    if (item.frame) {
      ctx.drawImage(item.frame, x, y, layout.cellWidth, layout.imageHeight);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, layout.cellWidth - 1, layout.imageHeight - 1);
    const captionY = y + layout.imageHeight;
    ctx.fillStyle = '#f5a623';
    ctx.font = '700 19px ui-monospace, Consolas, monospace';
    ctx.fillText(item.timecode, x + 4, captionY + 24);
    if (item.comment.trim()) {
      ctx.fillStyle = '#e8edf2';
      ctx.font = '16px system-ui, sans-serif';
      const lines = wrapText(
        item.comment.trim(),
        layout.cellWidth - 8,
        (s) => ctx.measureText(s).width,
        2,
      );
      lines.forEach((line, i) => {
        ctx.fillText(line, x + 4, captionY + 46 + i * 19, layout.cellWidth - 8);
      });
    }
  });
  return canvas;
}
