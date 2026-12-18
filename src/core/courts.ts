// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Regulation court/field internal markings for the plane-calibration
 * sport presets, plus named anchor points whose plane coordinates are
 * known a priori (line intersections, spots). The markings are drawn
 * projected through the calibration homography so the user can align
 * the drawn lines with the real lines visible in the video while
 * dragging calibration corners — the strongest visual check that a
 * calibration is right, and the maintainer's request of 2026-12-18
 * (volleyball center/attack lines; basketball circles).
 *
 * Coordinates follow the plane model (see plane.ts): x along the
 * length 0..width, y along the depth 0..height, origin at one corner,
 * metres. Circles and arcs are sampled polylines; projected through a
 * homography they become the correct perspective ellipses.
 *
 * Edited dimensions: markings keep their regulation offsets, anchored
 * to the centre (volleyball attack lines stay 3 m from the centre
 * line, tennis service lines 6.40 m from the net, centre circles keep
 * their radius) or to the nearest end/side line (basketball lane,
 * soccer boxes, penalty spots). Nothing is proportionally scaled: a
 * real court that is shorter than regulation still has its lines at
 * regulation distances from centre/edges. Markings that fall outside
 * an edited-down plane are clipped to the plane rectangle.
 *
 * Dimensions from the federations' official rules: FIVB (volleyball),
 * FIBA (basketball), FIFA Futsal Laws, ITF (tennis), IFAB Laws of the
 * Game (soccer).
 */

import type { Point } from './homography';
import {
  rotatePlanePoint,
  type PlaneOrientation,
  type PlaneSpec,
} from './plane';

export interface CourtMarking {
  id: string;
  /** Polyline in plane metres; a single point with spot=true is a spot. */
  points: Point[];
  closed: boolean;
  spot: boolean;
}

/** Named point with known plane coordinates, usable as calibration point. */
export interface CourtAnchor {
  id: string;
  plane: Point;
  /** i18n key suffix: `court.anchor.<labelKey>`. */
  labelKey: string;
}

const TAU = Math.PI * 2;

/** Sampled arc; angles in radians, x right, y down (plane coords). */
function arc(
  cx: number, cy: number, r: number, from: number, to: number,
): Point[] {
  const sweep = Math.abs(to - from);
  const steps = Math.max(8, Math.min(128, Math.ceil((sweep / TAU) * 96)));
  const points: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    points.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return points;
}

function circle(cx: number, cy: number, r: number): Point[] {
  return arc(cx, cy, r, 0, TAU);
}

function line(id: string, from: Point, to: Point): CourtMarking {
  return { id, points: [from, to], closed: false, spot: false };
}

function poly(id: string, points: Point[], closed = false): CourtMarking {
  return { id, points, closed, spot: false };
}

function spot(id: string, at: Point): CourtMarking {
  return { id, points: [at], closed: false, spot: true };
}

function rect(
  id: string, x0: number, y0: number, x1: number, y1: number,
): CourtMarking {
  return poly(id, [
    { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
  ], true);
}

/** Clip one segment to the plane rectangle; null when fully outside. */
function clipSegment(
  a: Point, b: Point, w: number, h: number,
): [Point, Point] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const edges: [number, number][] = [
    [-dx, a.x], [dx, w - a.x], [-dy, a.y], [dy, h - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [
    { x: a.x + dx * t0, y: a.y + dy * t0 },
    { x: a.x + dx * t1, y: a.y + dy * t1 },
  ];
}

/** Clip a marking to the plane; may split into several runs. */
function clipMarking(marking: CourtMarking, spec: PlaneSpec): CourtMarking[] {
  const { width: w, height: h } = spec;
  if (marking.spot) {
    const p = marking.points[0] as Point;
    return p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h ? [marking] : [];
  }
  const pts = marking.closed
    ? [...marking.points, marking.points[0] as Point]
    : marking.points;
  const runs: Point[][] = [];
  let current: Point[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const clipped = clipSegment(pts[i] as Point, pts[i + 1] as Point, w, h);
    if (!clipped) {
      if (current.length > 1) runs.push(current);
      current = [];
      continue;
    }
    const [a, b] = clipped;
    const last = current[current.length - 1];
    if (!last || Math.hypot(last.x - a.x, last.y - a.y) > 1e-9) {
      if (current.length > 1) runs.push(current);
      current = [a];
    }
    current.push(b);
  }
  if (current.length > 1) runs.push(current);
  return runs.map((points, index) => ({
    id: runs.length > 1 ? `${marking.id}-${index}` : marking.id,
    points,
    closed: false,
    spot: false,
  }));
}

function volleyballMarkings(spec: PlaneSpec): CourtMarking[] {
  const { width: w, height: h } = spec;
  const cx = w / 2;
  // FIVB: center line under the net; attack lines 3 m from it, both
  // sides, running sideline to sideline.
  return [
    line('center-line', { x: cx, y: 0 }, { x: cx, y: h }),
    line('attack-line-left', { x: cx - 3, y: 0 }, { x: cx - 3, y: h }),
    line('attack-line-right', { x: cx + 3, y: 0 }, { x: cx + 3, y: h }),
  ];
}

function basketballMarkings(spec: PlaneSpec): CourtMarking[] {
  const { width: w, height: h } = spec;
  const cx = w / 2;
  const cy = h / 2;
  const markings: CourtMarking[] = [
    line('center-line', { x: cx, y: 0 }, { x: cx, y: h }),
    // FIBA center circle radius 1.80 m.
    poly('center-circle', circle(cx, cy, 1.8), true),
    spot('center-spot', { x: cx, y: cy }),
  ];
  for (const side of [0, 1] as const) {
    const dir = side === 0 ? 1 : -1;
    const xAt = (d: number) => (side === 0 ? d : w - d);
    const tag = side === 0 ? 'left' : 'right';
    // Hoop projection 1.575 m from the endline; board face at 1.20 m.
    const hoop = { x: xAt(1.575), y: cy };
    markings.push(spot(`hoop-${tag}`, hoop));
    markings.push(line(`backboard-${tag}`,
      { x: xAt(1.2), y: cy - 0.9 }, { x: xAt(1.2), y: cy + 0.9 }));
    // Lane (paint) 5.80 m long, 4.90 m wide; free-throw circle r=1.80.
    markings.push(rect(`lane-${tag}`,
      Math.min(xAt(0), xAt(5.8)), cy - 2.45,
      Math.max(xAt(0), xAt(5.8)), cy + 2.45));
    markings.push(poly(`free-throw-circle-${tag}`,
      circle(xAt(5.8), cy, 1.8), true));
    // Restricted-area arc r=1.25 around the hoop projection.
    const base = side === 0 ? 0 : Math.PI;
    markings.push(poly(`restricted-arc-${tag}`,
      arc(hoop.x, hoop.y, 1.25, base - Math.PI / 2, base + Math.PI / 2)));
    // Three-point line: corner lines 0.90 m from the sidelines joined
    // by the 6.75 m arc around the hoop projection.
    const cornerY: [number, number] = [0.9, h - 0.9];
    const dy = Math.abs(cornerY[0] - cy);
    const dx = Math.sqrt(Math.max(0, 6.75 ** 2 - dy ** 2));
    const arcX = hoop.x + dir * dx;
    const a0 = Math.atan2(cornerY[0] - cy, arcX - hoop.x);
    const a1 = Math.atan2(cornerY[1] - cy, arcX - hoop.x);
    // Sample through the direction facing the court centre.
    const mid = side === 0 ? 0 : Math.PI;
    const arcPoints: Point[] = [];
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      // Interpolate angles the short way through `mid`.
      const unwrap = (a: number) => {
        let v = a;
        while (v - mid > Math.PI) v -= TAU;
        while (v - mid < -Math.PI) v += TAU;
        return v;
      };
      const a = unwrap(a0) + ((unwrap(a1) - unwrap(a0)) * i) / steps;
      arcPoints.push({ x: hoop.x + 6.75 * Math.cos(a), y: cy + 6.75 * Math.sin(a) });
    }
    markings.push(poly(`three-point-${tag}`, [
      { x: xAt(0), y: cornerY[0] },
      { x: arcX, y: cornerY[0] },
      ...arcPoints,
      { x: arcX, y: cornerY[1] },
      { x: xAt(0), y: cornerY[1] },
    ]));
  }
  return markings;
}

function futsalMarkings(spec: PlaneSpec): CourtMarking[] {
  const { width: w, height: h } = spec;
  const cx = w / 2;
  const cy = h / 2;
  const markings: CourtMarking[] = [
    line('halfway-line', { x: cx, y: 0 }, { x: cx, y: h }),
    // FIFA futsal center circle radius 3 m.
    poly('center-circle', circle(cx, cy, 3), true),
    spot('center-spot', { x: cx, y: cy }),
  ];
  for (const side of [0, 1] as const) {
    const xAt = (d: number) => (side === 0 ? d : w - d);
    const tag = side === 0 ? 'left' : 'right';
    // Penalty area: quarter circles radius 6 m centred on the goal
    // posts (3 m apart) joined by a line parallel to the goal line.
    const postTop = cy - 1.5;
    const postBottom = cy + 1.5;
    // Build the left outline goal-line-top to goal-line-bottom, then
    // mirror it for the right goal.
    const leftOutline = [
      ...arc(0, postTop, 6, -Math.PI / 2, 0),
      ...arc(0, postBottom, 6, 0, Math.PI / 2),
    ];
    const outline = side === 0
      ? leftOutline
      : leftOutline.map((p) => ({ x: w - p.x, y: p.y }));
    markings.push(poly(`penalty-area-${tag}`, outline));
    markings.push(spot(`penalty-spot-${tag}`, { x: xAt(6), y: cy }));
    markings.push(spot(`second-penalty-spot-${tag}`, { x: xAt(10), y: cy }));
  }
  // Corner arcs radius 0.25 m.
  const corners: [string, number, number, number][] = [
    ['corner-arc-00', 0, 0, 0],
    ['corner-arc-w0', w, 0, Math.PI / 2],
    ['corner-arc-wh', w, h, Math.PI],
    ['corner-arc-0h', 0, h, -Math.PI / 2],
  ];
  for (const [id, x, y, from] of corners) {
    markings.push(poly(id, arc(x, y, 0.25, from, from + Math.PI / 2)));
  }
  return markings;
}

function tennisMarkings(spec: PlaneSpec): CourtMarking[] {
  const { width: w, height: h } = spec;
  const cx = w / 2;
  const cy = h / 2;
  // ITF: doubles width 10.97, singles width 8.23 (sidelines inset
  // 1.37 m), service lines 6.40 m from the net, centre service line,
  // centre marks 0.10 m inside the baselines. The net line itself is
  // drawn to help alignment even though it is not a ground marking.
  const singlesHalf = 8.23 / 2;
  return [
    line('net-line', { x: cx, y: 0 }, { x: cx, y: h }),
    line('singles-sideline-top',
      { x: 0, y: cy - singlesHalf }, { x: w, y: cy - singlesHalf }),
    line('singles-sideline-bottom',
      { x: 0, y: cy + singlesHalf }, { x: w, y: cy + singlesHalf }),
    line('service-line-left',
      { x: cx - 6.4, y: cy - singlesHalf },
      { x: cx - 6.4, y: cy + singlesHalf }),
    line('service-line-right',
      { x: cx + 6.4, y: cy - singlesHalf },
      { x: cx + 6.4, y: cy + singlesHalf }),
    line('center-service-line',
      { x: cx - 6.4, y: cy }, { x: cx + 6.4, y: cy }),
    line('center-mark-left', { x: 0, y: cy }, { x: 0.1, y: cy }),
    line('center-mark-right', { x: w - 0.1, y: cy }, { x: w, y: cy }),
  ];
}

function soccerMarkings(spec: PlaneSpec): CourtMarking[] {
  const { width: w, height: h } = spec;
  const cx = w / 2;
  const cy = h / 2;
  const markings: CourtMarking[] = [
    line('halfway-line', { x: cx, y: 0 }, { x: cx, y: h }),
    // IFAB centre circle radius 9.15 m.
    poly('center-circle', circle(cx, cy, 9.15), true),
    spot('center-spot', { x: cx, y: cy }),
  ];
  for (const side of [0, 1] as const) {
    const xAt = (d: number) => (side === 0 ? d : w - d);
    const tag = side === 0 ? 'left' : 'right';
    // Penalty box 40.32 x 16.50, goal box 18.32 x 5.50.
    markings.push(rect(`penalty-box-${tag}`,
      Math.min(xAt(0), xAt(16.5)), cy - 20.16,
      Math.max(xAt(0), xAt(16.5)), cy + 20.16));
    markings.push(rect(`goal-box-${tag}`,
      Math.min(xAt(0), xAt(5.5)), cy - 9.16,
      Math.max(xAt(0), xAt(5.5)), cy + 9.16));
    markings.push(spot(`penalty-spot-${tag}`, { x: xAt(11), y: cy }));
    // Penalty arc r=9.15 around the spot, outside the box.
    const half = Math.acos((16.5 - 11) / 9.15);
    const base = side === 0 ? 0 : Math.PI;
    markings.push(poly(`penalty-arc-${tag}`,
      arc(xAt(11), cy, 9.15, base - half, base + half)));
  }
  const corners: [string, number, number, number][] = [
    ['corner-arc-00', 0, 0, 0],
    ['corner-arc-w0', w, 0, Math.PI / 2],
    ['corner-arc-wh', w, h, Math.PI],
    ['corner-arc-0h', 0, h, -Math.PI / 2],
  ];
  for (const [id, x, y, from] of corners) {
    markings.push(poly(id, arc(x, y, 1, from, from + Math.PI / 2)));
  }
  return markings;
}

const MARKING_BUILDERS: Record<string, (spec: PlaneSpec) => CourtMarking[]> = {
  volleyball: volleyballMarkings,
  basketball: basketballMarkings,
  futsal: futsalMarkings,
  'tennis-doubles': tennisMarkings,
  soccer: soccerMarkings,
};

/**
 * Internal markings for a preset at the given (canonical) plane
 * size, clipped, then rotated into the oriented frame so a court
 * running vertically in the image (camera behind the baseline)
 * draws its lines across the frame.
 */
export function courtMarkings(
  presetId: string,
  spec: PlaneSpec,
  orientation: PlaneOrientation = 0,
): CourtMarking[] {
  const builder = MARKING_BUILDERS[presetId];
  if (!builder || !(spec.width > 0) || !(spec.height > 0)) return [];
  const markings = builder(spec).flatMap((marking) => clipMarking(marking, spec));
  if (orientation === 0) return markings;
  return markings.map((marking) => ({
    ...marking,
    points: marking.points.map((point) =>
      rotatePlanePoint(point, spec, orientation),
    ),
  }));
}

export function hasCourtMarkings(presetId: string): boolean {
  return presetId in MARKING_BUILDERS;
}

/**
 * Named anchor points with known plane coordinates for a preset.
 * Coordinates follow the same anchoring rules as the markings, so an
 * edited plane size keeps anchors on their lines.
 */
export function courtAnchors(
  presetId: string,
  spec: PlaneSpec,
  orientation: PlaneOrientation = 0,
): CourtAnchor[] {
  const { width: w, height: h } = spec;
  const cx = w / 2;
  const cy = h / 2;
  const anchor = (id: string, x: number, y: number): CourtAnchor => ({
    id: `anchor-${id}`,
    plane: { x, y },
    labelKey: id,
  });
  let anchors: CourtAnchor[] = [];
  switch (presetId) {
    case 'volleyball':
      anchors = [
        anchor('volleyball-center-top', cx, 0),
        anchor('volleyball-center-bottom', cx, h),
        anchor('volleyball-attack-left-top', cx - 3, 0),
        anchor('volleyball-attack-left-bottom', cx - 3, h),
        anchor('volleyball-attack-right-top', cx + 3, 0),
        anchor('volleyball-attack-right-bottom', cx + 3, h),
      ];
      break;
    case 'basketball':
      anchors = [
        anchor('basketball-center', cx, cy),
        anchor('basketball-center-line-top', cx, 0),
        anchor('basketball-center-line-bottom', cx, h),
        anchor('basketball-hoop-left', 1.575, cy),
        anchor('basketball-hoop-right', w - 1.575, cy),
        anchor('basketball-free-throw-left-top', 5.8, cy - 2.45),
        anchor('basketball-free-throw-left-bottom', 5.8, cy + 2.45),
        anchor('basketball-free-throw-right-top', w - 5.8, cy - 2.45),
        anchor('basketball-free-throw-right-bottom', w - 5.8, cy + 2.45),
        anchor('basketball-lane-left-top', 0, cy - 2.45),
        anchor('basketball-lane-right-bottom', w, cy + 2.45),
      ];
      break;
    case 'futsal':
      anchors = [
        anchor('futsal-center', cx, cy),
        anchor('futsal-halfway-top', cx, 0),
        anchor('futsal-halfway-bottom', cx, h),
        anchor('futsal-penalty-spot-left', 6, cy),
        anchor('futsal-penalty-spot-right', w - 6, cy),
        anchor('futsal-second-spot-left', 10, cy),
        anchor('futsal-second-spot-right', w - 10, cy),
        anchor('futsal-penalty-area-left-top', 6, cy - 1.5),
        anchor('futsal-penalty-area-right-bottom', w - 6, cy + 1.5),
      ];
      break;
    case 'tennis-doubles': {
      const s = 8.23 / 2;
      anchors = [
        anchor('tennis-center-service-left', cx - 6.4, cy),
        anchor('tennis-center-service-right', cx + 6.4, cy),
        anchor('tennis-service-left-top', cx - 6.4, cy - s),
        anchor('tennis-service-left-bottom', cx - 6.4, cy + s),
        anchor('tennis-service-right-top', cx + 6.4, cy - s),
        anchor('tennis-service-right-bottom', cx + 6.4, cy + s),
        anchor('tennis-net-top', cx, 0),
        anchor('tennis-net-bottom', cx, h),
        anchor('tennis-singles-left-top', 0, cy - s),
        anchor('tennis-singles-right-bottom', w, cy + s),
      ];
      break;
    }
    case 'soccer':
      anchors = [
        anchor('soccer-center', cx, cy),
        anchor('soccer-halfway-top', cx, 0),
        anchor('soccer-halfway-bottom', cx, h),
        anchor('soccer-penalty-spot-left', 11, cy),
        anchor('soccer-penalty-spot-right', w - 11, cy),
        anchor('soccer-penalty-box-left-top', 16.5, cy - 20.16),
        anchor('soccer-penalty-box-left-bottom', 16.5, cy + 20.16),
        anchor('soccer-penalty-box-right-top', w - 16.5, cy - 20.16),
        anchor('soccer-penalty-box-right-bottom', w - 16.5, cy + 20.16),
        anchor('soccer-goal-box-left-top', 5.5, cy - 9.16),
        anchor('soccer-goal-box-right-bottom', w - 5.5, cy + 9.16),
      ];
      break;
    default:
      anchors = [];
  }
  return anchors
    .filter(
      (a) => a.plane.x >= 0 && a.plane.x <= w && a.plane.y >= 0 && a.plane.y <= h,
    )
    .map((a) => ({
      ...a,
      plane: rotatePlanePoint(a.plane, spec, orientation),
    }));
}
