// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Resizable right column (maintainer, 2026-12-21): dragging its
 * left edge widens it OVER the video (overlay) instead of rescaling
 * the stage; restoring the default width returns the normal layout.
 */

export const SIDE_PANEL_DEFAULT_WIDTH = 300;
export const SIDE_PANEL_MIN_WIDTH = 240;
export const SIDE_PANEL_MAX_WIDTH = 900;

/** Clamp to [min, max] and to 80% of the viewport when known. */
export function clampSidePanelWidth(width: number, viewportWidth = 0): number {
  const viewportCap = viewportWidth > 0
    ? Math.max(SIDE_PANEL_MIN_WIDTH, Math.floor(viewportWidth * 0.8))
    : SIDE_PANEL_MAX_WIDTH;
  const max = Math.min(SIDE_PANEL_MAX_WIDTH, viewportCap);
  if (!Number.isFinite(width)) return SIDE_PANEL_DEFAULT_WIDTH;
  return Math.round(Math.min(max, Math.max(SIDE_PANEL_MIN_WIDTH, width)));
}

/** Wider than default = overlay above the video, stage unchanged. */
export function sidePanelOverlays(width: number): boolean {
  return width > SIDE_PANEL_DEFAULT_WIDTH;
}

export function parseSidePanelWidth(raw: string | null, viewportWidth = 0): number {
  if (!raw) return SIDE_PANEL_DEFAULT_WIDTH;
  const parsed = Number(raw);
  return Number.isFinite(parsed)
    ? clampSidePanelWidth(parsed, viewportWidth)
    : SIDE_PANEL_DEFAULT_WIDTH;
}
