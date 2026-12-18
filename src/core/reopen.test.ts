// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  completeReopen,
  planReopen,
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
