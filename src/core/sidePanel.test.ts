// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  SIDE_PANEL_DEFAULT_WIDTH,
  clampSidePanelWidth,
  parseSidePanelWidth,
  sidePanelOverlays,
} from './sidePanel';

describe('side panel width', () => {
  it('clamps to min/max and viewport share', () => {
    expect(clampSidePanelWidth(100)).toBe(240);
    expect(clampSidePanelWidth(2000)).toBe(900);
    expect(clampSidePanelWidth(800, 1000)).toBe(800);
    expect(clampSidePanelWidth(850, 1000)).toBe(800);
    expect(clampSidePanelWidth(Number.NaN)).toBe(SIDE_PANEL_DEFAULT_WIDTH);
  });
  it('overlays only when wider than default', () => {
    expect(sidePanelOverlays(300)).toBe(false);
    expect(sidePanelOverlays(301)).toBe(true);
    expect(sidePanelOverlays(240)).toBe(false);
  });
  it('parses persisted width defensively', () => {
    expect(parseSidePanelWidth(null)).toBe(300);
    expect(parseSidePanelWidth('garbage')).toBe(300);
    expect(parseSidePanelWidth('640')).toBe(640);
  });
});
