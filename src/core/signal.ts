// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure signal helpers for kinematics series: dominant-frequency
 * estimation (cadence/stride analysis) via a small DFT over the
 * resampled series. CPU-trivial for the bounded series lengths a
 * manual track produces; no dependency.
 */

export interface DominantFrequency {
  /** Dominant frequency in Hz. */
  hz: number;
  /** Period in seconds (1/hz). */
  periodSec: number;
  /** Spectral magnitude at the peak, relative to the series scale. */
  magnitude: number;
}

/**
 * Dominant frequency of an irregularly sampled series: resample by
 * linear interpolation at the median step, remove the mean, apply a
 * Hann window and scan DFT bins between minHz and maxHz. Returns
 * null when the series is too short or flat.
 */
export function dominantFrequency(
  times: readonly number[],
  values: readonly number[],
  options: { minHz?: number; maxHz?: number } = {},
): DominantFrequency | null {
  const minHz = options.minHz ?? 0.1;
  const maxHz = options.maxHz ?? 10;
  const n = Math.min(times.length, values.length);
  if (n < 16) return null;
  const t0 = times[0] as number;
  const t1 = times[n - 1] as number;
  const duration = t1 - t0;
  if (!(duration > 0)) return null;
  // Resample at ~4x the highest frequency of interest, bounded.
  const sampleRate = Math.min(200, Math.max(20, maxHz * 4));
  const count = Math.min(4096, Math.floor(duration * sampleRate));
  if (count < 16) return null;
  const series = new Float64Array(count);
  let cursor = 0;
  let mean = 0;
  for (let i = 0; i < count; i += 1) {
    const t = t0 + (i / sampleRate);
    while (cursor < n - 2 && (times[cursor + 1] as number) < t) cursor += 1;
    const ta = times[cursor] as number;
    const tb = times[cursor + 1] as number;
    const va = values[cursor] as number;
    const vb = values[cursor + 1] as number;
    const ratio = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 0;
    series[i] = va + (vb - va) * ratio;
    mean += series[i] as number;
  }
  mean /= count;
  let energy = 0;
  for (let i = 0; i < count; i += 1) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (count - 1));
    series[i] = ((series[i] as number) - mean) * window;
    energy += (series[i] as number) ** 2;
  }
  if (energy <= 1e-12) return null;
  const binHz = sampleRate / count;
  const firstBin = Math.max(1, Math.ceil(minHz / binHz));
  const lastBin = Math.min(Math.floor(count / 2), Math.floor(maxHz / binHz));
  let bestBin = -1;
  let bestMagnitude = 0;
  for (let bin = firstBin; bin <= lastBin; bin += 1) {
    let real = 0;
    let imag = 0;
    const step = (-2 * Math.PI * bin) / count;
    for (let i = 0; i < count; i += 1) {
      const angle = step * i;
      real += (series[i] as number) * Math.cos(angle);
      imag += (series[i] as number) * Math.sin(angle);
    }
    const magnitude = Math.hypot(real, imag);
    if (magnitude > bestMagnitude) {
      bestMagnitude = magnitude;
      bestBin = bin;
    }
  }
  if (bestBin < 0) return null;
  const hz = bestBin * binHz;
  return { hz, periodSec: 1 / hz, magnitude: bestMagnitude };
}
