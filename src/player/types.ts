// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Playback engine abstraction.
 *
 * Phase 1 ships an HTML5 <video> adapter (software decode in the webview,
 * works everywhere, CPU-first). A later phase replaces it with an FFmpeg/Rust
 * frame-extraction engine (frame cache, proxy files, optional hardware
 * decode) behind this same interface, so UI and core logic do not change.
 */

export interface VideoSource {
  /** Display name (file name). */
  name: string;
  /** URL the engine can play: blob: URL on web, asset: URL under Tauri. */
  url: string;
  /** Absolute path when known (Tauri desktop), for the future FFmpeg engine. */
  path?: string;
  /** Original http(s) URL when opened by URL (library reopen). */
  remoteUrl?: string;
  /**
   * True when the remote server allows CORS reads, so the media
   * element loads with crossOrigin=anonymous and canvas capture
   * (tracking/detection/thumbnails) can read pixels. False/absent
   * for local sources and non-CORS streams (playback only).
   */
  corsCapture?: boolean;
}

export interface VideoMetadata {
  duration: number; // seconds, NaN until known
  width: number;
  height: number;
}

export interface PlayerState {
  playing: boolean;
  time: number; // seconds
  rate: number;
  ended: boolean;
}

export type PlayerEvent = 'timeupdate' | 'play' | 'pause' | 'ended' | 'metadata' | 'error';

export interface VideoPlayer {
  load(source: VideoSource): void;
  play(): Promise<void>;
  pause(): void;
  seek(time: number): void;
  setRate(rate: number): void;
  getState(): PlayerState;
  getMetadata(): VideoMetadata;
  on(event: PlayerEvent, handler: () => void): () => void;
  dispose(): void;
}
