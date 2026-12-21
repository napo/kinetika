// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Measure-mode workflow sections (UX simplification step).
 *
 * The Measure inspector is organised as four numbered steps —
 * calibrate, track, measure, charts — each collapsible with a
 * plain-language status summary, so a first-time user sees the
 * workflow instead of one long wall of controls. This module is
 * pure: section state, contextual defaults and summary descriptors
 * (i18n keys + params) are decided here and tested without React.
 */

export const MEASURE_SECTIONS = ['calibrate', 'track', 'detect', 'results', 'measure', 'charts'] as const;
export type MeasureSectionId = (typeof MEASURE_SECTIONS)[number];

export type MeasureSectionState = Record<MeasureSectionId, boolean>;

export interface MeasureContext {
  /** A calibration (plane or line) is active and usable. */
  calibrated: boolean;
  trackCount: number;
  angleCount: number;
  segmentCount: number;
  customToolCount: number;
}

/**
 * Contextual defaults: at most two sections open, the ones the user
 * most likely needs next. Without calibration the workflow starts at
 * step 1 (with tracking visible, it works uncalibrated too); with
 * calibration but no tracks, tracking is the next step; once tracks
 * exist, measuring and charts are where the work happens.
 */
export function defaultMeasureSections(context: MeasureContext): MeasureSectionState {
  if (!context.calibrated && context.trackCount === 0) {
    return { calibrate: true, track: true, detect: false, results: false, measure: false, charts: false };
  }
  if (context.trackCount === 0) {
    // Calibrated, no tracks: automatic detection is the fastest
    // way to get tracks, manual tracking stays one tap away.
    return { calibrate: false, track: false, detect: true, results: false, measure: false, charts: false };
  }
  if (context.angleCount === 0 && context.segmentCount === 0) {
    return { calibrate: false, track: true, detect: false, results: false, measure: true, charts: false };
  }
  return { calibrate: false, track: false, detect: false, results: false, measure: true, charts: true };
}

/** Parse persisted section state defensively; null when unusable. */
export function parseMeasureSections(value: unknown): MeasureSectionState | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const state = {} as MeasureSectionState;
  for (const id of MEASURE_SECTIONS) {
    // Legacy persisted state predates the detect/results sections:
    // accept it with those closed instead of discarding the choice.
    if ((id === 'detect' || id === 'results') && record[id] === undefined) {
      state[id] = false;
      continue;
    }
    if (typeof record[id] !== 'boolean') return null;
    state[id] = record[id];
  }
  return state;
}

export function toggleMeasureSection(
  state: MeasureSectionState,
  id: MeasureSectionId,
): MeasureSectionState {
  const next = { ...state, [id]: !state[id] };
  // Accordion discipline (maintainer 2026-12-21: the right panel
  // was an endless scroll): at most two sections open; opening a
  // third closes the earliest other section in workflow order.
  if (next[id]) {
    const openOthers = MEASURE_SECTIONS.filter((other) => other !== id && next[other]);
    for (const other of openOthers.slice(0, openOthers.length - 1)) {
      next[other] = false;
    }
  }
  return next;
}

/**
 * Workflow sequence (maintainer 2026-12-21): tracking controls and
 * results are distinct steps; when a manual or automatic tracking
 * run finishes, Results opens next (accordion discipline kept).
 */
export function revealResultsSection(state: MeasureSectionState): MeasureSectionState {
  if (state.results) return state;
  return toggleMeasureSection(state, 'results');
}

export function detectSummary(detectedTrackCount: number): SectionSummary {
  if (detectedTrackCount === 0) return { key: 'measure.summaryNoDetection' };
  return {
    key: detectedTrackCount === 1
      ? 'measure.summaryOneDetected'
      : 'measure.summaryDetected',
    params: { count: detectedTrackCount },
  };
}

export interface SectionSummary {
  /** i18n key describing the section status. */
  key: string;
  params?: Record<string, string | number>;
}

export interface CalibrationSummaryInput {
  mode: 'none' | 'line' | 'plane';
  /** Localised preset name, e.g. "Volleyball". */
  presetName: string;
  width: number;
  height: number;
  pointCount: number;
  lineMeters: number | null;
}

export function calibrationSummary(input: CalibrationSummaryInput): SectionSummary {
  if (input.mode === 'none') return { key: 'measure.summaryNotCalibrated' };
  if (input.mode === 'line') {
    return input.lineMeters
      ? { key: 'measure.summaryLine', params: { meters: input.lineMeters } }
      : { key: 'measure.summaryLinePending' };
  }
  if (input.pointCount < 4) {
    return {
      key: 'measure.summaryPlanePending',
      params: { preset: input.presetName, count: input.pointCount },
    };
  }
  return {
    key: 'measure.summaryPlane',
    params: {
      preset: input.presetName,
      width: trimNumber(input.width),
      height: trimNumber(input.height),
    },
  };
}

export function trackSummary(trackCount: number, sampleCount: number): SectionSummary {
  if (trackCount === 0) return { key: 'measure.summaryNoTracks' };
  return {
    key: trackCount === 1 ? 'measure.summaryOneTrack' : 'measure.summaryTracks',
    params: { count: trackCount, samples: sampleCount },
  };
}

export function measureSummary(
  angleCount: number,
  segmentCount: number,
  customToolCount: number,
): SectionSummary {
  if (angleCount === 0 && segmentCount === 0 && customToolCount === 0) {
    return { key: 'measure.summaryNothingMeasured' };
  }
  return {
    key: 'measure.summaryMeasured',
    params: { angles: angleCount, segments: segmentCount, tools: customToolCount },
  };
}

export function chartsSummary(seriesCount: number): SectionSummary {
  if (seriesCount === 0) return { key: 'measure.summaryNoCharts' };
  return {
    key: seriesCount === 1 ? 'measure.summaryOneSeries' : 'measure.summarySeries',
    params: { count: seriesCount },
  };
}

function trimNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}
