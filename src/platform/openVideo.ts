// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { VideoSource } from '../player/types';

/**
 * Opening a video, abstracted over web and Tauri desktop.
 * Web: <input type=file> / drag-drop File objects -> blob: URL.
 * Tauri: native dialog -> absolute path + asset: URL (convertFileSrc).
 * The path is what the FFmpeg/Rust engine consumes directly.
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
  const [{ open }, { convertFileSrc }] = await Promise.all([
    import('@tauri-apps/plugin-dialog'),
    import('@tauri-apps/api/core'),
  ]);
  const selected = await open({
    multiple: false,
    filters: [{ name: 'Video', extensions: VIDEO_EXTENSIONS }],
  });
  if (!selected || typeof selected !== 'string') return null;
  const name = selected.split(/[\\/]/).pop() ?? selected;
  return { name, url: convertFileSrc(selected), path: selected };
}

/** Build a playable source from an absolute path (original or proxy file). */
export async function sourceFromPath(path: string, name?: string): Promise<VideoSource> {
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return {
    name: name ?? path.split(/[\\/]/).pop() ?? path,
    url: convertFileSrc(path),
    path,
  };
}
