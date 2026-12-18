// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { buildChartSeries, chartSeriesToCsv, seriesValueAt } from './charts';
import type { TrackedAngle } from './angles';
import type { Track } from './tracks';

const moving: Track = {
  id: 't1',
  name: 'Ball',
  color: '#40c4ff',
  visible: true,
  samples: [0, 1, 2].map((time) => ({
    time,
    point: { x: 0.1 + 0.1 * time, y: 0.5 },
    source: 'manual' as const,
    confidence: 1,
  })),
};
const vertex: Track = {
  id: 'v',
  name: 'Knee point',
  color: '#fff',
  visible: true,
  samples: [0, 2].map((time) => ({
    time,
    point: { x: 0.5, y: 0.5 },
    source: 'manual' as const,
    confidence: 1,
  })),
};
const armB: Track = {
  id: 'b',
  name: 'Ankle',
  color: '#fff',
  visible: true,
  samples: [0, 2].map((time) => ({
    time,
    point: { x: 0.5, y: 0.9 },
    source: 'manual' as const,
    confidence: 1,
  })),
};
const knee: TrackedAngle = {
  id: 'a1',
  name: 'Knee angle',
  color: '#f5a623',
  visible: true,
  vertexTrackId: 'v',
  armATrackId: 't1',
  armBTrackId: 'b',
  reflex: false,
};

describe('buildChartSeries', () => {
  it('builds track and angle series with units', () => {
    const series = buildChartSeries([moving, vertex, armB], [knee], null, {
      smoothingWindow: 1,
      imageWidth: 1000,
      imageHeight: 1000,
    });
    const keys = series.map((s) => s.key);
    expect(keys).toContain('track:t1:speed');
    expect(keys).toContain('track:t1:positionX');
    expect(keys).toContain('angle:a1:angle');
    expect(keys).toContain('angle:a1:angularVelocity');
    const speed = series.find((s) => s.key === 'track:t1:speed');
    expect(speed?.unit).toBe('img/s');
    expect(speed?.points[1]?.value).toBeCloseTo(0.1, 5);
    const angle = series.find((s) => s.key === 'angle:a1:angle');
    expect(angle?.unit).toBe('deg');
  });

  it('skips tracks with fewer than two samples', () => {
    const single: Track = { ...moving, id: 'solo', samples: moving.samples.slice(0, 1) };
    expect(buildChartSeries([single], [], null)).toEqual([]);
  });
});

describe('seriesValueAt and chartSeriesToCsv', () => {
  it('interpolates and bounds', () => {
    const points = [
      { time: 0, value: 0 },
      { time: 2, value: 10 },
    ];
    expect(seriesValueAt(points, 1)).toBe(5);
    expect(seriesValueAt(points, 3)).toBeNull();
  });

  it('writes wide CSV with union times', () => {
    const series = buildChartSeries([moving], [], null, { smoothingWindow: 1 });
    const selected = series.filter(
      (s) => s.metric === 'speed' || s.metric === 'positionX',
    );
    const csv = chartSeriesToCsv(selected, (s) => `${s.sourceName} ${s.metric} [${s.unit}]`);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('time_s,Ball speed [img/s],Ball positionX [img]');
    expect(lines).toHaveLength(4);
    expect(lines[2]).toContain('1.000');
  });
});
