// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Capture the current frame as a downscaled grayscale image for template
 * matching. Desktop: the FFmpeg engine still (frame-accurate). Web: the
 * HTML5 video element drawn to a canvas. Matching runs on at most
 * `maxWidth` pixels wide, CPU only.
 */

import { rgbaToGray, type GrayImage } from '../core/matcher';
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
