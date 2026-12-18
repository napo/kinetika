// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  aspectSize,
  audioLevel,
  beatIndex,
  beatPhase,
  bpmFromHz,
  CaptureTrigger,
  compensatePoint,
  compositeSize,
  createTriggerState,
  DEFAULT_LENS_DISTORTION,
  DEFAULT_SHORTCUTS,
  detectCircle,
  distortPoint,
  encodeGif,
  estimateAffine,
  estimateTranslation,
  findOnsets,
  fitLensK1,
  fitLensK1FromLine,
  isBeatOnset,
  MAX_IMAGE_OVERLAYS,
  MAX_OVERLAY_DATA_URL_LENGTH,
  MAX_WORKSPACES,
  motionLevel,
  motionSeries,
  normalizeLensDistortion,
  normalizeShortcutKey,
  OPENPOSE_BODY25_NAMES,
  OPENPOSE_SEGMENTS,
  overlayRect,
  overlayVisibleAt,
  parseImageOverlays,
  parseOpenPose,
  parseShortcuts,
  parseTrc,
  parseWorkspaces,
  remapShortcut,
  removeWorkspace,
  shortcutConflicts,
  triggerDecision,
  undistortPoint,
  upsertWorkspace,
  waveformPeaks,
  type GifFrame,
  type LensDistortion,
  type NamedWorkspace,
} from './parityFeatures';

describe('compositeSize', () => {
  it('places two videos side by side at a common even height', () => {
    const result = compositeSize({ width: 1920, height: 1080 }, { width: 1280, height: 720 }, 720);
    expect(result.height).toBe(720);
    expect(result.left).toEqual({ width: 1280, height: 720 });
    expect(result.right).toEqual({ width: 1280, height: 720 });
    expect(result.width).toBe(2560);
  });

  it('never upscales the smaller video and bounds by maxHeight', () => {
    const result = compositeSize({ width: 640, height: 480 }, { width: 1920, height: 1080 }, 1080);
    expect(result.height).toBe(480);
    expect(result.left.width).toBe(640);
    expect(result.right.width).toBe(852); // 480*16/9 = 853.3, floored to even
  });

  it('always returns even dimensions >= 2, even for degenerate input', () => {
    const result = compositeSize({ width: 333, height: 251 }, { width: 0, height: 0 }, 101);
    for (const value of [result.width, result.height, result.left.width, result.right.width]) {
      expect(value % 2).toBe(0);
      expect(value).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('lens distortion', () => {
  const lens: LensDistortion = { k1: -0.25, k2: 0.05, cx: 0.5, cy: 0.5, enabled: true };

  it('round-trips distort -> undistort', () => {
    for (const point of [
      { x: 0.5, y: 0.5 },
      { x: 0.9, y: 0.1 },
      { x: 0.05, y: 0.95 },
      { x: 0.75, y: 0.75 },
    ]) {
      const roundTripped = undistortPoint(distortPoint(point, lens), lens);
      expect(roundTripped.x).toBeCloseTo(point.x, 9);
      expect(roundTripped.y).toBeCloseTo(point.y, 9);
    }
  });

  it('barrel distortion (k1 < 0) pulls edge points toward the centre', () => {
    const distorted = distortPoint({ x: 1, y: 0.5 }, lens);
    expect(distorted.x).toBeLessThan(1);
    expect(distorted.x).toBeGreaterThan(0.5);
    expect(distorted.y).toBeCloseTo(0.5, 12);
  });

  it('is identity when disabled or zero', () => {
    expect(distortPoint({ x: 0.9, y: 0.2 }, { ...lens, enabled: false })).toEqual({ x: 0.9, y: 0.2 });
    expect(undistortPoint({ x: 0.9, y: 0.2 }, DEFAULT_LENS_DISTORTION)).toEqual({ x: 0.9, y: 0.2 });
  });

  it('clamps insane coefficients', () => {
    const normalized = normalizeLensDistortion({ k1: 99, k2: Number.NaN, cx: 5, cy: -5, enabled: true });
    expect(normalized.k1).toBe(2);
    expect(normalized.k2).toBe(0);
    expect(normalized.cx).toBe(1.5);
    expect(normalized.cy).toBe(-0.5);
  });

  it('fitLensK1 recovers a known k1 from point pairs', () => {
    const truth: LensDistortion = { k1: -0.3, k2: 0, cx: 0.5, cy: 0.5, enabled: true };
    const ideals = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.15 },
      { x: 0.85, y: 0.9 },
      { x: 0.15, y: 0.85 },
      { x: 0.5, y: 0.05 },
      { x: 0.95, y: 0.5 },
    ];
    const samples = ideals.map((ideal) => ({ ideal, distorted: distortPoint(ideal, truth) }));
    expect(fitLensK1(samples)).toBeCloseTo(-0.3, 3);
    expect(fitLensK1([])).toBe(0);
  });

  it('fitLensK1FromLine recovers k1 from a distorted straight line', () => {
    const truth: LensDistortion = { k1: -0.35, k2: 0, cx: 0.5, cy: 0.5, enabled: true };
    // Ideal points along the horizontal line y = 0.12.
    const observed = Array.from({ length: 11 }, (_, i) =>
      distortPoint({ x: 0.05 + i * 0.09, y: 0.12 }, truth),
    );
    expect(fitLensK1FromLine(observed)).toBeCloseTo(-0.35, 2);
    expect(fitLensK1FromLine(observed.slice(0, 2))).toBe(0);
  });
});

describe('camera motion', () => {
  it('estimateTranslation uses the median, ignoring outliers', () => {
    const before = [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
      { x: 30, y: 30 },
    ];
    const after = [
      { x: 5, y: -2 },
      { x: 15, y: 8 },
      { x: 25, y: -2 },
      { x: 500, y: 500 }, // badly tracked reference
    ];
    expect(estimateTranslation(before, after)).toEqual({ x: 5, y: -2 });
    expect(estimateTranslation([], [])).toEqual({ x: 0, y: 0 });
  });

  it('estimateAffine recovers scale + translation', () => {
    const before = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
      { x: 10, y: 10 },
    ];
    const after = before.map((p) => ({ x: p.x * 2 + 3, y: p.y * 2 - 4 }));
    const affine = estimateAffine(before, after);
    expect(affine).not.toBeNull();
    expect(affine?.a).toBeCloseTo(2, 9);
    expect(affine?.e).toBeCloseTo(2, 9);
    expect(affine?.c).toBeCloseTo(3, 9);
    expect(affine?.f).toBeCloseTo(-4, 9);
    expect(affine?.b).toBeCloseTo(0, 9);
    expect(affine?.d).toBeCloseTo(0, 9);
  });

  it('estimateAffine returns null for too few or collinear points', () => {
    expect(estimateAffine([{ x: 0, y: 0 }], [{ x: 1, y: 1 }])).toBeNull();
    const line = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
    ];
    expect(estimateAffine(line, line)).toBeNull();
  });

  it('compensatePoint subtracts the camera offset', () => {
    expect(compensatePoint({ x: 100, y: 50 }, { x: 7, y: -3 })).toEqual({ x: 93, y: 53 });
  });

  it('motionSeries smooths with a centred moving average', () => {
    const offsets = [0, 0, 10, 0, 0].map((x) => ({ x, y: 0 }));
    const smoothed = motionSeries(offsets, 3);
    expect(smoothed.map((p) => p.x)).toEqual([0, 10 / 3, 10 / 3, 10 / 3, 0]);
    expect(motionSeries([], 5)).toEqual([]);
    expect(motionSeries(offsets, 1)).toEqual(offsets);
  });
});

describe('metronome', () => {
  it('computes phase and index at 120 bpm (beat every 0.5 s)', () => {
    expect(beatPhase(0, 120)).toBe(0);
    expect(beatPhase(0.25, 120)).toBeCloseTo(0.5, 12);
    expect(beatPhase(1.1, 120)).toBeCloseTo(0.2, 12);
    expect(beatIndex(1.1, 120)).toBe(2);
    expect(beatIndex(0.49, 120)).toBe(0);
  });

  it('honours the offset and pre-offset times', () => {
    expect(beatPhase(0.5, 60, 0.5)).toBe(0);
    expect(beatIndex(0.25, 60, 0.5)).toBe(-1);
    expect(beatPhase(0.25, 60, 0.5)).toBeCloseTo(0.75, 12);
  });

  it('detects beat onsets only when crossing forward', () => {
    expect(isBeatOnset(0.49, 0.51, 120)).toBe(true);
    expect(isBeatOnset(0.1, 0.4, 120)).toBe(false);
    expect(isBeatOnset(0.6, 0.4, 120)).toBe(false);
    expect(isBeatOnset(0, 10, 0)).toBe(false);
  });

  it('converts Hz to bpm', () => {
    expect(bpmFromHz(2)).toBe(120);
    expect(bpmFromHz(0)).toBe(0);
    expect(bpmFromHz(Number.NaN)).toBe(0);
  });
});

/** Minimal GIF parser + LZW decoder used to verify encoder output. */
function decodeGif(bytes: Uint8Array): {
  width: number;
  height: number;
  delays: number[];
  frames: number[][]; // palette indices per frame
  palette: number[][];
  trailer: number;
} {
  const ascii = (start: number, length: number): string =>
    String.fromCharCode(...bytes.subarray(start, start + length));
  expect(ascii(0, 6)).toBe('GIF89a');
  const width = (bytes[6] as number) | ((bytes[7] as number) << 8);
  const height = (bytes[8] as number) | ((bytes[9] as number) << 8);
  const packed = bytes[10] as number;
  let offset = 13;
  const palette: number[][] = [];
  if (packed & 0x80) {
    const size = 2 ** ((packed & 0x07) + 1);
    for (let i = 0; i < size; i++) {
      palette.push([bytes[offset] as number, bytes[offset + 1] as number, bytes[offset + 2] as number]);
      offset += 3;
    }
  }
  const delays: number[] = [];
  const frames: number[][] = [];
  let trailer = -1;
  while (offset < bytes.length) {
    const marker = bytes[offset] as number;
    if (marker === 0x3b) {
      trailer = marker;
      offset++;
      break;
    }
    if (marker === 0x21) {
      const label = bytes[offset + 1] as number;
      offset += 2;
      if (label === 0xf9) {
        const blockSize = bytes[offset] as number;
        delays.push((bytes[offset + 2] as number) | ((bytes[offset + 3] as number) << 8));
        offset += 1 + blockSize;
        expect(bytes[offset]).toBe(0);
        offset++;
      } else {
        // Skip sub-blocks (application/comment extensions).
        for (;;) {
          const blockSize = bytes[offset] as number;
          offset++;
          if (blockSize === 0) break;
          offset += blockSize;
        }
      }
      continue;
    }
    expect(marker).toBe(0x2c);
    offset += 10; // descriptor: marker + left/top/width/height + packed
    const minCodeSize = bytes[offset] as number;
    offset++;
    const compressed: number[] = [];
    for (;;) {
      const blockSize = bytes[offset] as number;
      offset++;
      if (blockSize === 0) break;
      for (let i = 0; i < blockSize; i++) compressed.push(bytes[offset + i] as number);
      offset += blockSize;
    }
    frames.push(lzwDecode(Uint8Array.from(compressed), minCodeSize));
  }
  expect(offset).toBe(bytes.length);
  return { width, height, delays, frames, palette, trailer };
}

function lzwDecode(data: Uint8Array, minCodeSize: number): number[] {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let dictionary: number[][] = [];
  let nextCode = endCode + 1;
  const reset = (): void => {
    dictionary = Array.from({ length: clearCode }, (_, i) => [i]);
    dictionary[clearCode] = [];
    dictionary[endCode] = [];
    nextCode = endCode + 1;
    codeSize = minCodeSize + 1;
  };
  reset();
  let bitPosition = 0;
  const readCode = (): number | null => {
    const byteIndex = Math.floor(bitPosition / 8);
    if (byteIndex >= data.length) return null;
    let value = 0;
    for (let i = 0; i < codeSize; i++) {
      const bit = bitPosition + i;
      const byte = data[Math.floor(bit / 8)] ?? 0;
      value |= (((byte >> (bit % 8)) & 1) << i);
    }
    bitPosition += codeSize;
    return value;
  };
  const output: number[] = [];
  let previous: number[] | null = null;
  for (;;) {
    const code = readCode();
    if (code === null || code === endCode) break;
    if (code === clearCode) {
      reset();
      previous = null;
      continue;
    }
    let entry: number[];
    if (previous === null) {
      entry = dictionary[code] as number[];
      output.push(...entry);
      previous = entry;
      continue;
    }
    if (dictionary[code] && (dictionary[code] as number[]).length > 0) {
      entry = dictionary[code] as number[];
    } else {
      entry = [...previous, previous[0] as number];
    }
    output.push(...entry);
    dictionary[nextCode] = [...previous, entry[0] as number];
    nextCode++;
    if (nextCode >= (1 << codeSize) && codeSize < 12) codeSize++;
    previous = entry;
  }
  return output;
}

function solidFrame(width: number, height: number, rgba: [number, number, number, number]): GifFrame {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) pixels.set(rgba, i * 4);
  return { width, height, pixels };
}

describe('encodeGif', () => {
  it('produces a valid GIF89a with header, dimensions and trailer', () => {
    const gif = encodeGif([solidFrame(4, 3, [255, 0, 0, 255])], 10);
    const decoded = decodeGif(gif);
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(3);
    expect(decoded.trailer).toBe(0x3b);
    expect(decoded.delays).toEqual([10]);
    expect(decoded.frames).toHaveLength(1);
    expect(decoded.frames[0]).toHaveLength(12);
    // Solid red must survive palette quantization exactly.
    const index = decoded.frames[0]?.[0] as number;
    expect(decoded.palette[index]).toEqual([255, 0, 0]);
    expect(new Set(decoded.frames[0]).size).toBe(1);
  });

  it('encodes multiple frames with a loop extension and per-frame delay', () => {
    const gif = encodeGif(
      [solidFrame(2, 2, [0, 0, 0, 255]), solidFrame(2, 2, [255, 255, 255, 255])],
      25,
    );
    const decoded = decodeGif(gif);
    expect(decoded.frames).toHaveLength(2);
    expect(decoded.delays).toEqual([25, 25]);
    const text = String.fromCharCode(...gif);
    expect(text).toContain('NETSCAPE2.0');
  });

  it('LZW round-trips a noisy frame (code-size growth path)', () => {
    const width = 64;
    const height = 64;
    const pixels = new Uint8ClampedArray(width * height * 4);
    let seed = 42;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    // Few distinct colors so the palette mapping is exact.
    const colors: [number, number, number][] = [
      [10, 20, 30],
      [200, 30, 40],
      [30, 220, 60],
      [40, 50, 230],
      [240, 240, 20],
    ];
    const expected: number[] = [];
    for (let i = 0; i < width * height; i++) {
      const colorIndex = Math.floor(random() * colors.length);
      const [r, g, b] = colors[colorIndex] as [number, number, number];
      pixels.set([r, g, b, 255], i * 4);
      expected.push(colorIndex);
    }
    const decoded = decodeGif(encodeGif([{ width, height, pixels }], 5));
    const indices = decoded.frames[0] as number[];
    expect(indices).toHaveLength(width * height);
    // Map decoded palette indices back to colors and compare.
    for (let i = 0; i < indices.length; i++) {
      expect(decoded.palette[indices[i] as number]).toEqual(colors[expected[i] as number]);
    }
  });

  it('respects maxColors', () => {
    const width = 32;
    const height = 32;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      pixels.set([i % 256, (i * 3) % 256, (i * 7) % 256, 255], i * 4);
    }
    const decoded = decodeGif(encodeGif([{ width, height, pixels }], 5, 16));
    expect(decoded.palette.length).toBeLessThanOrEqual(16);
    expect(decoded.frames[0]).toHaveLength(width * height);
  });

  it('validates input bounds', () => {
    expect(() => encodeGif([])).toThrow(RangeError);
    expect(() =>
      encodeGif([solidFrame(2, 2, [0, 0, 0, 255]), solidFrame(3, 2, [0, 0, 0, 255])]),
    ).toThrow(RangeError);
    expect(() =>
      encodeGif([{ width: 4, height: 4, pixels: new Uint8ClampedArray(10) }]),
    ).toThrow(RangeError);
    expect(() => encodeGif([solidFrame(0, 4, [0, 0, 0, 255])])).toThrow(RangeError);
  });
});

describe('named workspaces', () => {
  const workspace = (id: string, createdAt = 0): NamedWorkspace => ({
    id,
    name: `WS ${id}`,
    mode: 'observe',
    layout: 'side',
    focusMode: false,
    createdAt,
  });

  it('upserts, replaces by id and removes', () => {
    let list = upsertWorkspace([], workspace('a', 1));
    list = upsertWorkspace(list, workspace('b', 2));
    expect(list.map((w) => w.id)).toEqual(['a', 'b']);
    list = upsertWorkspace(list, { ...workspace('a', 1), name: 'Renamed' });
    expect(list).toHaveLength(2);
    expect(list[0]?.name).toBe('Renamed');
    list = removeWorkspace(list, 'a');
    expect(list.map((w) => w.id)).toEqual(['b']);
  });

  it('caps the count, dropping the oldest', () => {
    let list: NamedWorkspace[] = [];
    for (let i = 0; i < MAX_WORKSPACES + 5; i++) {
      list = upsertWorkspace(list, workspace(`w${i}`, i));
    }
    expect(list).toHaveLength(MAX_WORKSPACES);
    expect(list[0]?.id).toBe('w5');
  });

  it('parseWorkspaces is defensive', () => {
    const parsed = parseWorkspaces([
      workspace('ok', 3),
      { id: '', name: 'no id' },
      { id: 'x' },
      'garbage',
      null,
      { ...workspace('ok', 4), name: 'duplicate id' },
      { id: 'long', name: 'n'.repeat(200), mode: 42, focusMode: 'yes', createdAt: -5 },
    ]);
    expect(parsed.map((w) => w.id)).toEqual(['ok', 'long']);
    expect(parsed[1]?.name).toHaveLength(64);
    expect(parsed[1]?.mode).toBe('observe');
    expect(parsed[1]?.focusMode).toBe(false);
    expect(parsed[1]?.createdAt).toBe(0);
    expect(parseWorkspaces('not json')).toEqual([]);
    expect(parseWorkspaces({ workspaces: [workspace('wrapped')] })).toHaveLength(1);
    expect(parseWorkspaces(JSON.stringify([workspace('from-string')]))).toHaveLength(1);
  });

  it('keeps measureSections, sanitized', () => {
    const parsed = parseWorkspaces([
      { ...workspace('a'), measureSections: ['angles', 7, ' speeds ', ''] },
    ]);
    expect(parsed[0]?.measureSections).toEqual(['angles', 'speeds']);
  });
});

describe('shortcuts', () => {
  it('defaults have no conflicts and cover the required actions', () => {
    expect(shortcutConflicts(DEFAULT_SHORTCUTS)).toEqual([]);
    for (const action of ['play', 'stepForward', 'stepBack', 'loopIn', 'loopOut', 'keyframe', 'focus', 'palette'] as const) {
      expect(DEFAULT_SHORTCUTS[action]).toBeTruthy();
    }
  });

  it('normalizes keys', () => {
    expect(normalizeShortcutKey('Shift+Ctrl+K')).toBe('ctrl+shift+k');
    expect(normalizeShortcutKey(' ')).toBe('Space');
    expect(normalizeShortcutKey('arrowright')).toBe('ArrowRight');
    expect(normalizeShortcutKey('F')).toBe('f');
    expect(normalizeShortcutKey('')).toBe('');
    expect(normalizeShortcutKey('ctrl')).toBe('');
  });

  it('remapShortcut applies, unbinds and refuses conflicts', () => {
    const remapped = remapShortcut(DEFAULT_SHORTCUTS, 'play', 'Enter');
    expect(remapped.conflict).toBeUndefined();
    expect(remapped.map.play).toBe('Enter');
    expect(DEFAULT_SHORTCUTS.play).toBe('Space'); // original untouched

    const conflict = remapShortcut(DEFAULT_SHORTCUTS, 'play', 'K'); // keyframe's key
    expect(conflict.conflict).toBe('keyframe');
    expect(conflict.map.play).toBe('Space');

    const unbound = remapShortcut(DEFAULT_SHORTCUTS, 'play', '');
    expect(unbound.map.play).toBe('');
  });

  it('parseShortcuts merges defaults and resolves conflicts defensively', () => {
    const parsed = parseShortcuts({ play: 'Enter', bogus: 'x', focus: 42, loopIn: 'Enter' });
    expect(parsed.play).toBe('Enter');
    expect(parsed.focus).toBe(DEFAULT_SHORTCUTS.focus);
    // loopIn asked for Enter too: skipped, keeps a non-conflicting binding.
    expect(shortcutConflicts(parsed)).toEqual([]);
    expect(parseShortcuts('garbage')).toEqual(DEFAULT_SHORTCUTS);
    expect(parseShortcuts(null)).toEqual(DEFAULT_SHORTCUTS);
  });

  it('shortcutConflicts reports double bindings', () => {
    const conflicts = shortcutConflicts({ play: 'k', keyframe: 'K' });
    expect(conflicts).toEqual([{ key: 'k', actions: ['play', 'keyframe'] }]);
  });
});

const TRC_FIXTURE = [
  'PathFileType\t4\t(X/Y/Z)\ttrial.trc',
  'DataRate\tCameraRate\tNumFrames\tNumMarkers\tUnits\tOrigDataRate\tOrigDataStartFrame\tOrigNumFrames',
  '100.00\t100.00\t3\t2\tmm\t100.00\t1\t3',
  'Frame#\tTime\tHip\t\t\tKnee',
  '\t\tX1\tY1\tZ1\tX2\tY2\tZ2',
  '1\t0.000\t100.0\t200.0\t300.0\t110.0\t190.0\t290.0',
  '2\t0.010\t101.0\t201.0\t301.0\t\t\t',
  '3\t0.020\t102.5\t202.5\t302.5\t112.0\t192.0\t292.0',
  '',
].join('\n');

describe('parseTrc', () => {
  it('parses header metadata, markers and X/Y samples (Z skipped)', () => {
    const data = parseTrc(TRC_FIXTURE);
    expect(data.rate).toBe(100);
    expect(data.cameraRate).toBe(100);
    expect(data.numFrames).toBe(3);
    expect(data.units).toBe('mm');
    expect(data.origDataStartFrame).toBe(1);
    expect(data.markers).toEqual(['Hip', 'Knee']);
    expect(data.tracks[0]?.samples).toEqual([
      { time: 0, x: 100, y: 200 },
      { time: 0.01, x: 101, y: 201 },
      { time: 0.02, x: 102.5, y: 202.5 },
    ]);
  });

  it('skips samples with missing values', () => {
    const data = parseTrc(TRC_FIXTURE);
    // Knee is missing in frame 2.
    expect(data.tracks[1]?.samples.map((s) => s.time)).toEqual([0, 0.02]);
  });

  it('handles space-separated 2D files without a label line', () => {
    const text = [
      'DataRate CameraRate NumFrames NumMarkers Units',
      '50 50 2 1 m',
      'Frame# Time Ankle',
      '1 0.00 1.5 2.5',
      '2 0.02 1.6 2.6',
    ].join('\n');
    const data = parseTrc(text);
    expect(data.rate).toBe(50);
    expect(data.units).toBe('m');
    expect(data.tracks[0]?.samples).toEqual([
      { time: 0, x: 1.5, y: 2.5 },
      { time: 0.02, x: 1.6, y: 2.6 },
    ]);
  });

  it('never throws on garbage', () => {
    expect(parseTrc('').tracks).toEqual([]);
    expect(parseTrc('hello\nworld').markers).toEqual([]);
  });
});

function openPoseFrame(points: Record<number, [number, number, number]>): unknown {
  const keypoints = new Array<number>(75).fill(0);
  for (const [index, [x, y, confidence]] of Object.entries(points)) {
    const i = Number(index) * 3;
    keypoints[i] = x;
    keypoints[i + 1] = y;
    keypoints[i + 2] = confidence;
  }
  return { people: [{ pose_keypoints_2d: keypoints }] };
}

describe('parseOpenPose', () => {
  it('builds BODY_25 tracks, filtering zero-confidence keypoints', () => {
    const frames = [
      openPoseFrame({ 0: [100, 50, 0.9], 1: [100, 80, 0.95], 4: [0, 0, 0] }),
      openPoseFrame({ 0: [102, 51, 0.88], 1: [101, 80, 0.9], 4: [150, 120, 0.7] }),
    ];
    const data = parseOpenPose(frames, 50);
    expect(data.fps).toBe(50);
    expect(data.width).toBe(0);
    expect(data.height).toBe(0);
    const nose = data.tracks.find((t) => t.name === 'Nose');
    expect(nose?.samples).toEqual([
      { time: 0, x: 100, y: 50, confidence: 0.9 },
      { time: 0.02, x: 102, y: 51, confidence: 0.88 },
    ]);
    const wrist = data.tracks.find((t) => t.name === 'RWrist');
    expect(wrist?.samples).toHaveLength(1);
    expect(wrist?.samples[0]?.time).toBeCloseTo(0.02, 12);
    // Undetected keypoints produce no track at all.
    expect(data.tracks.find((t) => t.name === 'LEar')).toBeUndefined();
  });

  it('accepts a JSON string, single frame and canvas size fields', () => {
    const frame = {
      canvas_width: 1280,
      canvas_height: 720,
      ...(openPoseFrame({ 8: [640, 400, 0.99] }) as Record<string, unknown>),
    };
    const data = parseOpenPose(JSON.stringify(frame), 30);
    expect(data.width).toBe(1280);
    expect(data.height).toBe(720);
    expect(data.tracks[0]?.name).toBe('MidHip');
  });

  it('suffixes extra people and tolerates garbage', () => {
    const twoPeople = {
      people: [
        (openPoseFrame({ 0: [1, 2, 0.5] }) as { people: unknown[] }).people[0],
        (openPoseFrame({ 0: [3, 4, 0.6] }) as { people: unknown[] }).people[0],
      ],
    };
    const data = parseOpenPose(twoPeople, 30);
    expect(data.tracks.map((t) => t.name)).toEqual(['Nose', 'Nose #2']);
    expect(parseOpenPose('{not json', 30).tracks).toEqual([]);
    expect(parseOpenPose(null, 30).tracks).toEqual([]);
    expect(parseOpenPose([], 0).fps).toBe(30);
  });

  it('exposes BODY_25 names and valid segment pairs', () => {
    expect(OPENPOSE_BODY25_NAMES).toHaveLength(25);
    expect(OPENPOSE_BODY25_NAMES[0]).toBe('Nose');
    for (const [a, b] of OPENPOSE_SEGMENTS) {
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThan(25);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(25);
      expect(a).not.toBe(b);
    }
  });
});

describe('waveform peaks and onsets', () => {
  it('reduces samples to bucket min/max/peak', () => {
    const peaks = waveformPeaks([0, 0.5, -1, 0.25, 0.1, -0.2], 3);
    expect(peaks).toEqual([
      { min: 0, max: 0.5, peak: 0.5 },
      { min: -1, max: 0.25, peak: 1 },
      { min: -0.2, max: 0.1, peak: 0.2 },
    ]);
    expect(waveformPeaks([], 4)).toEqual([
      { min: 0, max: 0, peak: 0 },
      { min: 0, max: 0, peak: 0 },
      { min: 0, max: 0, peak: 0 },
      { min: 0, max: 0, peak: 0 },
    ]);
    expect(waveformPeaks([1, 2], 0)).toEqual([]);
  });

  it('finds upward threshold crossings as onsets', () => {
    const peaks = waveformPeaks([0, 0.1, 0.9, 0.8, 0.2, 0.95, 0.1], 7);
    expect(findOnsets(peaks, 0.5)).toEqual([2, 5]);
    expect(findOnsets([0.9, 0.1, 0.9], 0.5)).toEqual([0, 2]);
    expect(findOnsets([0.1, 0.2], 0.5)).toEqual([]);
  });

  it('enforces a minimum distance between onsets', () => {
    const levels = [0, 1, 0, 1, 0, 1];
    expect(findOnsets(levels, 0.5, { minDistanceBuckets: 3 })).toEqual([1, 5]);
  });
});

describe('capture triggers', () => {
  it('motionLevel is normalized mean absolute difference', () => {
    const a = new Uint8Array([0, 100, 255]);
    const b = new Uint8Array([0, 150, 205]);
    expect(motionLevel(a, b)).toBeCloseTo(100 / 3 / 255, 12);
    expect(motionLevel(a, a)).toBe(0);
    expect(motionLevel(new Uint8Array(0), b)).toBe(0);
  });

  it('audioLevel is RMS', () => {
    expect(audioLevel(new Float32Array([0, 0, 0]))).toBe(0);
    expect(audioLevel([1, -1, 1, -1])).toBe(1);
    expect(audioLevel([0.5, -0.5])).toBeCloseTo(0.5, 12);
    expect(audioLevel([])).toBe(0);
  });

  it('starts immediately above threshold and stops below hysteresis band', () => {
    let state = createTriggerState();
    let decision = triggerDecision(state, 0.1, 0.5, 0);
    expect(decision.action).toBe('none');
    state = decision.state;
    decision = triggerDecision(state, 0.9, 0.5, 1);
    expect(decision.action).toBe('start');
    expect(decision.startTime).toBe(1);
    state = decision.state;
    // 0.45 is below threshold but inside the hysteresis band (stop < 0.4).
    decision = triggerDecision(state, 0.45, 0.5, 2);
    expect(decision.action).toBe('none');
    expect(decision.state.active).toBe(true);
    state = decision.state;
    decision = triggerDecision(state, 0.39, 0.5, 3);
    expect(decision.action).toBe('stop');
    expect(decision.stopTime).toBe(3);
    expect(decision.state.active).toBe(false);
  });

  it('requires sustained level (minDurationSec) and applies pre-roll', () => {
    let state = createTriggerState();
    const options = { minDurationSec: 0.5, preRollSec: 2 };
    let decision = triggerDecision(state, 0.9, 0.5, 10, options);
    expect(decision.action).toBe('none');
    state = decision.state;
    // Brief dip resets the candidate.
    decision = triggerDecision(state, 0.1, 0.5, 10.3, options);
    state = decision.state;
    decision = triggerDecision(state, 0.9, 0.5, 11, options);
    expect(decision.action).toBe('none');
    state = decision.state;
    decision = triggerDecision(state, 0.9, 0.5, 11.5, options);
    expect(decision.action).toBe('start');
    expect(decision.startTime).toBe(9); // candidate start 11 minus 2 s pre-roll
  });

  it('honours minActiveSec and holdSec before stopping', () => {
    let state = createTriggerState();
    const options = { minActiveSec: 5, holdSec: 1 };
    let decision = triggerDecision(state, 1, 0.5, 0, options);
    expect(decision.action).toBe('start');
    state = decision.state;
    decision = triggerDecision(state, 0, 0.5, 2, options);
    expect(decision.action).toBe('none'); // too soon to stop
    state = decision.state;
    decision = triggerDecision(state, 0, 0.5, 5.5, options);
    expect(decision.action).toBe('stop'); // quiet since 2, active 5.5 s
  });

  it('CaptureTrigger wrapper tracks state', () => {
    const trigger = new CaptureTrigger(0.5);
    expect(trigger.active).toBe(false);
    expect(trigger.update(0.9, 0).action).toBe('start');
    expect(trigger.active).toBe(true);
    expect(trigger.update(0, 1).action).toBe('stop');
    expect(trigger.active).toBe(false);
    trigger.reset();
    expect(trigger.active).toBe(false);
  });
});

describe('detectCircle', () => {
  function syntheticCircle(
    width: number,
    height: number,
    cx: number,
    cy: number,
    radius: number,
    foreground = 255,
    background = 0,
  ): Uint8Array {
    const gray = new Uint8Array(width * height).fill(background);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (Math.hypot(x - cx, y - cy) <= radius) gray[y * width + x] = foreground;
      }
    }
    return gray;
  }

  it('finds a filled circle near the seed', () => {
    const gray = syntheticCircle(160, 120, 83, 57, 22);
    const found = detectCircle(gray, 160, 120, { x: 78, y: 62 }, { min: 10, max: 35 });
    expect(found).not.toBeNull();
    expect(Math.abs((found?.x ?? 0) - 83)).toBeLessThanOrEqual(2);
    expect(Math.abs((found?.y ?? 0) - 57)).toBeLessThanOrEqual(2);
    expect(Math.abs((found?.radius ?? 0) - 22)).toBeLessThanOrEqual(2);
    expect(found?.confidence).toBeGreaterThan(0.5);
  });

  it('finds a dark circle on a bright background', () => {
    const gray = syntheticCircle(120, 120, 60, 60, 18, 20, 230);
    const found = detectCircle(gray, 120, 120, { x: 60, y: 60 }, [8, 30]);
    expect(found).not.toBeNull();
    expect(Math.abs((found?.radius ?? 0) - 18)).toBeLessThanOrEqual(2);
  });

  it('returns null on a uniform frame', () => {
    const gray = new Uint8Array(100 * 100).fill(128);
    expect(detectCircle(gray, 100, 100, { x: 50, y: 50 }, { min: 5, max: 30 })).toBeNull();
  });

  it('validates input', () => {
    expect(detectCircle(new Uint8Array(10), 100, 100, { x: 0, y: 0 }, { min: 5, max: 10 })).toBeNull();
    expect(
      detectCircle(new Uint8Array(100 * 100), 100, 100, { x: Number.NaN, y: 0 }, { min: 5, max: 10 }),
    ).toBeNull();
  });
});

describe('image overlays', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const overlay = {
    id: 'logo',
    name: 'Logo',
    dataUrl: png,
    width: 200,
    height: 100,
    x: 0.25,
    y: 0.5,
    scale: 2,
    opacity: 0.8,
    time: 1,
    endTime: 5,
  };

  it('parses and clamps valid overlays', () => {
    const parsed = parseImageOverlays([
      overlay,
      { ...overlay, id: 'clamped', opacity: 7, scale: 100, x: 9 },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]?.opacity).toBe(1);
    expect(parsed[1]?.scale).toBe(10);
    expect(parsed[1]?.x).toBe(2);
  });

  it('rejects non-image, oversized and duplicate overlays', () => {
    const parsed = parseImageOverlays([
      overlay,
      { ...overlay, id: 'html', dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' },
      { ...overlay, id: 'remote', dataUrl: 'https://example.com/x.png' },
      { ...overlay, id: 'huge', dataUrl: `data:image/png;base64,${'A'.repeat(MAX_OVERLAY_DATA_URL_LENGTH)}` },
      { ...overlay }, // duplicate id
      'garbage',
    ]);
    expect(parsed.map((o) => o.id)).toEqual(['logo']);
    const many = Array.from({ length: MAX_IMAGE_OVERLAYS + 5 }, (_, i) => ({
      ...overlay,
      id: `o${i}`,
    }));
    expect(parseImageOverlays(many)).toHaveLength(MAX_IMAGE_OVERLAYS);
  });

  it('accepts SVG data URLs and defaults endTime to Infinity', () => {
    const parsed = parseImageOverlays([
      { id: 'svg', dataUrl: 'data:image/svg+xml;utf8,<svg/>', time: 2 },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.endTime).toBe(Number.POSITIVE_INFINITY);
    expect(parsed[0]?.name).toBe('overlay');
  });

  it('overlayRect maps normalized position and scaled size to frame pixels', () => {
    const [parsed] = parseImageOverlays([overlay]);
    expect(overlayRect(parsed as never, 1920, 1080)).toEqual({
      x: 480,
      y: 540,
      width: 400,
      height: 200,
      opacity: 0.8,
    });
    expect(overlayVisibleAt(parsed as never, 0.5)).toBe(false);
    expect(overlayVisibleAt(parsed as never, 1)).toBe(true);
    expect(overlayVisibleAt(parsed as never, 5)).toBe(false);
  });
});

describe('aspectSize', () => {
  it('native returns even-floored native size', () => {
    expect(aspectSize(1920, 1080, 'native')).toEqual({ width: 1920, height: 1080 });
    expect(aspectSize(1919, 1079, 'native')).toEqual({ width: 1918, height: 1078 });
  });

  it('fits the requested ratio inside the native frame', () => {
    expect(aspectSize(1920, 1080, '4:3')).toEqual({ width: 1440, height: 1080 });
    expect(aspectSize(1920, 1080, '1:1')).toEqual({ width: 1080, height: 1080 });
    expect(aspectSize(1920, 1080, '9:16')).toEqual({ width: 606, height: 1080 });
    expect(aspectSize(640, 480, '16:9')).toEqual({ width: 640, height: 360 });
    expect(aspectSize(1080, 1920, '16:9')).toEqual({ width: 1080, height: 606 });
  });

  it('never upscales and stays even on degenerate input', () => {
    const size = aspectSize(100, 100, '16:9');
    expect(size.width).toBeLessThanOrEqual(100);
    expect(size.height).toBeLessThanOrEqual(100);
    expect(size.width % 2).toBe(0);
    expect(size.height % 2).toBe(0);
    expect(aspectSize(0, 0, '4:3')).toEqual({ width: 2, height: 2 });
  });
});
