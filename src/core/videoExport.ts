// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure planning for annotated video export (phase 7b) and the
 * deinterlace filter chain. The plan is a list of shots (play a span
 * at a speed factor, or hold one instant with a caption); frames are
 * addressed by index so a long export never materializes a huge
 * frame list. The FFmpeg argument builder mirrors the Rust engine
 * command (src-tauri/src/engine.rs) — keep the two in sync; the
 * desktop encoder receives composited JPEG frames on stdin.
 */

import { sortKeyframes, type Keyframe } from './keyframes';

/** Output frame rate cap: source fps, at most 60. */
export const MAX_EXPORT_FPS = 60;
/** Hard bound for one annotated video export (output frames). */
export const MAX_VIDEO_EXPORT_FRAMES = 36000;
/** Default freeze duration on each keyframe, seconds. */
export const KEYFRAME_PAUSE_SECONDS = 1.5;
/** Default hold duration per keyframe in slideshow mode, seconds. */
export const SLIDESHOW_HOLD_SECONDS = 2.5;

export type VideoExportMode = 'range' | 'slideshow';

export interface VideoExportInput {
  mode: VideoExportMode;
  /** Range start/end in source seconds (range mode). */
  start: number;
  end: number;
  /** Playback speed baked in: 0.25 / 0.5 / 1 / 2. */
  speed: number;
  /** Freeze on each keyframe inside the range, caption burned in. */
  pauseOnKeyframes: boolean;
  pauseSeconds?: number;
  slideSeconds?: number;
  keyframes: readonly Keyframe[];
  sourceFps: number;
}

export interface ExportShot {
  kind: 'play' | 'hold';
  /** Play: span start. Hold: the frozen instant. Source seconds. */
  from: number;
  /** Play: span end (exclusive-ish). Hold: same as from. */
  to: number;
  /** Output frames this shot contributes. */
  frames: number;
  /** Caption burned into hold frames (keyframe comment), if any. */
  caption?: string;
  /** Keyframe timecode label for the caption band, if any. */
  captionTime?: number;
}

export interface VideoExportPlan {
  shots: ExportShot[];
  outputFps: number;
  totalFrames: number;
  /** Output duration in seconds (totalFrames / outputFps). */
  outputDuration: number;
  speed: number;
  /** True when totalFrames exceeds MAX_VIDEO_EXPORT_FRAMES. */
  tooLong: boolean;
  /** True when the plan contains hold shots (audio is dropped). */
  hasHolds: boolean;
}

export interface ExportFrameRef {
  /** Source instant to render, seconds. */
  sourceTime: number;
  caption?: string;
  captionTime?: number;
  /** True for freeze/slideshow frames (identical repeats). */
  hold: boolean;
}

function outputFps(sourceFps: number): number {
  const fps = sourceFps > 0 && Number.isFinite(sourceFps) ? sourceFps : 30;
  return Math.min(MAX_EXPORT_FPS, Math.max(1, fps));
}

/**
 * Build the shot list. Range mode plays [start, end] at `speed`,
 * optionally freezing on keyframes strictly inside the range (a
 * keyframe exactly at start/end would duplicate the first/last
 * frame, so it is skipped). Slideshow mode holds each keyframe.
 */
export function planVideoExport(input: VideoExportInput): VideoExportPlan {
  const fps = outputFps(input.sourceFps);
  const speed = input.speed > 0 && Number.isFinite(input.speed) ? input.speed : 1;
  const shots: ExportShot[] = [];
  const sorted = sortKeyframes([...input.keyframes]);

  const playShot = (from: number, to: number) => {
    const span = to - from;
    if (span <= 0) return;
    const frames = Math.max(1, Math.round((span / speed) * fps));
    shots.push({ kind: 'play', from, to, frames });
  };
  const holdShot = (keyframe: Keyframe, seconds: number) => {
    shots.push({
      kind: 'hold',
      from: keyframe.time,
      to: keyframe.time,
      frames: Math.max(1, Math.round(seconds * fps)),
      caption: keyframe.comment,
      captionTime: keyframe.time,
    });
  };

  if (input.mode === 'slideshow') {
    const hold = input.slideSeconds ?? SLIDESHOW_HOLD_SECONDS;
    for (const keyframe of sorted) holdShot(keyframe, hold);
  } else {
    const start = Math.max(0, Math.min(input.start, input.end));
    const end = Math.max(start, Math.max(input.start, input.end));
    if (input.pauseOnKeyframes) {
      const pause = input.pauseSeconds ?? KEYFRAME_PAUSE_SECONDS;
      let cursor = start;
      for (const keyframe of sorted) {
        if (keyframe.time <= start || keyframe.time >= end) continue;
        playShot(cursor, keyframe.time);
        holdShot(keyframe, pause);
        cursor = keyframe.time;
      }
      playShot(cursor, end);
    } else {
      playShot(start, end);
    }
  }

  const totalFrames = shots.reduce((sum, shot) => sum + shot.frames, 0);
  return {
    shots,
    outputFps: fps,
    totalFrames,
    outputDuration: totalFrames / fps,
    speed,
    tooLong: totalFrames > MAX_VIDEO_EXPORT_FRAMES,
    hasHolds: shots.some((shot) => shot.kind === 'hold'),
  };
}

/** Frame reference by output index (0-based), or null out of range. */
export function exportFrameAt(
  plan: VideoExportPlan,
  index: number,
): ExportFrameRef | null {
  if (index < 0 || index >= plan.totalFrames) return null;
  let remaining = index;
  for (const shot of plan.shots) {
    if (remaining >= shot.frames) {
      remaining -= shot.frames;
      continue;
    }
    if (shot.kind === 'hold') {
      return {
        sourceTime: shot.from,
        caption: shot.caption,
        captionTime: shot.captionTime,
        hold: true,
      };
    }
    const sourceTime = Math.min(
      shot.to,
      shot.from + (remaining / plan.outputFps) * plan.speed,
    );
    return { sourceTime, hold: false };
  }
  return null;
}

/**
 * Even output dimensions (H.264 yuv420p), never upscaled, height
 * capped at maxHeight (1080 default, 720 option).
 */
export function exportVideoSize(
  sourceWidth: number,
  sourceHeight: number,
  maxHeight: number,
): { width: number; height: number } {
  const width = Math.max(2, sourceWidth || 1280);
  const height = Math.max(2, sourceHeight || 720);
  const scale = Math.min(1, maxHeight / height);
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(width * scale), height: even(height * scale) };
}

/**
 * atempo filter chain for a speed factor. One atempo accepts
 * 0.5..100 in modern FFmpeg, but chaining 0.5 steps keeps older
 * builds (limit 2.0/0.5) working for 0.25x slow motion.
 */
export function atempoChain(speed: number): string {
  if (!(speed > 0) || speed === 1) return 'atempo=1.0';
  const parts: string[] = [];
  let remaining = speed;
  while (remaining < 0.5) {
    parts.push('atempo=0.5');
    remaining /= 0.5;
  }
  while (remaining > 2) {
    parts.push('atempo=2.0');
    remaining /= 2;
  }
  parts.push(`atempo=${remaining.toFixed(4).replace(/0+$/, '').replace(/\.$/, '.0')}`);
  return parts.join(',');
}

export interface AnnotatedVideoArgsInput {
  /** Output fps (frames arrive on stdin at this rate). */
  fps: number;
  /** Expected output duration, caps the audio track. */
  durationSec: number;
  /** Original file for the audio track, or null to drop audio. */
  audioSource: string | null;
  audioStart: number;
  audioEnd: number;
  speed: number;
  outputPath: string;
}

/**
 * FFmpeg arguments for the desktop annotated-video encoder:
 * composited JPEG frames on stdin (image2pipe), optional audio
 * from the original file trimmed and tempo-adjusted, CPU x264.
 * Mirrored in src-tauri/src/engine.rs; keep in sync.
 */
export function annotatedVideoFfmpegArgs(
  input: AnnotatedVideoArgsInput,
): string[] {
  const args = [
    '-v', 'error', '-y',
    '-f', 'image2pipe', '-framerate', formatFps(input.fps), '-i', 'pipe:0',
  ];
  if (input.audioSource) {
    args.push(
      '-ss', input.audioStart.toFixed(3),
      '-to', input.audioEnd.toFixed(3),
      '-i', input.audioSource,
    );
  }
  args.push('-map', '0:v:0');
  if (input.audioSource) {
    args.push(
      '-map', '1:a:0',
      '-af', `${atempoChain(input.speed)},apad`,
      '-c:a', 'aac', '-b:a', '160k',
    );
  }
  args.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
    '-pix_fmt', 'yuv420p',
    '-r', formatFps(input.fps),
    '-t', input.durationSec.toFixed(3),
    '-movflags', '+faststart',
    '-f', 'mp4',
    input.outputPath,
  );
  return args;
}

function formatFps(fps: number): string {
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(3);
}

/**
 * Deinterlace filter for stills/proxy (phase 7b): yadif in
 * send_frame mode (one progressive frame per input frame, timing
 * preserved), parity from stream metadata, applied to every frame
 * because the user explicitly enabled it. CPU-only, always
 * available in stock FFmpeg builds.
 */
export const DEINTERLACE_FILTER = 'yadif=mode=send_frame:parity=auto:deint=all';

/** Video filter chain: optional deinterlace, then the given scale. */
export function videoFilterChain(deinterlace: boolean, scale: string): string {
  return deinterlace ? `${DEINTERLACE_FILTER},${scale}` : scale;
}

/** Interlaced field orders reported by ffprobe (not progressive). */
export function isInterlaced(fieldOrder: string | null | undefined): boolean {
  return (
    fieldOrder === 'tt' ||
    fieldOrder === 'bb' ||
    fieldOrder === 'tb' ||
    fieldOrder === 'bt'
  );
}
