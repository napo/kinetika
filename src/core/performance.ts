// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * CPU-first performance policy (pure logic, no DOM/Tauri).
 *
 * napo will not always have hardware acceleration / a GPU, so every feature
 * must work with software decode and CPU inference. Hardware acceleration is
 * an optional bonus selected by "auto" mode, never a requirement.
 */

/** "auto": use hardware acceleration when available. "cpu": force software. */
export type PerformanceMode = 'auto' | 'cpu';
export const PERFORMANCE_MODES: readonly PerformanceMode[] = ['auto', 'cpu'];
export const DEFAULT_PERFORMANCE_MODE: PerformanceMode = 'auto';

export function isPerformanceMode(value: string): value is PerformanceMode {
  return (PERFORMANCE_MODES as readonly string[]).includes(value);
}

/**
 * Whether a clip is heavy enough that a proxy (downscaled copy for analysis,
 * original kept for export) is recommended on CPU. 1080p and below plays
 * directly; above that, or very long clips, suggest a proxy.
 */
export function recommendProxy(width: number, height: number, durationSec: number): boolean {
  if (width <= 0 || height <= 0) return false;
  const megapixels = (width * height) / 1_000_000;
  if (megapixels > 2.2) return true; // above ~1080p
  return Number.isFinite(durationSec) && durationSec > 1800 && megapixels > 1;
}

/** Suggested proxy size: cap the long side, keep aspect, even dimensions. */
export function proxySize(
  width: number,
  height: number,
  maxLongSide = 1280,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, maxLongSide / Math.max(width, height));
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/**
 * CPU detection budget for the future ONNX phase: small model, downscaled
 * input, frame stride. Returns how many frames to skip between inferences so
 * analysis stays near real time on CPU; GPU (auto mode) may use stride 1.
 */
export function detectionStride(fps: number, mode: PerformanceMode): number {
  if (fps <= 0) return 1;
  // CPU target: at most ~10 inferences per second of video.
  return mode === 'cpu' ? Math.max(1, Math.round(fps / 10)) : 1;
}
