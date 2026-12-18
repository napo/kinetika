// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  adjacentKeyframeTime,
  boundKeyframes,
  sortKeyframes,
  thumbnailChars,
  upsertKeyframe,
  type Keyframe,
} from './keyframes';

function key(partial: Partial<Keyframe>): Keyframe {
  return { id: 'k1', time: 1, comment: '', ...partial };
}

describe('keyframe model', () => {
  it('sorts by time', () => {
    const sorted = sortKeyframes([key({ id: 'b', time: 3 }), key({ id: 'a', time: 1 })]);
    expect(sorted.map((k) => k.id)).toEqual(['a', 'b']);
  });

  it('upsert refreshes the thumbnail at the same time, keeping the comment', () => {
    const existing = [key({ id: 'a', time: 2, comment: 'attack', thumbnail: 'data:image/jpeg;base64,old' })];
    const next = upsertKeyframe(existing, key({ id: 'b', time: 2.004, thumbnail: 'data:image/jpeg;base64,new' }));
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: 'a', comment: 'attack', thumbnail: 'data:image/jpeg;base64,new' });
    const added = upsertKeyframe(existing, key({ id: 'c', time: 5 }));
    expect(added.map((k) => k.id)).toEqual(['a', 'c']);
  });

  it('finds adjacent keyframe times', () => {
    const keys = [key({ id: 'a', time: 1 }), key({ id: 'b', time: 3 }), key({ id: 'c', time: 5 })];
    expect(adjacentKeyframeTime(keys, 3, 1)).toBe(5);
    expect(adjacentKeyframeTime(keys, 3, -1)).toBe(1);
    expect(adjacentKeyframeTime(keys, 0, 1)).toBe(1);
    expect(adjacentKeyframeTime(keys, 5, 1)).toBeNull();
    expect(adjacentKeyframeTime(keys, 1, -1)).toBeNull();
    expect(adjacentKeyframeTime([], 2, 1)).toBeNull();
  });

  it('bounds total thumbnail size by dropping oldest thumbnails first', () => {
    const thumb = 'data:image/jpeg;base64,' + 'x'.repeat(100);
    const keys = [
      key({ id: 'a', time: 1, comment: 'first', thumbnail: thumb }),
      key({ id: 'b', time: 2, thumbnail: thumb }),
      key({ id: 'c', time: 3, thumbnail: thumb }),
    ];
    const bounded = boundKeyframes(keys, thumb.length * 2);
    expect(thumbnailChars(bounded)).toBeLessThanOrEqual(thumb.length * 2);
    expect(bounded[0]?.thumbnail).toBeUndefined();
    expect(bounded[0]?.comment).toBe('first');
    expect(bounded[2]?.thumbnail).toBe(thumb);
    expect(boundKeyframes(keys, thumb.length * 3)).toEqual(keys);
  });
});
