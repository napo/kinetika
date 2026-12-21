// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Measure-mode workflow sections (UX simplification step).
 *
 * The Measure inspector follows the maintainer pipeline verbatim
 * (2026-12-21): load video -> measure/calibrate -> track (select
 * object OR automatic) -> results. Measure/charts stay after
 * results as advanced, collapsed steps. Each step is collapsible
 * with a plain-language status summary. This module is pure:
 * section state, contextual defaults and summary descriptors
 * (i18n keys + params) are decided here and tested without React.
 */

export const MEASURE_SECTIONS = ['video', 'calibrate', 'track', 'results', 'measure', 'charts'] as const;
export type MeasureSectionId = (typeof MEASURE_SECTIONS)[number];

export type MeasureSectionState = Record<MeasureSectionId, boolean>;

export interface MeasureContext {
  /** A video is loaded in the active pane. */
  hasVideo?: boolean;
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
  const closed: MeasureSectionState = {
    video: false, calibrate: false, track: false, results: false, measure: false, charts: false,
  };
  // Pipeline step 1: no video yet, loading it is the only job.
  if (context.hasVideo === false) return { ...closed, video: true };
  if (!context.calibrated && context.trackCount === 0) {
    // Calibration is optional in the pipeline: land on Track,
    // step 2 stays one tap away above it.
    return { ...closed, track: true };
  }
  if (context.trackCount === 0) {
    // Calibrated, no tracks: go straight to tracking (select
    // object or automatic live in the same step).
    return { ...closed, track: true };
  }
  if (context.angleCount === 0 && context.segmentCount === 0) {
    return { ...closed, results: true, measure: true };
  }
  return { ...closed, measure: true, charts: true };
}

/** Parse persisted section state defensively; null when unusable. */
export function parseMeasureSections(value: unknown): MeasureSectionState | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const state = {} as MeasureSectionState;
  for (const id of MEASURE_SECTIONS) {
    // Legacy persisted state predates the video/results sections,
    // and automatic detection used to be its own 'detect' step:
    // it now lives inside Track, so a legacy open detect migrates
    // to an open track instead of discarding the choice.
    if (id === 'video' && record[id] === undefined) {
      state[id] = false;
      continue;
    }
    if (id === 'results' && record[id] === undefined) {
      state[id] = false;
      continue;
    }
    if (id === 'track' && record.detect === true) {
      state[id] = true;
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
 * run finishes, Results opens next and Track closes.
 */
export function revealResultsSection(state: MeasureSectionState): MeasureSectionState {
  // Sequence is strict (maintainer 2026-12-21): when tracking
  // finishes, Results opens AND Track closes, so results are
  // never read under the tracking controls.
  if (state.results && !state.track) return state;
  return { ...state, track: false, results: true };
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
