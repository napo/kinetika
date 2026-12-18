// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { VideoSource } from '../player/types';

/**
 * Opening a video, abstracted over web and Tauri desktop.
 * Web: <input type=file> / drag-drop File objects -> blob: URL.
 * Tauri: native dialog -> absolute path + a local range-streaming
 * http://127.0.0.1 URL from the Rust engine (phase 9b: the asset:
 * protocol does not give the webview media element proper HTTP range
 * behaviour, which broke native playback of multi-GB files on
 * WebKitGTK even with system codecs installed). The asset: URL stays
 * as fallback when the streaming server cannot start, and App retries
 * it once if streaming playback fails. The path is what the
 * FFmpeg/Rust engine consumes directly.
 */

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function sourceFromFile(file: File): VideoSource {
  return { name: file.name, url: URL.createObjectURL(file) };
}

const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'mpg', 'mpeg', 'ts'];

export function looksLikeVideo(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return VIDEO_EXTENSIONS.includes(ext);
}

/** Native open dialog under Tauri; returns null on web or when cancelled. */
export async function pickVideoNative(): Promise<VideoSource | null> {
  if (!isTauri()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    filters: [{ name: 'Video', extensions: VIDEO_EXTENSIONS }],
  });
  if (!selected || typeof selected !== 'string') return null;
  return sourceFromPath(selected);
}

/** Native folder dialog under Tauri (favorite folders, phase 9a). */
export async function pickFolderNative(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({ multiple: false, directory: true });
  return typeof selected === 'string' ? selected : null;
}

/** asset: protocol URL for a path (fallback playback route). */
export async function assetUrlForPath(path: string): Promise<string> {
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return convertFileSrc(path);
}

/**
 * Build a playable source from an absolute path (original or proxy
 * file): local range-streaming URL first, asset: fallback.
 */
export async function sourceFromPath(path: string, name?: string): Promise<VideoSource> {
  const displayName = name ?? path.split(/[\\/]/).pop() ?? path;
  if (isTauri()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const url = await invoke<string>('register_video_url', { path });
      if (url) return { name: displayName, url, path };
    } catch {
      // Streaming server unavailable: fall through to asset:.
    }
  }
  return { name: displayName, url: await assetUrlForPath(path), path };
}
