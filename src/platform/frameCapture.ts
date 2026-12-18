// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Capture the current frame as a downscaled grayscale image for template
 * matching. Desktop: the FFmpeg engine still (frame-accurate). Web: the
 * HTML5 video element drawn to a canvas. Matching runs on at most
 * `maxWidth` pixels wide, CPU only.
 */

import { rgbaToGray, type GrayImage } from '../core/matcher';
import { rgbaToColorFrame, type ColorFrame } from '../core/tracker';
import type { PerformanceMode } from '../core/performance';
import { extractFrame } from './ffmpegEngine';
import { isTauri } from './openVideo';

function grayFromDrawable(
  drawable: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
): GrayImage | null {
  if (sourceWidth <= 0 || sourceHeight <= 0) return null;
  const scale = Math.min(1, maxWidth / sourceWidth);
  const width = Math.max(2, Math.round(sourceWidth * scale));
  const height = Math.max(2, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(drawable, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  return rgbaToGray(pixels.data, width, height);
}

/** Grayscale of the frame currently shown by the video element (web). */
export function captureVideoGray(
  video: HTMLVideoElement,
  maxWidth = 640,
): GrayImage | null {
  return grayFromDrawable(video, video.videoWidth, video.videoHeight, maxWidth);
}

/**
 * Grayscale frame at an exact time. On desktop the FFmpeg still is used
 * (same source as the paused overlay); on the web the caller must have
 * seeked the video element first, so this falls back to capturing it.
 */
export async function captureFrameGray(
  video: HTMLVideoElement | null,
  path: string | null,
  timeSec: number,
  performanceMode: PerformanceMode,
  maxWidth = 640,
): Promise<GrayImage | null> {
  if (path && isTauri()) {
    const frame = await extractFrame(path, timeSec * 1000, maxWidth, performanceMode);
    if (frame) {
      const image = new Image();
      const loaded = new Promise<boolean>((resolve) => {
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
      });
      image.src = `data:${frame.mimeType};base64,${frame.jpegBase64}`;
      if (await loaded) {
        return grayFromDrawable(image, image.naturalWidth, image.naturalHeight, maxWidth);
      }
    }
  }
  return video ? captureVideoGray(video, maxWidth) : null;
}

/**
 * Capture a small JPEG thumbnail data URL for a keyframe (phase 6b).
 * Prefers the desktop FFmpeg still when one is on screen (frame
 * accurate), otherwise draws the video element. Width is capped at
 * 320 px and quality stepped down until the data URL fits the
 * per-thumbnail budget, so project files stay bounded.
 */
export async function captureThumbnail(
  video: HTMLVideoElement | null,
  stillDataUrl: string | null,
  maxWidth = 320,
  maxChars = 60_000,
): Promise<string | undefined> {
  const draw = (
    drawable: CanvasImageSource,
    sourceWidth: number,
    sourceHeight: number,
  ): string | undefined => {
    if (sourceWidth <= 0 || sourceHeight <= 0) return undefined;
    for (const widthCap of [maxWidth, 240, 160]) {
      const scale = Math.min(1, widthCap / sourceWidth);
      const width = Math.max(2, Math.round(sourceWidth * scale));
      const height = Math.max(2, Math.round(sourceHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(drawable, 0, 0, width, height);
      for (const quality of [0.72, 0.55, 0.4]) {
        const url = canvas.toDataURL('image/jpeg', quality);
        if (url.length <= maxChars) return url;
      }
    }
    return undefined;
  };
  if (stillDataUrl) {
    const image = new Image();
    const loaded = new Promise<boolean>((resolve) => {
      image.onload = () => resolve(true);
      image.onerror = () => resolve(false);
    });
    image.src = stillDataUrl;
    if (await loaded) {
      const thumb = draw(image, image.naturalWidth, image.naturalHeight);
      if (thumb) return thumb;
    }
  }
  if (video && video.readyState >= 2) {
    try {
      return draw(video, video.videoWidth, video.videoHeight);
    } catch {
      // Tainted canvas or no frame yet: keyframe without thumbnail.
      return undefined;
    }
  }
  return undefined;
}

function colorFromDrawable(
  drawable: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
): ColorFrame | null {
  if (sourceWidth <= 0 || sourceHeight <= 0) return null;
  const scale = Math.min(1, maxWidth / sourceWidth);
  const width = Math.max(2, Math.round(sourceWidth * scale));
  const height = Math.max(2, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(drawable, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  return rgbaToColorFrame(pixels.data, width, height);
}

/**
 * Color frame at an exact time for the tracker. Kept at up to 1280 px
 * wide (native for typical match video): downscaling to 640 loses a
 * small ball, which is exactly what template matching must see.
 */
export async function captureFrameColor(
  video: HTMLVideoElement | null,
  path: string | null,
  timeSec: number,
  performanceMode: PerformanceMode,
  maxWidth = 1280,
): Promise<ColorFrame | null> {
  if (path && isTauri()) {
    const frame = await extractFrame(path, timeSec * 1000, maxWidth, performanceMode);
    if (frame) {
      const image = new Image();
      const loaded = new Promise<boolean>((resolve) => {
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
      });
      image.src = `data:${frame.mimeType};base64,${frame.jpegBase64}`;
      if (await loaded) {
        return colorFromDrawable(image, image.naturalWidth, image.naturalHeight, maxWidth);
      }
    }
  }
  return video
    ? colorFromDrawable(video, video.videoWidth, video.videoHeight, maxWidth)
    : null;
}

export interface RgbaFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function rgbaFromDrawable(
  drawable: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
): RgbaFrame | null {
  if (sourceWidth <= 0 || sourceHeight <= 0) return null;
  const scale = Math.min(1, maxWidth / sourceWidth);
  const width = Math.max(2, Math.round(sourceWidth * scale));
  const height = Math.max(2, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(drawable, 0, 0, width, height);
  try {
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  } catch {
    return null;
  }
}

/**
 * RGBA frame at an exact time for ONNX detection. Desktop: FFmpeg
 * still; web: caller seeks first, canvas capture. Capped at 1280 px
 * wide; the detector letterboxes to its input size.
 */
export async function captureFrameRgba(
  video: HTMLVideoElement | null,
  path: string | null,
  timeSec: number,
  performanceMode: PerformanceMode,
  maxWidth = 1280,
): Promise<RgbaFrame | null> {
  if (path && isTauri()) {
    const frame = await extractFrame(path, timeSec * 1000, maxWidth, performanceMode);
    if (frame) {
      const image = new Image();
      const loaded = new Promise<boolean>((resolve) => {
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
      });
      image.src = `data:${frame.mimeType};base64,${frame.jpegBase64}`;
      if (await loaded) {
        return rgbaFromDrawable(image, image.naturalWidth, image.naturalHeight, maxWidth);
      }
    }
  }
  return video ? rgbaFromDrawable(video, video.videoWidth, video.videoHeight, maxWidth) : null;
}
