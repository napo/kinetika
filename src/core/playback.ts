// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure playback math: timecode, frame stepping, rates, A-B loop.
 * No React, no DOM, no Tauri: this layer survives the future swap of the
 * HTML5 player with the FFmpeg/Rust frame-extraction engine.
 */

/** Slow-motion / fast playback rates offered by the UI. */
export const PLAYBACK_RATES = [0.1, 0.25, 0.5, 1, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** Frame rates the user can declare for frame stepping (phase 1: manual). */
export const FPS_OPTIONS = [25, 30, 50, 60] as const;
export type Fps = (typeof FPS_OPTIONS)[number];
export const DEFAULT_FPS: Fps = 30;

export function isFps(value: number): value is Fps {
  return (FPS_OPTIONS as readonly number[]).includes(value);
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Duration of one frame in seconds. */
export function frameDuration(fps: number): number {
  return fps > 0 ? 1 / fps : 0;
}

/** Frame index (0-based) containing time `t` seconds. */
export function timeToFrame(t: number, fps: number): number {
  if (fps <= 0 || !Number.isFinite(t) || t <= 0) return 0;
  return Math.floor(t * fps + 1e-9);
}

/** Start time in seconds of frame `frame`. */
export function frameToTime(frame: number, fps: number): number {
  if (fps <= 0 || frame <= 0) return 0;
  return frame / fps;
}

/**
 * Time reached by stepping `deltaFrames` from `t`, snapped to the frame grid
 * and clamped to [0, duration]. Stepping forward from inside a frame first
 * lands on the next frame boundary, like a frame-accurate player should.
 */
export function stepFrameTime(t: number, deltaFrames: number, fps: number, duration: number): number {
  const max = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const current = timeToFrame(clamp(t, 0, max), fps);
  const target = Math.max(0, current + Math.trunc(deltaFrames));
  return clamp(frameToTime(target, fps), 0, max);
}

/** Total frames in a clip of `duration` seconds (0 when unknown). */
export function totalFrames(duration: number, fps: number): number {
  if (fps <= 0 || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.floor(duration * fps);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** "HH:MM:SS.mmm" timecode. Negative/unknown input renders as zero. */
export function formatTimecode(t: number): string {
  const safe = Number.isFinite(t) && t > 0 ? t : 0;
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60) % 60;
  const hours = Math.floor(totalSec / 3600);
  return `${pad2(hours)}:${pad2(min)}:${pad2(sec)}.${String(ms).padStart(3, '0')}`;
}

/** Short human duration: "1:23" or "1:02:03". */
export function formatDuration(t: number): string {
  const safe = Number.isFinite(t) && t > 0 ? Math.round(t) : 0;
  const sec = safe % 60;
  const min = Math.floor(safe / 60) % 60;
  const hours = Math.floor(safe / 3600);
  return hours > 0 ? `${hours}:${pad2(min)}:${pad2(sec)}` : `${min}:${pad2(sec)}`;
}

/** A-B loop segment, in seconds. `a` is the in point, `b` the out point. */
export interface LoopSegment {
  a: number | null;
  b: number | null;
}

export const EMPTY_LOOP: LoopSegment = { a: null, b: null };

/** Ordered [start, end] when both points are set and form a real segment. */
export function loopRange(loop: LoopSegment): { start: number; end: number } | null {
  if (loop.a === null || loop.b === null) return null;
  const start = Math.min(loop.a, loop.b);
  const end = Math.max(loop.a, loop.b);
  return end - start > 0.01 ? { start, end } : null;
}

/**
 * Where playback should jump to keep the A-B loop, or null to keep playing.
 * Jumps back to `start` once `t` reaches/passes `end`.
 */
export function loopJumpTarget(t: number, loop: LoopSegment, enabled: boolean): number | null {
  if (!enabled) return null;
  const range = loopRange(loop);
  if (!range) return null;
  return t >= range.end ? range.start : null;
}

/** Rate label as shown in the UI: "0.1x", "1x", "2x". */
export function formatRate(rate: number): string {
  return `${Number.isInteger(rate) ? rate : rate.toFixed(2).replace(/0$/, '')}x`;
}
