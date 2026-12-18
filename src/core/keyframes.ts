// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure keyframe (key image) model, phase 6b.
 *
 * A keyframe marks a moment of interest on the pane A timeline with an
 * editable comment and a small thumbnail (JPEG data URL, captured in
 * src/platform/frameCapture.ts). Thumbnails live in the project JSON,
 * so their size is bounded here: each thumbnail is capped, and the
 * total across keyframes is capped by dropping the oldest thumbnails
 * first (comments and times are never dropped).
 */

export interface Keyframe {
  id: string;
  /** Time in seconds on the pane A timeline. */
  time: number;
  /** Editable multi-line comment (may be empty). */
  comment: string;
  /** Small JPEG data URL thumbnail, when capture succeeded. */
  thumbnail?: string;
}

/** Per-thumbnail cap in data-URL characters (~45 KB of JPEG). */
export const MAX_THUMBNAIL_CHARS = 60_000;
/** Total thumbnail budget across a project (~1.9 MB of JPEG). */
export const MAX_TOTAL_THUMBNAIL_CHARS = 2_500_000;
/** Comment length cap, keeps project files sane. */
export const MAX_COMMENT_CHARS = 2_000;

let idCounter = 0;

/** Monotonic, collision-safe-enough local id (no server, no uploads). */
export function newKeyframeId(now = Date.now()): string {
  idCounter += 1;
  return `key-${now.toString(36)}-${idCounter.toString(36)}`;
}

/** Keyframes sorted by time (stable for equal times). */
export function sortKeyframes(keyframes: Keyframe[]): Keyframe[] {
  return [...keyframes].sort((a, b) => a.time - b.time);
}

/**
 * Insert or replace the keyframe at (nearly) the same time: marking a
 * keyframe twice on the same frame refreshes its thumbnail instead of
 * duplicating it. The existing comment is preserved.
 */
export function upsertKeyframe(
  keyframes: Keyframe[],
  next: Keyframe,
  epsilon = 0.01,
): Keyframe[] {
  const existing = keyframes.find((k) => Math.abs(k.time - next.time) <= epsilon);
  if (!existing) return sortKeyframes([...keyframes, next]);
  return sortKeyframes(
    keyframes.map((k) =>
      k.id === existing.id
        ? { ...k, thumbnail: next.thumbnail ?? k.thumbnail }
        : k,
    ),
  );
}

/**
 * Time of the previous/next keyframe relative to `time`, or null at
 * the ends. The epsilon keeps "next" from landing on the current
 * keyframe when the playhead sits exactly on it.
 */
export function adjacentKeyframeTime(
  keyframes: Keyframe[],
  time: number,
  direction: 1 | -1,
  epsilon = 0.001,
): number | null {
  const sorted = sortKeyframes(keyframes);
  if (direction === 1) {
    const next = sorted.find((k) => k.time > time + epsilon);
    return next ? next.time : null;
  }
  const previous = [...sorted].reverse().find((k) => k.time < time - epsilon);
  return previous ? previous.time : null;
}

/** Total data-URL characters spent on thumbnails. */
export function thumbnailChars(keyframes: Keyframe[]): number {
  return keyframes.reduce((sum, k) => sum + (k.thumbnail?.length ?? 0), 0);
}

/**
 * Enforce the total thumbnail budget by dropping thumbnails from the
 * oldest keyframes first. Keyframes themselves are always kept.
 */
export function boundKeyframes(
  keyframes: Keyframe[],
  maxTotalChars = MAX_TOTAL_THUMBNAIL_CHARS,
): Keyframe[] {
  const sorted = sortKeyframes(keyframes);
  let total = thumbnailChars(sorted);
  if (total <= maxTotalChars) return sorted;
  return sorted.map((keyframe) => {
    if (total <= maxTotalChars || !keyframe.thumbnail) return keyframe;
    total -= keyframe.thumbnail.length;
    const { thumbnail: _dropped, ...rest } = keyframe;
    return rest;
  });
}
