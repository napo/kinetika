// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure capture helpers (phase 10): delayed-replay ring buffer and
 * recording format negotiation. Platform access (getUserMedia,
 * MediaRecorder) lives in src/ui/capture.tsx; this module stays
 * DOM-free and tested. Webcam/USB cameras exposed through standard
 * OS/browser APIs are supported; driver-based machine-vision
 * cameras (Basler, IDS, GenICam SDKs...) are out of scope.
 */

export interface DelayedFrame<T> {
  /** Capture timestamp in seconds (monotonic clock of the caller). */
  time: number;
  frame: T;
}

/**
 * Bounded ring buffer for delayed replay: frames are pushed as they
 * are captured and the frame nearest to `now - delay` is shown.
 * Memory is bounded by both the delay window and a hard frame cap,
 * so a long training session cannot grow without limit.
 */
export class DelayBuffer<T> {
  private frames: DelayedFrame<T>[] = [];

  constructor(
    private readonly maxDelaySec: number,
    private readonly maxFrames: number,
  ) {}

  get size(): number {
    return this.frames.length;
  }

  clear(): void {
    this.frames = [];
  }

  push(time: number, frame: T): void {
    const last = this.frames[this.frames.length - 1];
    if (last && time < last.time) return; // clock went backwards: drop
    this.frames.push({ time, frame });
    // Keep only what the maximum delay can still need, plus one
    // frame before the window so interpolation-free lookup at the
    // oldest delay still finds a frame.
    const cutoff = time - this.maxDelaySec;
    let drop = 0;
    while (
      drop < this.frames.length - 1 &&
      (this.frames[drop + 1] as DelayedFrame<T>).time <= cutoff
    ) {
      drop += 1;
    }
    if (drop > 0) this.frames.splice(0, drop);
    if (this.frames.length > this.maxFrames) {
      this.frames.splice(0, this.frames.length - this.maxFrames);
    }
  }

  /**
   * Frame to display at `now` for the given delay: the newest frame
   * captured at or before `now - delay`, or null while the buffer
   * has not filled up to the delay yet.
   */
  frameAt(now: number, delaySec: number): DelayedFrame<T> | null {
    const target = now - Math.max(0, delaySec);
    let found: DelayedFrame<T> | null = null;
    for (const entry of this.frames) {
      if (entry.time <= target) found = entry;
      else break;
    }
    return found;
  }
}

/** Recording mime candidates, best first (Firefox: WebM; Safari: MP4). */
export const RECORDING_MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4;codecs=avc1',
  'video/mp4',
] as const;

/** First candidate the platform can record, or null. */
export function pickRecordingMime(
  isSupported: (mime: string) => boolean,
): string | null {
  for (const mime of RECORDING_MIME_CANDIDATES) {
    if (isSupported(mime)) return mime;
  }
  return null;
}

/** File extension matching a recording mime type. */
export function recordingExtension(mime: string): string {
  return mime.includes('mp4') ? 'mp4' : 'webm';
}

/** `kinetika-capture-20261218-143005.webm` style recording name. */
export function recordingFileName(date: Date, mime: string): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `kinetika-capture-${stamp}.${recordingExtension(mime)}`;
}

/** Delay choices offered in the UI, seconds (0 = live). */
export const DELAY_OPTIONS_SEC = [0, 2, 5, 10, 15, 20, 30] as const;
export const MAX_DELAY_SEC = 30;
/** Delayed-replay sampling: enough for feedback, bounded memory. */
export const DELAY_SAMPLE_FPS = 15;
export const DELAY_MAX_FRAMES = MAX_DELAY_SEC * DELAY_SAMPLE_FPS + 2;
