// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Observation view transform (phase 6a): zoom, pan, mirror and 90-degree
 * rotation of a video pane, plus brightness/contrast adjustments.
 *
 * The whole stage content (video, frame still, annotation overlay) is
 * transformed as one element, so annotations, tracks and calibration
 * stay aligned with the image. Pointer positions are mapped back to
 * normalized video coordinates (0..1) with the inverse transform, so
 * drawing/tracking/calibration clicks keep working at any view.
 *
 * Geometry model, in pane pixels:
 *   video point p (normalized)
 *     -> content pixels, centered: ((p.x-0.5)*cw, (p.y-0.5)*ch)
 *     -> mirror (x flipped) in video space
 *     -> rotate clockwise by `rotation` degrees (screen coords, y down)
 *     -> scale by `zoom`
 *     -> translate by pan (stored as fractions of pane width/height)
 *     -> add the pane center.
 * The content box (cw, ch) is the unrotated video rectangle; for 90/270
 * degree rotations it is the pane box with width/height swapped, so the
 * rotated content exactly fills the pane (whose aspect is the effective,
 * rotation-aware aspect). Pure module: no DOM, fully unit-tested.
 */

import type { Point } from './homography';

export type ViewRotation = 0 | 90 | 180 | 270;

export interface ViewState {
  /** Zoom factor, 1 (fit) to 8. */
  zoom: number;
  /** Pan offset as a fraction of the pane width (x) / height (y). */
  panX: number;
  panY: number;
  /** Horizontal mirror of the source image. */
  mirror: boolean;
  rotation: ViewRotation;
  /** CSS filter factors, 0.5..1.5, 1 = unchanged. */
  brightness: number;
  contrast: number;
}

export const DEFAULT_VIEW: ViewState = {
  zoom: 1,
  panX: 0,
  panY: 0,
  mirror: false,
  rotation: 0,
  brightness: 1,
  contrast: 1,
};

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;

/**
 * Calibration margin: while editing calibration, the stage zooms out
 * so a margin of this fraction of the frame is visible on every side.
 * A court corner can lie outside the shot; its handle must still be
 * placeable by dragging until the internal court lines align with the
 * real ones. Normalized calibration coordinates may therefore be
 * outside 0..1 — nothing clamps them.
 */
export const CALIBRATION_MARGIN = 0.25;

/** View with the calibration margin applied (zoom below 1 allowed). */
export function calibrationView(view: ViewState): ViewState {
  return { ...view, zoom: view.zoom / (1 + 2 * CALIBRATION_MARGIN) };
}

/** True when a normalized point lies outside the video frame. */
export function isOffFrame(point: Point): boolean {
  return point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1;
}

export interface Size {
  width: number;
  height: number;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** Aspect ratio the pane box must have for this rotation. */
export function effectiveAspect(aspect: number, rotation: ViewRotation): number {
  return rotation === 90 || rotation === 270 ? 1 / aspect : aspect;
}

/** Unrotated content box inside a pane box of the effective aspect. */
export function contentSize(pane: Size, rotation: ViewRotation): Size {
  return rotation === 90 || rotation === 270
    ? { width: pane.height, height: pane.width }
    : { width: pane.width, height: pane.height };
}

/**
 * Clamp zoom/pan/adjustments to sane ranges. Pan is limited so the
 * content cannot be dragged completely out of the pane: at zoom z the
 * content overflows by (z-1)/2 pane sizes on each side, and we allow a
 * quarter pane of extra travel so edges stay reachable.
 */
export function clampView(view: ViewState): ViewState {
  const zoom = clamp(view.zoom, MIN_ZOOM, MAX_ZOOM);
  const maxPan = Math.max(0, (zoom - 1) / 2) + (zoom > 1 ? 0.25 : 0);
  return {
    zoom,
    panX: clamp(view.panX, -maxPan, maxPan),
    panY: clamp(view.panY, -maxPan, maxPan),
    mirror: view.mirror,
    rotation: view.rotation,
    brightness: clamp(view.brightness, 0.5, 1.5),
    contrast: clamp(view.contrast, 0.5, 1.5),
  };
}

function rotate(point: Point, rotation: ViewRotation): Point {
  switch (rotation) {
    case 90:
      return { x: -point.y, y: point.x };
    case 180:
      return { x: -point.x, y: -point.y };
    case 270:
      return { x: point.y, y: -point.x };
    default:
      return point;
  }
}

function unrotate(point: Point, rotation: ViewRotation): Point {
  // Inverse of a clockwise rotation is the counter-rotation.
  return rotate(point, ((360 - rotation) % 360) as ViewRotation);
}

/** Forward map: normalized video point -> pane pixels. */
export function videoToPane(view: ViewState, pane: Size, point: Point): Point {
  const content = contentSize(pane, view.rotation);
  const centered = {
    x: (point.x - 0.5) * content.width * (view.mirror ? -1 : 1),
    y: (point.y - 0.5) * content.height,
  };
  const rotated = rotate(centered, view.rotation);
  return {
    x: pane.width / 2 + view.panX * pane.width + rotated.x * view.zoom,
    y: pane.height / 2 + view.panY * pane.height + rotated.y * view.zoom,
  };
}

/** Inverse map: pane pixels -> normalized video point (may be outside 0..1). */
export function paneToVideo(view: ViewState, pane: Size, point: Point): Point {
  const content = contentSize(pane, view.rotation);
  const unscaled = {
    x: (point.x - pane.width / 2 - view.panX * pane.width) / view.zoom,
    y: (point.y - pane.height / 2 - view.panY * pane.height) / view.zoom,
  };
  const unrotated = unrotate(unscaled, view.rotation);
  return {
    x: unrotated.x / (content.width * (view.mirror ? -1 : 1)) + 0.5,
    y: unrotated.y / content.height + 0.5,
  };
}

/** Inverse map clamped to the video rectangle (for drawing clicks). */
export function paneToVideoClamped(view: ViewState, pane: Size, point: Point): Point {
  const video = paneToVideo(view, pane, point);
  return { x: clamp(video.x, 0, 1), y: clamp(video.y, 0, 1) };
}

/**
 * Zoom by `factor` keeping the video point under `anchor` (pane pixels)
 * fixed on screen: solve for the pan that maps that point back to the
 * anchor at the new zoom.
 */
export function zoomAt(
  view: ViewState,
  pane: Size,
  anchor: Point,
  factor: number,
): ViewState {
  const zoom = clamp(view.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  if (zoom === view.zoom) return clampView(view);
  const video = paneToVideo(view, pane, anchor);
  const next: ViewState = { ...view, zoom, panX: 0, panY: 0 };
  const mapped = videoToPane(next, pane, video);
  next.panX = (anchor.x - mapped.x) / pane.width;
  next.panY = (anchor.y - mapped.y) / pane.height;
  return clampView(next);
}

/** Pan by a delta in pane pixels. */
export function panBy(view: ViewState, pane: Size, dx: number, dy: number): ViewState {
  return clampView({
    ...view,
    panX: view.panX + dx / pane.width,
    panY: view.panY + dy / pane.height,
  });
}

export function rotateView(view: ViewState, direction: 1 | -1): ViewState {
  const rotation = (((view.rotation + direction * 90) % 360) + 360) % 360;
  // Pan is expressed in pane space; after a quarter turn the old pan
  // would point along the wrong axis, so recenter (zoom is kept).
  return clampView({ ...view, rotation: rotation as ViewRotation, panX: 0, panY: 0 });
}

export function isDefaultView(view: ViewState): boolean {
  return (
    view.zoom === 1 &&
    view.panX === 0 &&
    view.panY === 0 &&
    !view.mirror &&
    view.rotation === 0 &&
    view.brightness === 1 &&
    view.contrast === 1
  );
}

/**
 * CSS transform for the content element. The element is centered in the
 * pane (position absolute, left/top 50%, negative margins of half the
 * content size), so the transform origin is the content center and the
 * list below realizes exactly the forward map above.
 */
export function viewCssTransform(view: ViewState, pane: Size): string {
  const parts = [
    `translate(${view.panX * pane.width}px, ${view.panY * pane.height}px)`,
    `scale(${view.zoom})`,
    `rotate(${view.rotation}deg)`,
  ];
  if (view.mirror) parts.push('scaleX(-1)');
  return parts.join(' ');
}

/** CSS filter for the video/frame image only (annotations stay crisp). */
export function viewCssFilter(view: ViewState): string | undefined {
  if (view.brightness === 1 && view.contrast === 1) return undefined;
  return `brightness(${view.brightness}) contrast(${view.contrast})`;
}
