// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { PlayerEvent, PlayerState, VideoMetadata, VideoPlayer, VideoSource } from './types';

/**
 * HTML5 <video> adapter (phase 1).
 * Limits, honestly: codec support depends on the webview (WebKitGTK on
 * Linux, WebView2 on Windows, WKWebView on macOS) and seeking is only as
 * frame-accurate as the browser allows. That is exactly what the future
 * FFmpeg/Rust engine behind the VideoPlayer interface will fix.
 */
export class Html5Player implements VideoPlayer {
  private readonly el: HTMLVideoElement;
  private objectUrl: string | null = null;

  constructor(el: HTMLVideoElement) {
    this.el = el;
    this.el.preload = 'auto';
    this.el.playsInline = true;
  }

  load(source: VideoSource): void {
    this.revoke();
    if (source.url.startsWith('blob:')) this.objectUrl = source.url;
    // CORS-open remote videos load anonymously so canvas capture
    // can read frames; non-CORS streams must NOT set crossOrigin
    // or the load itself would be blocked (playback-only instead).
    if (source.corsCapture) this.el.crossOrigin = 'anonymous';
    else this.el.removeAttribute('crossorigin');
    this.el.src = source.url;
    this.el.load();
  }

  async play(): Promise<void> {
    await this.el.play();
  }

  pause(): void {
    this.el.pause();
  }

  seek(time: number): void {
    if (Number.isFinite(time)) this.el.currentTime = Math.max(0, time);
  }

  setRate(rate: number): void {
    this.el.playbackRate = rate;
  }

  getState(): PlayerState {
    return {
      playing: !this.el.paused && !this.el.ended,
      time: this.el.currentTime || 0,
      rate: this.el.playbackRate,
      ended: this.el.ended,
    };
  }

  getMetadata(): VideoMetadata {
    return {
      duration: this.el.duration,
      width: this.el.videoWidth,
      height: this.el.videoHeight,
    };
  }

  on(event: PlayerEvent, handler: () => void): () => void {
    const map: Record<PlayerEvent, string> = {
      timeupdate: 'timeupdate',
      play: 'play',
      pause: 'pause',
      ended: 'ended',
      metadata: 'loadedmetadata',
      error: 'error',
    };
    const name = map[event];
    this.el.addEventListener(name, handler);
    return () => this.el.removeEventListener(name, handler);
  }

  dispose(): void {
    this.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.revoke();
  }

  private revoke(): void {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }
}
