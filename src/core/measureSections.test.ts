// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  calibrationSummary,
  chartsSummary,
  defaultMeasureSections,
  measureSummary,
  parseMeasureSections,
  revealResultsSection,
  toggleMeasureSection,
  trackSummary,
} from './measureSections';

const base = {
  hasVideo: true,
  calibrated: false,
  trackCount: 0,
  angleCount: 0,
  segmentCount: 0,
  customToolCount: 0,
};

describe('defaultMeasureSections', () => {
  it('opens only Load video when no video is loaded (pipeline step 1)', () => {
    expect(defaultMeasureSections({ ...base, hasVideo: false })).toEqual({
      video: true, calibrate: false, track: false, results: false, measure: false, charts: false,
    });
  });

  it('opens only Track for a fresh video (calibration optional)', () => {
    expect(defaultMeasureSections(base)).toEqual({
      video: false, calibrate: false, track: true, results: false, measure: false, charts: false,
    });
  });

  it('opens only Track once calibrated but without tracks', () => {
    const state = defaultMeasureSections({ ...base, calibrated: true });
    expect(state).toEqual({
      video: false, calibrate: false, track: true, results: false, measure: false, charts: false,
    });
  });

  it('opens results and measure when tracks exist but nothing is measured', () => {
    const state = defaultMeasureSections({ ...base, calibrated: true, trackCount: 2 });
    expect(state.results).toBe(true);
    expect(state.measure).toBe(true);
    expect(state.calibrate).toBe(false);
  });

  it('opens measure and charts for a mature analysis', () => {
    const state = defaultMeasureSections({
      ...base, calibrated: true, trackCount: 3, angleCount: 1,
    });
    expect(state).toEqual({
      video: false, calibrate: false, track: false, results: false, measure: true, charts: true,
    });
  });

  it('never opens more than two sections by default', () => {
    for (const context of [
      base,
      { ...base, calibrated: true },
      { ...base, trackCount: 1 },
      { ...base, calibrated: true, trackCount: 5, segmentCount: 2 },
    ]) {
      const open = Object.values(defaultMeasureSections(context)).filter(Boolean);
      expect(open.length).toBeLessThanOrEqual(2);
    }
  });
});

describe('section state persistence', () => {
  it('parses a stored state and toggles one section', () => {
    const parsed = parseMeasureSections({
      video: false, calibrate: false, track: true, results: false, measure: false, charts: true,
    });
    expect(parsed).not.toBeNull();
    expect(toggleMeasureSection(parsed!, 'track').track).toBe(false);
    expect(toggleMeasureSection(parsed!, 'measure').measure).toBe(true);
  });

  it('accepts legacy state without video/results, both closed', () => {
    const parsed = parseMeasureSections({
      calibrate: false, track: true, measure: false, charts: false,
    });
    expect(parsed?.video).toBe(false);
    expect(parsed?.results).toBe(false);
  });

  it('migrates a legacy open detect step into Track', () => {
    const parsed = parseMeasureSections({
      calibrate: false, track: false, detect: true, results: false, measure: false, charts: false,
    });
    expect(parsed?.track).toBe(true);
  });

  it('accordion: opening a third section closes the earliest other', () => {
    const state = {
      video: false, calibrate: true, track: true, results: false, measure: false, charts: false,
    };
    const next = toggleMeasureSection(state, 'results');
    expect(next.results).toBe(true);
    expect(Object.values(next).filter(Boolean)).toHaveLength(2);
    expect(next.calibrate).toBe(false);
    expect(next.track).toBe(true);
  });

  it('reveals Results after a tracking run and closes Track', () => {
    const state = {
      video: false, calibrate: true, track: true, results: false, measure: false, charts: false,
    };
    const next = revealResultsSection(state);
    expect(next.results).toBe(true);
    expect(next.track).toBe(false);
    expect(Object.values(next).filter(Boolean)).toHaveLength(2);
    expect(revealResultsSection(next)).toBe(next);
  });

  it('rejects malformed stored state', () => {
    expect(parseMeasureSections(null)).toBeNull();
    expect(parseMeasureSections('track')).toBeNull();
    expect(parseMeasureSections({ track: true })).toBeNull();
    expect(
      parseMeasureSections({ video: false, calibrate: 'yes', track: true, results: false, measure: false, charts: false }),
    ).toBeNull();
  });
});

describe('section summaries', () => {
  it('summarises plane calibration with preset and size', () => {
    expect(
      calibrationSummary({
        mode: 'plane', presetName: 'Volleyball', width: 18, height: 9,
        pointCount: 6, lineMeters: null,
      }),
    ).toEqual({
      key: 'measure.summaryPlane',
      params: { preset: 'Volleyball', width: '18', height: '9' },
    });
  });

  it('summarises pending and absent calibration honestly', () => {
    expect(
      calibrationSummary({
        mode: 'plane', presetName: 'Tennis', width: 23.77, height: 10.97,
        pointCount: 2, lineMeters: null,
      }).key,
    ).toBe('measure.summaryPlanePending');
    expect(
      calibrationSummary({
        mode: 'none', presetName: '', width: 0, height: 0,
        pointCount: 0, lineMeters: null,
      }).key,
    ).toBe('measure.summaryNotCalibrated');
    expect(
      calibrationSummary({
        mode: 'line', presetName: '', width: 0, height: 0,
        pointCount: 0, lineMeters: 3,
      }),
    ).toEqual({ key: 'measure.summaryLine', params: { meters: 3 } });
  });

  it('summarises tracks, measures and charts with counts', () => {
    expect(trackSummary(0, 0).key).toBe('measure.summaryNoTracks');
    expect(trackSummary(1, 42)).toEqual({
      key: 'measure.summaryOneTrack', params: { count: 1, samples: 42 },
    });
    expect(trackSummary(3, 90).key).toBe('measure.summaryTracks');
    expect(measureSummary(0, 0, 0).key).toBe('measure.summaryNothingMeasured');
    expect(measureSummary(2, 1, 0).params).toEqual({
      angles: 2, segments: 1, tools: 0,
    });
    expect(chartsSummary(0).key).toBe('measure.summaryNoCharts');
    expect(chartsSummary(4)).toEqual({
      key: 'measure.summarySeries', params: { count: 4 },
    });
  });
});
