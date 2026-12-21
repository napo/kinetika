// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  completeReopen,
  parentDirectory,
  planReopen,
  reopenReason,
  startReopen,
  verifyPickedVideo,
} from './reopen';

describe('planReopen', () => {
  it('opens desktop paths directly', () => {
    expect(
      planReopen({
        desktop: true, hasPath: true, hasAnalysis: true,
        fileAccess: false, hasHandle: false,
      }),
    ).toBe('open-path');
  });

  it('opens remembered web handles with permission', () => {
    expect(
      planReopen({
        desktop: false, hasPath: false, hasAnalysis: true,
        fileAccess: true, hasHandle: true,
      }),
    ).toBe('open-handle');
  });

  it('loads the analysis before asking for the video on web without handle', () => {
    expect(
      planReopen({
        desktop: false, hasPath: false, hasAnalysis: true,
        fileAccess: false, hasHandle: false,
      }),
    ).toBe('analysis-then-pick');
    expect(
      planReopen({
        desktop: false, hasPath: false, hasAnalysis: true,
        fileAccess: true, hasHandle: false,
      }),
    ).toBe('analysis-then-pick');
  });

  it('asks for the video only when there is no analysis', () => {
    expect(
      planReopen({
        desktop: false, hasPath: false, hasAnalysis: false,
        fileAccess: false, hasHandle: false,
      }),
    ).toBe('pick-video');
  });
});

describe('remembered locations never ask for a picker', () => {
  const base = {
    desktop: false, hasPath: false, hasAnalysis: true,
    fileAccess: false, hasHandle: false,
  };
  it('opens URL and browser-cached copies directly (Firefox route)', () => {
    expect(planReopen({ ...base, hasUrl: true })).toBe('open-url');
    expect(planReopen({ ...base, hasCache: true })).toBe('open-cache');
    expect(reopenReason({ ...base, hasCache: true })).toBe('cache');
  });
  it('explains the Firefox limitation honestly', () => {
    expect(reopenReason(base)).toBe('browser-no-file-access');
    expect(reopenReason({ ...base, fileAccess: true })).toBe('no-handle');
  });
  it('derives the last known folder from a desktop path', () => {
    expect(parentDirectory('/home/napo/Videos/match.mp4')).toBe('/home/napo/Videos');
    expect(parentDirectory('C:\\Videos\\match.mp4')).toBe('C:\\Videos');
    expect(parentDirectory(null)).toBeNull();
  });
});

describe('reopen session', () => {
  it('analysis loaded first, then matched pick is ready', () => {
    const session = startReopen(
      { name: 'bimon montevarchi.mp4', durationSec: 5251 },
      true,
    );
    expect(session.state).toBe('analysis-loaded-needs-video');
    const done = completeReopen(session, {
      name: 'Bimon Montevarchi.MP4',
      durationSec: 5251.4,
    });
    expect(done.match.matched).toBe(true);
    expect(done.session.state).toBe('ready');
    expect(done.session.analysisLoaded).toBe(true);
  });

  it('mismatch warns but keeps the analysis', () => {
    const session = startReopen({ name: 'match.mp4', durationSec: 5251 }, true);
    const done = completeReopen(session, {
      name: 'other.mp4',
      durationSec: 120,
    });
    expect(done.match).toEqual({
      matched: false,
      nameMismatch: true,
      durationMismatch: true,
    });
    expect(done.session.state).toBe('mismatch');
    expect(done.session.analysisLoaded).toBe(true);
  });

  it('unknown duration does not invent a mismatch', () => {
    expect(
      verifyPickedVideo(
        { name: 'match.mp4', durationSec: null },
        { name: 'match.mp4', durationSec: 10 },
      ).matched,
    ).toBe(true);
  });
});
