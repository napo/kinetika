// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  CALIBRATION_MARGIN,
  DEFAULT_VIEW,
  calibrationView,
  isOffFrame,
  clampView,
  contentSize,
  effectiveAspect,
  isDefaultView,
  panBy,
  paneToVideo,
  paneToVideoClamped,
  rotateView,
  videoToPane,
  zoomAt,
  type ViewRotation,
  type ViewState,
} from './viewTransform';

const PANE = { width: 1280, height: 720 };
const PANE_PORTRAIT = { width: 720, height: 1280 };

const view = (partial: Partial<ViewState>): ViewState => ({
  ...DEFAULT_VIEW,
  ...partial,
});

describe('view transform forward/inverse', () => {
  it('identity view maps corners to pane corners', () => {
    expect(videoToPane(DEFAULT_VIEW, PANE, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(videoToPane(DEFAULT_VIEW, PANE, { x: 1, y: 1 })).toEqual({
      x: PANE.width,
      y: PANE.height,
    });
    expect(paneToVideo(DEFAULT_VIEW, PANE, { x: 640, y: 360 })).toEqual({
      x: 0.5,
      y: 0.5,
    });
  });

  it('round-trips under zoom, pan, mirror and every rotation', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0.25, y: 0.75 },
      { x: 0.9, y: 0.1 },
      { x: 0.5, y: 0.5 },
    ];
    for (const rotation of [0, 90, 180, 270] as ViewRotation[]) {
      const pane = rotation === 90 || rotation === 270 ? PANE_PORTRAIT : PANE;
      for (const mirror of [false, true]) {
        const v = view({ zoom: 3.2, panX: 0.18, panY: -0.12, mirror, rotation });
        for (const point of points) {
          const back = paneToVideo(v, pane, videoToPane(v, pane, point));
          expect(back.x).toBeCloseTo(point.x, 10);
          expect(back.y).toBeCloseTo(point.y, 10);
        }
      }
    }
  });

  it('mirror flips left and right', () => {
    const v = view({ mirror: true });
    const left = videoToPane(v, PANE, { x: 0, y: 0.5 });
    expect(left.x).toBeCloseTo(PANE.width, 10);
    expect(paneToVideo(v, PANE, { x: 0, y: 360 }).x).toBeCloseTo(1, 10);
  });

  it('90-degree rotation sends the top-left corner to the top-right', () => {
    // Clockwise rotation: video top-left ends up at pane top-right.
    const v = view({ rotation: 90 });
    const corner = videoToPane(v, PANE_PORTRAIT, { x: 0, y: 0 });
    expect(corner.x).toBeCloseTo(PANE_PORTRAIT.width, 10);
    expect(corner.y).toBeCloseTo(0, 10);
    const back = paneToVideo(v, PANE_PORTRAIT, {
      x: PANE_PORTRAIT.width,
      y: 0,
    });
    expect(back.x).toBeCloseTo(0, 10);
    expect(back.y).toBeCloseTo(0, 10);
  });

  it('clamped inverse keeps drawing clicks inside the video', () => {
    const v = view({ zoom: 2, panX: 0.4 });
    const point = paneToVideoClamped(v, PANE, { x: -500, y: 5000 });
    expect(point.x).toBeGreaterThanOrEqual(0);
    expect(point.x).toBeLessThanOrEqual(1);
    expect(point.y).toBe(1);
  });
});

describe('zoom and pan', () => {
  it('zoomAt keeps the anchored video point fixed on screen', () => {
    const anchor = { x: 900, y: 200 };
    const before = paneToVideo(DEFAULT_VIEW, PANE, anchor);
    const zoomed = zoomAt(DEFAULT_VIEW, PANE, anchor, 2.5);
    expect(zoomed.zoom).toBeCloseTo(2.5, 10);
    const after = videoToPane(zoomed, PANE, before);
    expect(after.x).toBeCloseTo(anchor.x, 6);
    expect(after.y).toBeCloseTo(anchor.y, 6);
  });

  it('zoomAt also anchors under mirror and rotation', () => {
    const v = view({ mirror: true, rotation: 270, zoom: 1.5 });
    const anchor = { x: 200, y: 900 };
    const before = paneToVideo(v, PANE_PORTRAIT, anchor);
    const zoomed = zoomAt(v, PANE_PORTRAIT, anchor, 2);
    const after = videoToPane(zoomed, PANE_PORTRAIT, before);
    expect(after.x).toBeCloseTo(anchor.x, 6);
    expect(after.y).toBeCloseTo(anchor.y, 6);
  });

  it('zoom is clamped to 1..8 and pan follows', () => {
    expect(zoomAt(DEFAULT_VIEW, PANE, { x: 0, y: 0 }, 100).zoom).toBe(8);
    const out = zoomAt(view({ zoom: 2, panX: 0.3 }), PANE, { x: 640, y: 360 }, 0.1);
    expect(out.zoom).toBe(1);
    expect(out.panX).toBe(0);
    expect(out.panY).toBe(0);
  });

  it('panBy moves in pane pixels and clamps travel', () => {
    const v = panBy(view({ zoom: 2 }), PANE, 128, -72);
    expect(v.panX).toBeCloseTo(0.1, 10);
    expect(v.panY).toBeCloseTo(-0.1, 10);
    const far = panBy(view({ zoom: 2 }), PANE, 100000, 0);
    expect(far.panX).toBeLessThanOrEqual(0.75);
    // At zoom 1 there is nowhere to pan.
    expect(panBy(DEFAULT_VIEW, PANE, 200, 200).panX).toBe(0);
  });

  it('clampView bounds adjustments', () => {
    const v = clampView(view({ brightness: 3, contrast: 0.1, zoom: 0.2 }));
    expect(v.brightness).toBe(1.5);
    expect(v.contrast).toBe(0.5);
    expect(v.zoom).toBe(1);
  });
});

describe('rotation helpers', () => {
  it('effective aspect and content size swap on quarter turns', () => {
    expect(effectiveAspect(16 / 9, 0)).toBeCloseTo(16 / 9, 10);
    expect(effectiveAspect(16 / 9, 90)).toBeCloseTo(9 / 16, 10);
    expect(contentSize(PANE, 0)).toEqual(PANE);
    expect(contentSize(PANE_PORTRAIT, 90)).toEqual({
      width: PANE_PORTRAIT.height,
      height: PANE_PORTRAIT.width,
    });
  });

  it('rotateView cycles and recenters pan', () => {
    let v = view({ zoom: 2, panX: 0.2, panY: 0.1 });
    v = rotateView(v, 1);
    expect(v.rotation).toBe(90);
    expect(v.panX).toBe(0);
    expect(v.zoom).toBe(2);
    v = rotateView(rotateView(rotateView(v, 1), 1), 1);
    expect(v.rotation).toBe(0);
    expect(rotateView(DEFAULT_VIEW, -1).rotation).toBe(270);
  });

  it('isDefaultView detects any change', () => {
    expect(isDefaultView(DEFAULT_VIEW)).toBe(true);
    expect(isDefaultView(view({ mirror: true }))).toBe(false);
    expect(isDefaultView(view({ brightness: 1.1 }))).toBe(false);
  });

  it('calibrationView zooms out to reveal the margin around the frame', () => {
    const v = calibrationView(DEFAULT_VIEW);
    expect(v.zoom).toBeCloseTo(1 / (1 + 2 * CALIBRATION_MARGIN), 12);
    // Frame corners land inside the pane, margin points on the edge.
    const corner = videoToPane(v, PANE, { x: 0, y: 0 });
    expect(corner.x).toBeGreaterThan(0);
    expect(corner.y).toBeGreaterThan(0);
    const marginPoint = videoToPane(v, PANE, { x: -CALIBRATION_MARGIN, y: 0.5 });
    expect(marginPoint.x).toBeCloseTo(0, 9);
    // Round-trip keeps off-frame coordinates unclamped.
    const off = { x: -0.18, y: 1.12 };
    const back = paneToVideo(v, PANE, videoToPane(v, PANE, off));
    expect(back.x).toBeCloseTo(off.x, 12);
    expect(back.y).toBeCloseTo(off.y, 12);
    expect(isOffFrame(off)).toBe(true);
    expect(isOffFrame({ x: 0.5, y: 0.5 })).toBe(false);
    // Composes with zoom/mirror/rotation.
    const composed = calibrationView(view({ zoom: 2, mirror: true, rotation: 90 }));
    const round = paneToVideo(
      composed, PANE_PORTRAIT, videoToPane(composed, PANE_PORTRAIT, off),
    );
    expect(round.x).toBeCloseTo(off.x, 12);
    expect(round.y).toBeCloseTo(off.y, 12);
  });
});
