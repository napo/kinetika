// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { PerformanceMode } from '../core/performance';
import type { TranslationKey } from '../i18n/en';
import { isTauri } from './openVideo';

/**
 * Typed client for the Rust FFmpeg engine (src-tauri/src/engine.rs).
 *
 * On the web (or if the desktop shell is absent) every call resolves to null
 * and the app keeps working through the HTML5 player: the engine is an
 * enhancement, never a requirement. Rust errors carry stable English codes;
 * `engineErrorKey` maps them to i18n keys for the UI.
 */

export interface EngineStatus {
  ffmpeg: boolean;
  ffprobe: boolean;
  ffmpegPath: string | null;
  ffprobePath: string | null;
}

export interface VideoProbe {
  path: string;
  durationSec: number;
  width: number;
  height: number;
  codec: string;
  fps: number;
  fpsRational: string;
  totalFrames: number;
  fileSizeBytes: number;
  rotationDeg: number;
  hasAudio: boolean;
}

export interface ExtractedFrame {
  timestampMs: number;
  mimeType: string;
  jpegBase64: string;
  byteLen: number;
  cached: boolean;
  hardwareDecode: boolean;
}

export interface ProxyResult {
  proxyPath: string;
  cached: boolean;
  fileSizeBytes: number;
  targetHeight: number;
  hardwareDecode: boolean;
}

export interface ProxyProgress {
  path: string;
  percent: number;
  stage: string;
}

export function engineAvailable(): boolean {
  return isTauri();
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return null;
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
  return tauriInvoke<T>(command, args);
}

export function engineStatus(): Promise<EngineStatus | null> {
  return invoke<EngineStatus>('engine_status');
}

export function probeVideo(path: string): Promise<VideoProbe | null> {
  return invoke<VideoProbe>('probe_video', { path });
}

export function extractFrame(
  path: string,
  timestampMs: number,
  maxWidth: number,
  performanceMode: PerformanceMode,
): Promise<ExtractedFrame | null> {
  return invoke<ExtractedFrame>('extract_frame', {
    path,
    timestampMs: Math.max(0, Math.round(timestampMs)),
    maxWidth,
    performanceMode,
  });
}

export function makeProxy(
  path: string,
  targetHeight: number,
  performanceMode: PerformanceMode,
): Promise<ProxyResult | null> {
  return invoke<ProxyResult>('make_proxy', { path, targetHeight, performanceMode });
}

/** Subscribe to proxy encoding progress; resolves to an unsubscribe function. */
export async function onProxyProgress(
  handler: (progress: ProxyProgress) => void,
): Promise<() => void> {
  if (!isTauri()) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');
  return listen<ProxyProgress>('proxy-progress', (event) => handler(event.payload));
}

/** Map a stable Rust error code to an i18n translation key. */
export function engineErrorKey(error: unknown): { key: TranslationKey; raw: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const code = raw.split(':')[0]?.trim() ?? '';
  switch (code) {
    case 'ffmpeg_not_found':
    case 'ffprobe_not_found':
      return { key: 'engine.ffmpegNotFound', raw };
    case 'file_not_found':
    case 'not_a_file':
      return { key: 'engine.fileNotFound', raw };
    case 'unsupported_extension':
      return { key: 'engine.unsupportedExtension', raw };
    case 'no_video_stream':
      return { key: 'engine.noVideoStream', raw };
    case 'probe_failed':
      return { key: 'engine.probeFailed', raw };
    case 'frame_extract_failed':
      return { key: 'engine.frameFailed', raw };
    case 'proxy_failed':
      return { key: 'engine.proxyFailed', raw };
    case 'timeout':
      return { key: 'engine.timeout', raw };
    case 'cache_unavailable':
      return { key: 'engine.cacheUnavailable', raw };
    default:
      return { key: 'engine.generic', raw };
  }
}
