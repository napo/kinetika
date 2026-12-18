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

/** Proxy encode settings (phase 9b): fast CPU preset + fps cap. */
export const PROXY_X264_PRESET = 'ultrafast';
export const PROXY_CRF = 24;
export const PROXY_MAX_FPS = 30;
/** Above this duration the UI offers a quick range proxy too. */
export const PROXY_LONG_FILE_SEC = 1800;
/** Quick proxy covers at most this many seconds from the start/loop. */
export const PROXY_QUICK_RANGE_SEC = 600;

/**
 * Rough encode-speed model for the proxy estimate shown before
 * starting: output frames per wall-clock second on a common 4-core
 * CPU with x264 ultrafast at 720p. Deliberately conservative; the
 * live ETA during creation uses measured progress instead.
 */
export const PROXY_ESTIMATED_FPS = 90;

export interface ProxyEstimate {
  /** Seconds of video that will be encoded. */
  encodeSec: number;
  /** Output frames after the fps cap. */
  frames: number;
  /** Estimated wall-clock seconds. */
  wallSec: number;
}

export function estimateProxy(
  durationSec: number,
  sourceFps: number,
  rangeSec?: number,
): ProxyEstimate {
  const encodeSec = Math.max(
    0,
    Math.min(
      Number.isFinite(durationSec) ? durationSec : 0,
      rangeSec !== undefined && rangeSec > 0 ? rangeSec : Number.POSITIVE_INFINITY,
    ),
  );
  const fps = Math.min(
    PROXY_MAX_FPS,
    sourceFps > 0 && Number.isFinite(sourceFps) ? sourceFps : PROXY_MAX_FPS,
  );
  const frames = Math.round(encodeSec * fps);
  return { encodeSec, frames, wallSec: frames / PROXY_ESTIMATED_FPS };
}

export interface ProxyProgressState {
  percent: number;
  /** Seconds of video already encoded. */
  processedSec: number;
  elapsedSec: number;
  /** Estimated seconds remaining; null until progress is measurable. */
  etaSec: number | null;
}

/** Live proxy progress: processed video time and ETA from measured rate. */
export function proxyProgressState(
  percent: number,
  encodeSec: number,
  elapsedSec: number,
): ProxyProgressState {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
  const processedSec = (clamped / 100) * Math.max(0, encodeSec);
  const etaSec =
    clamped >= 100
      ? 0
      : clamped > 0.5 && elapsedSec > 1
        ? (elapsedSec / clamped) * (100 - clamped)
        : null;
  return { percent: clamped, processedSec, elapsedSec, etaSec };
}

/** Compact human duration for estimates: "45 s", "12 min", "1 h 05 min". */
export function formatApproxDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '?';
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')} min`;
}

export type HostPlatform = 'linux' | 'windows' | 'macos' | 'other';

/** Honest platform guess from navigator strings (pure, tested). */
export function detectPlatform(
  platform: string | null | undefined,
  userAgent: string | null | undefined,
): HostPlatform {
  const text = `${platform ?? ''} ${userAgent ?? ''}`.toLowerCase();
  if (text.includes('win')) return 'windows';
  if (text.includes('mac') || text.includes('darwin')) return 'macos';
  if (text.includes('linux') || text.includes('x11')) return 'linux';
  return 'other';
}

export interface LinuxCodecAdvice {
  distro: 'debian' | 'fedora' | 'arch';
  command: string;
}

/**
 * Packages that give WebKitGTK/GStreamer native H.264 playback on
 * Linux, per distro family. Shown only on Linux in the playback
 * failure banner; an app restart is needed after installing.
 */
export const LINUX_CODEC_ADVICE: readonly LinuxCodecAdvice[] = [
  {
    distro: 'debian',
    command:
      'sudo apt install gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad',
  },
  {
    distro: 'fedora',
    command:
      'sudo dnf install gstreamer1-libav gstreamer1-plugins-good gstreamer1-plugins-bad-free',
  },
  {
    distro: 'arch',
    command: 'sudo pacman -S gst-libav gst-plugins-good gst-plugins-bad',
  },
];
