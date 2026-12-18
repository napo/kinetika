// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure two-video synchronization model (phase 5).
 *
 * Two timelines A and B are tied by an anchor event seen in both videos
 * (e.g. ball contact): at time `anchorA` in A the same instant is
 * `anchorB` in B. `rateRatio` is B-seconds per A-second, for captures
 * recorded at different speeds (a 240 fps slow-motion clip of a 1 s
 * action stored as 8 s of video has rateRatio 8 against a realtime
 * clip). Default 1: both videos run in realtime, whatever their fps.
 *
 * The common timeline is A's timeline. All functions clamp to the
 * known durations so stepping never leaves either video.
 */

import { clamp, frameToTime, timeToFrame } from './playback';

export interface SyncModel {
  /** Anchor event time in video A, seconds. */
  anchorA: number;
  /** Same event in video B, seconds. */
  anchorB: number;
  /** B-seconds elapsed per A-second (1 = realtime vs realtime). */
  rateRatio: number;
}

export const DEFAULT_SYNC: SyncModel = { anchorA: 0, anchorB: 0, rateRatio: 1 };

export type CompareLayout = 'side' | 'stacked' | 'overlay';

export function isCompareLayout(value: unknown): value is CompareLayout {
  return value === 'side' || value === 'stacked' || value === 'overlay';
}

/** Sanitize a possibly partial/invalid sync model from storage. */
export function normalizeSync(value: Partial<SyncModel> | null | undefined): SyncModel {
  const anchorA = value?.anchorA;
  const anchorB = value?.anchorB;
  const rateRatio = value?.rateRatio;
  return {
    anchorA: typeof anchorA === 'number' && Number.isFinite(anchorA) && anchorA >= 0 ? anchorA : 0,
    anchorB: typeof anchorB === 'number' && Number.isFinite(anchorB) && anchorB >= 0 ? anchorB : 0,
    rateRatio:
      typeof rateRatio === 'number' && Number.isFinite(rateRatio) && rateRatio > 0
        ? Math.min(100, Math.max(0.01, rateRatio))
        : 1,
  };
}

/** Time in B showing the same instant as `timeA` in A (unclamped). */
export function timeBForA(sync: SyncModel, timeA: number): number {
  return sync.anchorB + (timeA - sync.anchorA) * sync.rateRatio;
}

/** Time in A showing the same instant as `timeB` in B (unclamped). */
export function timeAForB(sync: SyncModel, timeB: number): number {
  return sync.anchorA + (timeB - sync.anchorB) / sync.rateRatio;
}

/** timeBForA clamped to B's duration (0 when duration unknown). */
export function clampedTimeBForA(sync: SyncModel, timeA: number, durationB: number): number {
  const max = Number.isFinite(durationB) && durationB > 0 ? durationB : 0;
  return clamp(timeBForA(sync, timeA), 0, max);
}

/** timeAForB clamped to A's duration (0 when duration unknown). */
export function clampedTimeAForB(sync: SyncModel, timeB: number, durationA: number): number {
  const max = Number.isFinite(durationA) && durationA > 0 ? durationA : 0;
  return clamp(timeAForB(sync, timeB), 0, max);
}

/**
 * Frame of B corresponding to a frame of A, snapped to B's frame grid.
 * This is what frame stepping uses, so repeated steps cannot drift:
 * the target is always recomputed from A's absolute frame.
 */
export function frameBForFrameA(
  sync: SyncModel,
  frameA: number,
  fpsA: number,
  fpsB: number,
  durationB: number,
): number {
  const timeB = clampedTimeBForA(sync, frameToTime(frameA, fpsA), durationB);
  return timeToFrame(timeB, fpsB);
}

/** Frame of A corresponding to a frame of B, snapped to A's frame grid. */
export function frameAForFrameB(
  sync: SyncModel,
  frameB: number,
  fpsB: number,
  fpsA: number,
  durationA: number,
): number {
  const timeA = clampedTimeAForB(sync, frameToTime(frameB, fpsB), durationA);
  return timeToFrame(timeA, fpsA);
}

/**
 * Range of the common (A) timeline where BOTH videos have picture:
 * intersection of A's span with B's span mapped into A time.
 * Returns null when the videos never overlap under this sync.
 */
export function commonRange(
  sync: SyncModel,
  durationA: number,
  durationB: number,
): { start: number; end: number } | null {
  if (!(durationA > 0) || !(durationB > 0)) return null;
  const start = Math.max(0, timeAForB(sync, 0));
  const end = Math.min(durationA, timeAForB(sync, durationB));
  return end > start ? { start, end } : null;
}

/** Playback rate B needs while A plays at `rateA` to stay in sync. */
export function playbackRateB(sync: SyncModel, rateA: number): number {
  return rateA * sync.rateRatio;
}

/**
 * Shift B by whole B-frames (fine offset adjust): moving the anchor
 * later in B makes every mapped B time later by the same amount.
 */
export function shiftAnchorBFrames(sync: SyncModel, deltaFramesB: number, fpsB: number): SyncModel {
  if (!(fpsB > 0)) return sync;
  return { ...sync, anchorB: Math.max(0, sync.anchorB + deltaFramesB / fpsB) };
}

/** Swap A and B roles: anchors exchange, rate ratio inverts. */
export function swappedSync(sync: SyncModel): SyncModel {
  return {
    anchorA: sync.anchorB,
    anchorB: sync.anchorA,
    rateRatio: 1 / sync.rateRatio,
  };
}
