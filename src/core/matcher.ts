// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure template matching on downscaled grayscale frames (CPU-first, no
 * dependencies). Normalized cross-correlation (NCC) over a search window
 * around a predicted position; integral images make the window mean and
 * variance O(1) per candidate, so a frame costs roughly
 * windowArea * templateArea multiply-adds on a small image.
 *
 * Honest limits: NCC template matching is fragile under occlusion, scale
 * change, rotation and motion blur. It is a semi-automatic aid: the user
 * seeds it, watches the confidence, and corrects manually when it drifts.
 */

export interface GrayImage {
  width: number;
  height: number;
  /** Row-major grayscale values 0..255, length width*height. */
  data: Float32Array;
}

/** Convert RGBA pixels (canvas ImageData layout) to grayscale. */
export function rgbaToGray(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): GrayImage {
  const data = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = rgba[i * 4] as number;
    const g = rgba[i * 4 + 1] as number;
    const b = rgba[i * 4 + 2] as number;
    data[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  return { width, height, data };
}

export interface Template {
  /** Odd size in pixels (square). */
  size: number;
  /** Row-major grayscale, mean-subtracted. */
  data: Float32Array;
  /** L2 norm of the mean-subtracted template. */
  norm: number;
}

/**
 * Extract a square template centered at (cx, cy) in image pixels.
 * Returns null when the template would leave the image or is flat
 * (zero variance: nothing to match against).
 */
export function extractTemplate(
  image: GrayImage,
  cx: number,
  cy: number,
  size: number,
): Template | null {
  const odd = size % 2 === 0 ? size + 1 : size;
  const half = Math.floor(odd / 2);
  const x0 = Math.round(cx) - half;
  const y0 = Math.round(cy) - half;
  if (x0 < 0 || y0 < 0 || x0 + odd > image.width || y0 + odd > image.height) {
    return null;
  }
  const data = new Float32Array(odd * odd);
  let sum = 0;
  for (let y = 0; y < odd; y++) {
    for (let x = 0; x < odd; x++) {
      const value = image.data[(y0 + y) * image.width + (x0 + x)] as number;
      data[y * odd + x] = value;
      sum += value;
    }
  }
  const mean = sum / data.length;
  let normSq = 0;
  for (let i = 0; i < data.length; i++) {
    data[i] = (data[i] as number) - mean;
    normSq += (data[i] as number) ** 2;
  }
  const norm = Math.sqrt(normSq);
  if (norm < 1e-6) return null;
  return { size: odd, data, norm };
}

/** Summed-area tables of values and squared values (with 1px border). */
export function integralImages(image: GrayImage): {
  sum: Float64Array;
  sumSq: Float64Array;
  stride: number;
} {
  const stride = image.width + 1;
  const sum = new Float64Array(stride * (image.height + 1));
  const sumSq = new Float64Array(stride * (image.height + 1));
  for (let y = 0; y < image.height; y++) {
    let rowSum = 0;
    let rowSumSq = 0;
    for (let x = 0; x < image.width; x++) {
      const value = image.data[y * image.width + x] as number;
      rowSum += value;
      rowSumSq += value * value;
      sum[(y + 1) * stride + (x + 1)] = (sum[y * stride + (x + 1)] as number) + rowSum;
      sumSq[(y + 1) * stride + (x + 1)] =
        (sumSq[y * stride + (x + 1)] as number) + rowSumSq;
    }
  }
  return { sum, sumSq, stride };
}

function rectSum(table: Float64Array, stride: number, x: number, y: number, size: number): number {
  const x2 = x + size;
  const y2 = y + size;
  return (
    (table[y2 * stride + x2] as number) -
    (table[y * stride + x2] as number) -
    (table[y2 * stride + x] as number) +
    (table[y * stride + x] as number)
  );
}

export interface MatchResult {
  /** Best center position in image pixels (subpixel-refined). */
  x: number;
  y: number;
  /** NCC similarity -1..1 (1 = identical patch). */
  score: number;
}

/**
 * Find the template in `image`, searching centers within `radius` pixels
 * of (cx, cy). The best integer position is refined to subpixel accuracy
 * with a parabola fit on the score surface. Returns null when the search
 * area contains no valid placement.
 */
export function matchTemplate(
  image: GrayImage,
  template: Template,
  cx: number,
  cy: number,
  radius: number,
): MatchResult | null {
  const half = Math.floor(template.size / 2);
  const area = template.size * template.size;
  const { sum, sumSq, stride } = integralImages(image);
  const minCx = Math.max(half, Math.round(cx) - radius);
  const maxCx = Math.min(image.width - half - 1, Math.round(cx) + radius);
  const minCy = Math.max(half, Math.round(cy) - radius);
  const maxCy = Math.min(image.height - half - 1, Math.round(cy) + radius);
  if (minCx > maxCx || minCy > maxCy) return null;

  const scoreAt = (centerX: number, centerY: number): number => {
    const x0 = centerX - half;
    const y0 = centerY - half;
    const windowSum = rectSum(sum, stride, x0, y0, template.size);
    const windowSumSq = rectSum(sumSq, stride, x0, y0, template.size);
    const variance = windowSumSq - (windowSum * windowSum) / area;
    if (variance <= 1e-6) return -1;
    // Cross-correlation with the mean-subtracted template; the window
    // mean term vanishes because the template sums to zero.
    let cross = 0;
    for (let y = 0; y < template.size; y++) {
      const imageRow = (y0 + y) * image.width + x0;
      const templateRow = y * template.size;
      for (let x = 0; x < template.size; x++) {
        cross +=
          (image.data[imageRow + x] as number) *
          (template.data[templateRow + x] as number);
      }
    }
    return cross / (template.norm * Math.sqrt(variance));
  };

  let bestX = minCx;
  let bestY = minCy;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let y = minCy; y <= maxCy; y++) {
    for (let x = minCx; x <= maxCx; x++) {
      const score = scoreAt(x, y);
      if (score > bestScore) {
        bestScore = score;
        bestX = x;
        bestY = y;
      }
    }
  }

  // Parabolic subpixel refinement along each axis.
  const refine = (minus: number, center: number, plus: number): number => {
    const denom = minus - 2 * center + plus;
    if (Math.abs(denom) < 1e-9) return 0;
    const offset = (0.5 * (minus - plus)) / denom;
    return Math.max(-1, Math.min(1, offset));
  };
  const dx =
    bestX > minCx && bestX < maxCx
      ? refine(scoreAt(bestX - 1, bestY), bestScore, scoreAt(bestX + 1, bestY))
      : 0;
  const dy =
    bestY > minCy && bestY < maxCy
      ? refine(scoreAt(bestX, bestY - 1), bestScore, scoreAt(bestX, bestY + 1))
      : 0;
  return { x: bestX + dx, y: bestY + dy, score: bestScore };
}
