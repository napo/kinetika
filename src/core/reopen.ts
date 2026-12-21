// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure reopen flow for library recents.
 *
 * The maintainer's expectation: pressing Open on a card with a saved
 * analysis lands in that analysis. The video file is only asked for
 * afterwards, and only when the platform cannot reopen it by itself
 * (web without a File System Access handle). This module decides the
 * plan and verifies a re-picked file; App owns the side effects.
 */

export interface ExpectedVideo {
  name: string;
  durationSec: number | null;
}

export type ReopenPlan =
  /** Desktop path known: open it directly. */
  | 'open-path'
  /** URL known: stream/download it again, no picker. */
  | 'open-url'
  /** Browser-private cached copy (OPFS/IndexedDB): open it, no picker. */
  | 'open-cache'
  /** Web handle remembered: ask permission and open. */
  | 'open-handle'
  /** Analysis first, then guided video re-pick. */
  | 'analysis-then-pick'
  /** No analysis: guided video pick. */
  | 'pick-video';

export interface ReopenContext {
  desktop: boolean;
  hasPath: boolean;
  hasAnalysis: boolean;
  /** File System Access available (Chrome/Edge). */
  fileAccess: boolean;
  /** A handle is remembered for this video (when known). */
  hasHandle: boolean;
  hasUrl?: boolean;
  hasCache?: boolean;
}

export type ReopenReason =
  | 'desktop-path' | 'url' | 'cache' | 'handle'
  | 'browser-no-file-access' | 'no-handle' | 'no-location';

export function reopenReason(ctx: ReopenContext): ReopenReason {
  if (ctx.desktop && ctx.hasPath) return 'desktop-path';
  if (ctx.hasUrl) return 'url';
  if (ctx.hasCache) return 'cache';
  if (!ctx.desktop && ctx.fileAccess && ctx.hasHandle) return 'handle';
  if (!ctx.desktop && !ctx.fileAccess) return 'browser-no-file-access';
  if (!ctx.desktop && ctx.fileAccess) return 'no-handle';
  return 'no-location';
}

/** Parent folder of an absolute path, for dialog hints. */
export function parentDirectory(path: string | null | undefined): string | null {
  if (!path) return null;
  const trimmed = path.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx > 0 ? trimmed.slice(0, idx) : null;
}

export function planReopen(ctx: ReopenContext): ReopenPlan {
  if (ctx.desktop && ctx.hasPath) return 'open-path';
  if (ctx.hasUrl) return 'open-url';
  if (ctx.hasCache) return 'open-cache';
  if (!ctx.desktop && ctx.fileAccess && ctx.hasHandle) return 'open-handle';
  return ctx.hasAnalysis ? 'analysis-then-pick' : 'pick-video';
}

export type ReopenState =
  | 'idle'
  | 'analysis-loaded-needs-video'
  | 'needs-video'
  | 'ready'
  | 'mismatch';

export interface ReopenSession {
  state: ReopenState;
  expected: ExpectedVideo;
  analysisLoaded: boolean;
}

export function startReopen(
  expected: ExpectedVideo,
  analysisLoaded: boolean,
): ReopenSession {
  return {
    state: analysisLoaded ? 'analysis-loaded-needs-video' : 'needs-video',
    expected,
    analysisLoaded,
  };
}

/** Duration tolerance: container rounding, not a different match. */
export const DURATION_TOLERANCE_SEC = 2;

export interface PickedVideo {
  name: string;
  durationSec: number | null;
}

export interface MatchResult {
  matched: boolean;
  nameMismatch: boolean;
  durationMismatch: boolean;
}

/**
 * Verify a re-picked file against the analysis' video. A mismatch
 * never discards the analysis: the caller warns and keeps it, the
 * user may have renamed or trimmed the file on purpose.
 */
export function verifyPickedVideo(
  expected: ExpectedVideo,
  picked: PickedVideo,
): MatchResult {
  const nameMismatch =
    expected.name.length > 0 &&
    picked.name.toLowerCase() !== expected.name.toLowerCase();
  const durationMismatch =
    expected.durationSec !== null &&
    picked.durationSec !== null &&
    Number.isFinite(picked.durationSec) &&
    Math.abs(picked.durationSec - expected.durationSec) >
      DURATION_TOLERANCE_SEC;
  return {
    matched: !nameMismatch && !durationMismatch,
    nameMismatch,
    durationMismatch,
  };
}

export function completeReopen(
  session: ReopenSession,
  picked: PickedVideo,
): { session: ReopenSession; match: MatchResult } {
  const match = verifyPickedVideo(session.expected, picked);
  return {
    session: { ...session, state: match.matched ? 'ready' : 'mismatch' },
    match,
  };
}
