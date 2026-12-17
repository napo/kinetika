// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { PerformanceMode } from '../core/performance';
import { isTauri } from './openVideo';

/**
 * Typed client for the Rust FFmpeg engine (src-tauri/src/engine.rs).
 *
 * On the web (or if the desktop shell is absent) every call resolves to null
 * and the app keeps working through the HTML5 player: the engine is an
 * enhancement, never a requirement. Rust errors carry stable English codes;
 * `engineErrorMessage` maps them to Italian UI text.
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

/** Map stable Rust error codes to Italian UI messages. */
export function engineErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const code = raw.split(':')[0]?.trim() ?? '';
  switch (code) {
    case 'ffmpeg_not_found':
    case 'ffprobe_not_found':
      return (
        'FFmpeg non trovato: installalo e riavvia Kinetika ' +
        '(Linux: sudo apt install ffmpeg; macOS: brew install ffmpeg; ' +
        'Windows: winget install Gyan.FFmpeg). Il player continua a funzionare.'
      );
    case 'file_not_found':
    case 'not_a_file':
      return 'File video non trovato sul disco.';
    case 'unsupported_extension':
      return 'Formato file non riconosciuto come video.';
    case 'no_video_stream':
      return 'Nessuna traccia video in questo file.';
    case 'probe_failed':
      return 'Impossibile leggere i metadati del video con ffprobe.';
    case 'frame_extract_failed':
      return 'Estrazione del fotogramma non riuscita.';
    case 'proxy_failed':
      return 'Creazione del proxy non riuscita.';
    case 'timeout':
      return 'Operazione FFmpeg troppo lunga, interrotta.';
    case 'cache_unavailable':
      return 'Cartella cache non disponibile.';
    default:
      return `Motore FFmpeg: ${raw}`;
  }
}
