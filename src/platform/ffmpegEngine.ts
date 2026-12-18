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
  /** ffprobe field_order: 'progressive', 'tt', 'bb', ... (phase 7b). */
  fieldOrder: string;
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
  deinterlace = false,
): Promise<ExtractedFrame | null> {
  return invoke<ExtractedFrame>('extract_frame', {
    path,
    timestampMs: Math.max(0, Math.round(timestampMs)),
    maxWidth,
    performanceMode,
    deinterlace,
  });
}

export function makeProxy(
  path: string,
  targetHeight: number,
  performanceMode: PerformanceMode,
  deinterlace = false,
  /** Quick range proxy: encode only the first N seconds (phase 9b). */
  rangeSec: number | null = null,
): Promise<ProxyResult | null> {
  return invoke<ProxyResult>('make_proxy', {
    path,
    targetHeight,
    performanceMode,
    deinterlace,
    rangeSec,
  });
}

/** Cancel the running proxy creation (phase 9b). */
export function cancelProxy(): Promise<null> {
  return invoke<null>('cancel_proxy');
}

// --- Annotated video export session (phase 7b) ---------------------------
// The frontend streams composited JPEG frames; Rust pipes them into
// FFmpeg (CPU x264 MP4 in the Downloads folder). One session at a time.

export interface ExportAudioSpec {
  sourcePath: string;
  startSec: number;
  endSec: number;
  speed: number;
}

export interface ExportVideoResult {
  outputPath: string;
  fileSizeBytes: number;
  framesWritten: number;
}

/** Begin a session; resolves to the final output path (Downloads). */
export function exportVideoBegin(
  outputPath: string,
  fps: number,
  durationSec: number,
  audio: ExportAudioSpec | null,
): Promise<string | null> {
  return invoke<string>('export_video_begin', { outputPath, fps, durationSec, audio });
}

export function exportVideoWriteFrame(jpegBase64: string): Promise<number | null> {
  return invoke<number>('export_video_write_frame', { jpegBase64 });
}

export function exportVideoFinish(): Promise<ExportVideoResult | null> {
  return invoke<ExportVideoResult>('export_video_finish');
}

export function exportVideoCancel(): Promise<void | null> {
  return invoke<void>('export_video_cancel');
}

// --- Favorite folder scan (phase 9a) -------------------------------------
// Bounded recursive listing of video files in a user-chosen folder,
// done in Rust so paths stay validated and no shell is involved.

export interface FolderScanEntry {
  name: string;
  path: string;
  relativePath: string;
  sizeBytes: number;
  modifiedAtMs: number;
}

export interface FolderScanResult {
  folder: string;
  entries: FolderScanEntry[];
  /** True when the entry bound cut the listing short. */
  truncated: boolean;
}

export function scanFolder(path: string): Promise<FolderScanResult | null> {
  return invoke<FolderScanResult>('scan_folder', { path });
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
    case 'export_failed':
    case 'export_not_started':
    case 'export_in_progress':
    case 'invalid_filename':
    case 'invalid_export_plan':
    case 'invalid_frame_data':
      return { key: 'engine.exportFailed', raw };
    case 'timeout':
      return { key: 'engine.timeout', raw };
    case 'cache_unavailable':
      return { key: 'engine.cacheUnavailable', raw };
    case 'folder_not_found':
    case 'not_a_folder':
      return { key: 'library.folderMissing', raw };
    default:
      return { key: 'engine.generic', raw };
  }
}
