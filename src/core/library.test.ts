// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  MAX_LIBRARY_THUMBNAIL_CHARS,
  MAX_RECENTS,
  filterFolderEntries,
  isVideoFileName,
  parseFavoriteFolders,
  parseRecentProjects,
  parseRecentVideos,
  parseWorkspace,
  removeRecent,
  searchRecents,
  serializeWorkspace,
  upsertFavoriteFolder,
  upsertRecentProject,
  upsertRecentVideo,
  workspaceHasSession,
  type FolderVideoEntry,
  type RecentVideo,
  type WorkspaceState,
} from './library';
import { DEFAULT_VIEW } from './viewTransform';

function video(name: string, at: number, extra: Partial<RecentVideo> = {}): RecentVideo {
  return {
    key: `name:${name.toLowerCase()}`,
    name,
    path: null,
    url: null,
    durationSec: 10,
    width: 1280,
    height: 720,
    thumbnail: null,
    lastOpenedAt: at,
    hasProject: false,
    ...extra,
  };
}

describe('recent videos store logic', () => {
  it('URL recents dedupe by URL and survive serialization', () => {
    let list = upsertRecentVideo([], {
      name: 'rallies1.mp4', path: null,
      url: 'https://napo.github.io/volleyreplay3d/rallies1.mp4',
      durationSec: 60, width: 1280, height: 720,
      thumbnail: null, lastOpenedAt: 1, hasProject: false,
    });
    list = upsertRecentVideo(list, {
      name: 'rallies1.mp4', path: null,
      url: 'https://napo.github.io/volleyreplay3d/rallies1.mp4',
      durationSec: null, width: null, height: null,
      thumbnail: null, lastOpenedAt: 2, hasProject: true,
    });
    expect(list).toHaveLength(1);
    expect(list[0]?.key).toBe('url:https://napo.github.io/volleyreplay3d/rallies1.mp4');
    expect(list[0]?.durationSec).toBe(60);
    const parsed = parseRecentVideos(JSON.stringify(list));
    expect(parsed[0]?.url).toBe('https://napo.github.io/volleyreplay3d/rallies1.mp4');
  });

  it('dedupes by path, newest first, keeping thumbnail and project flag', () => {
    const thumb = 'data:image/jpeg;base64,abc';
    let list = upsertRecentVideo([], {
      name: 'match.mp4', path: '/v/match.mp4', durationSec: 60,
      width: 1920, height: 1080, thumbnail: thumb,
      lastOpenedAt: 100, hasProject: true,
    });
    list = upsertRecentVideo(list, {
      name: 'other.mp4', path: '/v/other.mp4', durationSec: null,
      width: null, height: null, thumbnail: null,
      lastOpenedAt: 200, hasProject: false,
    });
    list = upsertRecentVideo(list, {
      name: 'match.mp4', path: '/v/match.mp4', durationSec: null,
      width: null, height: null, thumbnail: null,
      lastOpenedAt: 300, hasProject: false,
    });
    expect(list.map((v) => v.name)).toEqual(['match.mp4', 'other.mp4']);
    expect(list[0]?.thumbnail).toBe(thumb);
    expect(list[0]?.hasProject).toBe(true);
    expect(list[0]?.durationSec).toBe(60);
  });

  it('caps the list and evicts the oldest', () => {
    let list: RecentVideo[] = [];
    for (let i = 0; i < MAX_RECENTS + 5; i += 1) {
      list = upsertRecentVideo(list, video(`v${i}.mp4`, i));
    }
    expect(list).toHaveLength(MAX_RECENTS);
    expect(list[0]?.name).toBe(`v${MAX_RECENTS + 4}.mp4`);
    expect(list.some((v) => v.name === 'v0.mp4')).toBe(false);
  });

  it('rejects oversized or non-image thumbnails', () => {
    const big = `data:image/jpeg;base64,${'a'.repeat(MAX_LIBRARY_THUMBNAIL_CHARS)}`;
    const list = upsertRecentVideo([], {
      ...video('a.mp4', 1), thumbnail: big,
    });
    expect(list[0]?.thumbnail).toBeNull();
    const list2 = upsertRecentVideo([], {
      ...video('b.mp4', 1), thumbnail: 'https://example.com/x.jpg',
    });
    expect(list2[0]?.thumbnail).toBeNull();
  });

  it('removes single entries and searches/sorts', () => {
    const list = [video('Beta.mp4', 10), video('alpha.mp4', 30), video('Alpine.mp4', 20)];
    expect(removeRecent(list, 'name:beta.mp4').map((v) => v.name)).toEqual([
      'alpha.mp4', 'Alpine.mp4',
    ]);
    expect(searchRecents(list, 'alp', 'date').map((v) => v.name)).toEqual([
      'alpha.mp4', 'Alpine.mp4',
    ]);
    expect(searchRecents(list, '', 'name').map((v) => v.name)).toEqual([
      'alpha.mp4', 'Alpine.mp4', 'Beta.mp4',
    ]);
    expect(searchRecents(list, 'zzz', 'date')).toEqual([]);
  });

  it('parses stored lists defensively', () => {
    expect(parseRecentVideos(null)).toEqual([]);
    expect(parseRecentVideos('not json')).toEqual([]);
    expect(parseRecentVideos('{"a":1}')).toEqual([]);
    const parsed = parseRecentVideos(JSON.stringify([
      { name: 'ok.mp4', path: '/v/ok.mp4', lastOpenedAt: 5, hasProject: true },
      { name: 42 },
      null,
    ]));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.key).toBe('path:/v/ok.mp4');
    expect(parseRecentProjects(JSON.stringify([{ name: 'a.kinetika.json' }]))[0]?.name)
      .toBe('a.kinetika.json');
    expect(parseFavoriteFolders(JSON.stringify([{ path: '/home/u/Videos' }]))[0]?.name)
      .toBe('Videos');
  });

  it('upserts projects and favorite folders with caps', () => {
    let projects = upsertRecentProject([], {
      name: 'a.kinetika.json', videoName: 'a.mp4', thumbnail: null, lastOpenedAt: 1,
    });
    projects = upsertRecentProject(projects, {
      name: 'a.kinetika.json', videoName: '', thumbnail: null, lastOpenedAt: 2,
    });
    expect(projects).toHaveLength(1);
    expect(projects[0]?.videoName).toBe('a.mp4');
    const folders = upsertFavoriteFolder(
      [{ path: '/a', name: 'a', addedAt: 1 }],
      { path: '/a', name: 'a', addedAt: 2 },
    );
    expect(folders).toHaveLength(1);
    expect(folders[0]?.addedAt).toBe(2);
  });
});

describe('folder scan filtering (pure part)', () => {
  const entry = (relativePath: string): FolderVideoEntry => ({
    name: relativePath.split('/').pop() as string,
    path: `/fav/${relativePath}`,
    relativePath,
    sizeBytes: 100,
    modifiedAt: 1,
  });

  it('keeps videos only, drops hidden, sorts, bounds', () => {
    const entries = [
      entry('b/clip.MOV'), entry('notes.txt'), entry('.hidden/secret.mp4'),
      entry('a.mp4'), entry('photo.jpg'), entry('.dotfile.mp4'),
    ];
    expect(filterFolderEntries(entries).map((e) => e.relativePath)).toEqual([
      'a.mp4', 'b/clip.MOV',
    ]);
    expect(isVideoFileName('x.m2ts')).toBe(true);
    expect(isVideoFileName('x.json')).toBe(false);
    const many = Array.from({ length: 600 }, (_, i) => entry(`v${i}.mp4`));
    expect(filterFolderEntries(many)).toHaveLength(500);
  });
});

describe('workspace serialize/restore', () => {
  const state: WorkspaceState = {
    version: 1,
    savedAt: 123,
    videoA: { name: 'a.mp4', path: '/v/a.mp4' },
    videoB: { name: 'b.mp4', path: null },
    mode: 'compare',
    layout: 'overlay',
    activePane: 'B',
    timeA: 12.5,
    timeB: 3,
    rate: 0.5,
    loop: { a: 10, b: 20 },
    loopOn: true,
    linked: false,
    sync: { anchorA: 10, anchorB: 2, rateRatio: 8 },
    overlayOpacity: 0.7,
    blend: true,
    viewA: { ...DEFAULT_VIEW, zoom: 2, mirror: true },
    viewB: DEFAULT_VIEW,
  };

  it('round-trips', () => {
    const parsed = parseWorkspace(serializeWorkspace(state));
    expect(parsed).toEqual(state);
    expect(workspaceHasSession(parsed)).toBe(true);
  });

  it('clamps and defaults hostile input', () => {
    const parsed = parseWorkspace(JSON.stringify({
      version: 1, mode: 'bogus', layout: 'bogus', rate: 99,
      timeA: -5, overlayOpacity: 7, viewA: { zoom: 99, rotation: 45 },
      sync: { rateRatio: -1 },
    }));
    expect(parsed?.mode).toBe('observe');
    expect(parsed?.layout).toBe('side');
    expect(parsed?.rate).toBe(4);
    expect(parsed?.timeA).toBe(0);
    expect(parsed?.overlayOpacity).toBe(1);
    expect(parsed?.viewA.zoom).toBe(8);
    expect(parsed?.viewA.rotation).toBe(0);
    expect(parsed?.sync.rateRatio).toBe(1);
    expect(workspaceHasSession(parsed)).toBe(false);
    expect(parseWorkspace('{"version":2}')).toBeNull();
    expect(parseWorkspace(null)).toBeNull();
  });
});
