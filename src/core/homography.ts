// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure planar homography math (DLT).
 *
 * Coordinate conventions:
 * - image points are normalized to 0..1 on both axes (resolution free);
 * - plane points are meters on a calibrated ground plane (see plane.ts).
 * No React, DOM or Tauri here: this module is unit-tested in isolation.
 */

export interface Point {
  x: number;
  y: number;
}

/** Row-major 3x3 homography, normalized so h[8] = 1 when possible. */
export type Homography = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export interface Correspondence {
  /** Source point (e.g. normalized image coordinates). */
  from: Point;
  /** Destination point (e.g. plane meters). */
  to: Point;
}

const EPS = 1e-12;

function isFinitePoint(p: Point): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** Index access for dense numeric arrays (bounds are loop-guaranteed). */
function at(values: readonly number[], index: number): number {
  return values[index] as number;
}

function rowAt(matrix: number[][], index: number): number[] {
  return matrix[index] as number[];
}

/** Solve A * x = b by Gaussian elimination with partial pivoting. */
function solveLinear(aIn: number[][], bIn: number[]): number[] | null {
  const n = bIn.length;
  const a = aIn.map((row) => [...row]);
  const b = [...bIn];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(at(rowAt(a, row), col)) > Math.abs(at(rowAt(a, pivot), col))) {
        pivot = row;
      }
    }
    if (Math.abs(at(rowAt(a, pivot), col)) < EPS) return null;
    if (pivot !== col) {
      const tmpRow = rowAt(a, pivot);
      a[pivot] = rowAt(a, col);
      a[col] = tmpRow;
      const tmpB = at(b, pivot);
      b[pivot] = at(b, col);
      b[col] = tmpB;
    }
    for (let row = col + 1; row < n; row++) {
      const factor = at(rowAt(a, row), col) / at(rowAt(a, col), col);
      for (let k = col; k < n; k++) {
        rowAt(a, row)[k] = at(rowAt(a, row), k) - factor * at(rowAt(a, col), k);
      }
      b[row] = at(b, row) - factor * at(b, col);
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = at(b, row);
    for (let k = row + 1; k < n; k++) sum -= at(rowAt(a, row), k) * at(x, k);
    x[row] = sum / at(rowAt(a, row), row);
  }
  return x.every(Number.isFinite) ? x : null;
}

/**
 * Hartley normalization: translate to centroid and scale so the mean
 * distance from the origin is sqrt(2). Keeps the DLT system conditioned
 * when image (0..1) and plane scales differ.
 */
function normalization(points: Point[]): { matrix: number[]; inverse: number[] } | null {
  const n = points.length;
  const cx = points.reduce((s, p) => s + p.x, 0) / n;
  const cy = points.reduce((s, p) => s + p.y, 0) / n;
  const meanDist =
    points.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / n;
  if (meanDist < EPS) return null;
  const s = Math.SQRT2 / meanDist;
  return {
    // [s 0 -s*cx; 0 s -s*cy; 0 0 1]
    matrix: [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1],
    inverse: [1 / s, 0, cx, 0, 1 / s, cy, 0, 0, 1],
  };
}

function multiply3(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        at(a, r * 3) * at(b, c) +
        at(a, r * 3 + 1) * at(b, 3 + c) +
        at(a, r * 3 + 2) * at(b, 6 + c);
    }
  }
  return out;
}

/**
 * Compute the homography mapping `from` points onto `to` points.
 * Needs at least 4 correspondences; with more than 4 the solution is the
 * least-squares fit (normal equations). Returns null for degenerate input
 * (too few points, duplicates, collinear points, non-finite values).
 */
export function computeHomography(pairs: Correspondence[]): Homography | null {
  if (pairs.length < 4) return null;
  if (!pairs.every((p) => isFinitePoint(p.from) && isFinitePoint(p.to))) return null;
  // Reject (near-)duplicate source or destination points: they make the
  // system rank-deficient and usually mean a mis-click.
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const pi = pairs[i] as Correspondence;
      const pj = pairs[j] as Correspondence;
      const dFrom = Math.hypot(pi.from.x - pj.from.x, pi.from.y - pj.from.y);
      const dTo = Math.hypot(pi.to.x - pj.to.x, pi.to.y - pj.to.y);
      if (dFrom < 1e-9 || dTo < 1e-9) return null;
    }
  }
  const normFrom = normalization(pairs.map((p) => p.from));
  const normTo = normalization(pairs.map((p) => p.to));
  if (!normFrom || !normTo) return null;

  // DLT with h33 = 1: for each pair, two equations in the 8 unknowns.
  const rows: number[][] = [];
  const rhs: number[] = [];
  for (const pair of pairs) {
    const f = applyHomography(normFrom.matrix as unknown as Homography, pair.from);
    const t = applyHomography(normTo.matrix as unknown as Homography, pair.to);
    if (!f || !t) return null;
    rows.push([f.x, f.y, 1, 0, 0, 0, -t.x * f.x, -t.x * f.y]);
    rhs.push(t.x);
    rows.push([0, 0, 0, f.x, f.y, 1, -t.y * f.x, -t.y * f.y]);
    rhs.push(t.y);
  }
  // Normal equations (A^T A) h = A^T b; exact for 4 points, least
  // squares beyond that.
  const ata: number[][] = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const atb = new Array<number>(8).fill(0);
  rows.forEach((row, i) => {
    for (let r = 0; r < 8; r++) {
      atb[r] = at(atb, r) + at(row, r) * at(rhs, i);
      for (let c = 0; c < 8; c++) {
        rowAt(ata, r)[c] = at(rowAt(ata, r), c) + at(row, r) * at(row, c);
      }
    }
  });
  const h = solveLinear(ata, atb);
  if (!h) return null;
  const normalizedH = [...h, 1];
  // Denormalize: H = T_to^-1 * H_norm * T_from.
  const full = multiply3(multiply3(normTo.inverse, normalizedH), normFrom.matrix);
  if (!full.every(Number.isFinite)) return null;
  const scale = Math.abs(at(full, 8)) > EPS ? at(full, 8) : 1;
  return full.map((v) => v / scale) as unknown as Homography;
}

/** Map a point through a homography; null when it lands on the horizon. */
export function applyHomography(h: Homography, p: Point): Point | null {
  const w = at(h, 6) * p.x + at(h, 7) * p.y + at(h, 8);
  if (Math.abs(w) < EPS || !Number.isFinite(w)) return null;
  const x = (at(h, 0) * p.x + at(h, 1) * p.y + at(h, 2)) / w;
  const y = (at(h, 3) * p.x + at(h, 4) * p.y + at(h, 5)) / w;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/** Inverse homography (adjugate / determinant); null when singular. */
export function invertHomography(h: Homography): Homography | null {
  const [a, b, c, d, e, f, g, i, j] = h;
  const det = a * (e * j - f * i) - b * (d * j - f * g) + c * (d * i - e * g);
  if (Math.abs(det) < EPS || !Number.isFinite(det)) return null;
  const inv = [
    (e * j - f * i) / det, (c * i - b * j) / det, (b * f - c * e) / det,
    (f * g - d * j) / det, (a * j - c * g) / det, (c * d - a * f) / det,
    (d * i - e * g) / det, (b * g - a * i) / det, (a * e - b * d) / det,
  ];
  if (!inv.every(Number.isFinite)) return null;
  const scale = Math.abs(at(inv, 8)) > EPS ? at(inv, 8) : 1;
  return inv.map((v) => v / scale) as unknown as Homography;
}

export interface ReprojectionError {
  /** Root-mean-square error in destination units. */
  rms: number;
  /** Worst single-point error in destination units. */
  max: number;
  count: number;
}

/** How well a homography reproduces its own correspondences. */
export function reprojectionError(
  h: Homography,
  pairs: Correspondence[],
): ReprojectionError | null {
  if (pairs.length === 0) return null;
  let sumSq = 0;
  let max = 0;
  for (const pair of pairs) {
    const mapped = applyHomography(h, pair.from);
    if (!mapped) return null;
    const err = Math.hypot(mapped.x - pair.to.x, mapped.y - pair.to.y);
    sumSq += err * err;
    max = Math.max(max, err);
  }
  return { rms: Math.sqrt(sumSq / pairs.length), max, count: pairs.length };
}

