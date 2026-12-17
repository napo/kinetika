// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure logic for the FFmpeg engine (phase 2): frame-rate parsing, proxy
 * decision, cache keys and formatting. No React, no DOM, no Tauri.
 * CPU-first: a proxy is suggested whenever software playback would struggle.
 */

/** Parse an ffprobe rational frame rate such as "30000/1001" into fps. */
export function parseFrameRate(rational: string): number {
  const [numRaw, denRaw] = rational.split('/');
  const num = Number(numRaw);
  const den = denRaw === undefined ? 1 : Number(denRaw);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0 || num <= 0) return 0;
  return num / den;
}

/** Round fps for display: 29.97 stays, 30.0001 becomes 30. */
export function formatFps(fps: number): string {
  if (!Number.isFinite(fps) || fps <= 0) return '?';
  const rounded = Math.round(fps * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '?';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/**
 * Codecs webviews commonly cannot play (or only on some platforms). When the
 * probe reports one of these, a proxy is the reliable CPU-first path.
 */
export const WEBVIEW_UNFRIENDLY_CODECS: ReadonlySet<string> = new Set([
  'hevc',
  'h265',
  'prores',
  'dnxhd',
  'mpeg2video',
  'wmv3',
  'vc1',
  'mjpeg',
  'rawvideo',
]);

export type ProxyReason = 'resolution' | 'size' | 'codec' | 'duration';

export interface ProxyDecision {
  needed: boolean;
  reasons: ProxyReason[];
}

export interface ProxyInput {
  width: number;
  height: number;
  durationSec: number;
  fileSizeBytes: number;
  codec: string;
}

const PROXY_SIZE_THRESHOLD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

/**
 * Decide whether to offer a 720p proxy: above 1080p, over 2 GiB, a codec the
 * webview likely rejects, or a very long HD clip.
 */
export function proxyDecision(input: ProxyInput): ProxyDecision {
  const reasons: ProxyReason[] = [];
  const { width, height, durationSec, fileSizeBytes, codec } = input;
  if (width > 1920 || height > 1080) reasons.push('resolution');
  if (fileSizeBytes > PROXY_SIZE_THRESHOLD_BYTES) reasons.push('size');
  if (codec && WEBVIEW_UNFRIENDLY_CODECS.has(codec.toLowerCase())) reasons.push('codec');
  const megapixels = width > 0 && height > 0 ? (width * height) / 1_000_000 : 0;
  if (Number.isFinite(durationSec) && durationSec > 1800 && megapixels > 1) {
    reasons.push('duration');
  }
  return { needed: reasons.length > 0, reasons };
}

/**
 * FNV-1a 64-bit cache key, mirroring the Rust engine so frontend and backend
 * agree on cache identity for a file fingerprint plus parameters.
 */
export function cacheKey(parts: readonly (string | number)[]): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x00000100000001b3n;
  const mask = 0xffffffffffffffffn;
  const input = parts.join('|');
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i) & 0xff);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}
