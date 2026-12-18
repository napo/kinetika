// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pure library model (phase 9a): recent videos/projects, favorite
 * folders, workspace session and folder-scan filtering.
 *
 * Storage is local only and bounded: at most MAX_RECENTS entries per
 * list, thumbnails are small JPEG data URLs capped per entry, and the
 * serialized lists drop the oldest thumbnails first when they grow
 * past a total character budget (localStorage is a few MB at best).
 * Nothing here touches the DOM, React or Tauri.
 */

import type { LoopSegment } from './playback';
import { normalizeSync, type CompareLayout, type SyncModel } from './sync';
import { clampView, DEFAULT_VIEW, type ViewState } from './viewTransform';

export const MAX_RECENTS = 24;
export const MAX_FAVORITE_FOLDERS = 12;
/** Per-thumbnail budget in data-URL characters (~22 KB of JPEG). */
export const MAX_LIBRARY_THUMBNAIL_CHARS = 30_000;
/** Total serialized budget per list before oldest thumbnails drop. */
export const MAX_LIBRARY_LIST_CHARS = 900_000;
/** Folder scan bounds (mirrored by the Rust command). */
export const MAX_FOLDER_SCAN_ENTRIES = 500;
export const MAX_FOLDER_SCAN_DEPTH = 2;

export const LIBRARY_VIDEO_EXTENSIONS = [
  'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', 'wmv',
] as const;

export interface RecentVideo {
  /** Stable identity: absolute path on desktop, `name:` key on web. */
  key: string;
  name: string;
  /** Absolute path (desktop only; null on web, cannot reopen by path). */
  path: string | null;
  /** Original http(s) URL when opened by URL; reopenable anywhere. */
  url: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  thumbnail: string | null;
  lastOpenedAt: number;
  /** True when analysis data exists for this video (autosave/project). */
  hasProject: boolean;
}

export interface RecentProject {
  key: string;
  /** Project file name, e.g. `match.kinetika.json`. */
  name: string;
  videoName: string;
  thumbnail: string | null;
  lastOpenedAt: number;
}

export interface FavoriteFolder {
  path: string;
  name: string;
  addedAt: number;
}

export interface FolderVideoEntry {
  name: string;
  /** Absolute path on desktop; null for web folder picks. */
  path: string | null;
  /** Path relative to the favorite folder, for display. */
  relativePath: string;
  sizeBytes: number | null;
  modifiedAt: number | null;
}

export type LibrarySort = 'date' | 'name';

export function recentVideoKey(
  name: string,
  path: string | null,
  url: string | null = null,
): string {
  if (url) return `url:${url}`;
  return path ? `path:${path}` : `name:${name.toLowerCase()}`;
}

function boundedThumbnail(thumbnail: string | null | undefined): string | null {
  if (!thumbnail || thumbnail.length > MAX_LIBRARY_THUMBNAIL_CHARS) return null;
  return thumbnail.startsWith('data:image/') ? thumbnail : null;
}

/** Drop oldest thumbnails (never entries) until the list fits the budget. */
function boundList<T extends { thumbnail: string | null }>(list: T[]): T[] {
  const result = list.map((entry) => ({ ...entry }));
  let size = JSON.stringify(result).length;
  for (let i = result.length - 1; i >= 0 && size > MAX_LIBRARY_LIST_CHARS; i -= 1) {
    const entry = result[i] as T;
    if (entry.thumbnail) {
      size -= entry.thumbnail.length;
      entry.thumbnail = null;
    }
  }
  return result;
}

/**
 * Insert or refresh a recent video: same key dedupes (newest metadata
 * wins, an existing thumbnail/project flag is kept when the update has
 * none), newest first, capped at MAX_RECENTS with oldest evicted.
 */
export function upsertRecentVideo(
  list: readonly RecentVideo[],
  entry: Omit<RecentVideo, 'key' | 'url'> & { key?: string; url?: string | null },
): RecentVideo[] {
  const key = entry.key ?? recentVideoKey(entry.name, entry.path, entry.url);
  const previous = list.find((item) => item.key === key);
  const merged: RecentVideo = {
    key,
    name: entry.name,
    path: entry.path,
    url: entry.url ?? previous?.url ?? null,
    durationSec: entry.durationSec ?? previous?.durationSec ?? null,
    width: entry.width ?? previous?.width ?? null,
    height: entry.height ?? previous?.height ?? null,
    thumbnail: boundedThumbnail(entry.thumbnail) ?? previous?.thumbnail ?? null,
    lastOpenedAt: entry.lastOpenedAt,
    hasProject: entry.hasProject || (previous?.hasProject ?? false),
  };
  const rest = list.filter((item) => item.key !== key);
  return boundList([merged, ...rest].slice(0, MAX_RECENTS));
}

export function upsertRecentProject(
  list: readonly RecentProject[],
  entry: Omit<RecentProject, 'key'> & { key?: string },
): RecentProject[] {
  const key = entry.key ?? `project:${entry.name.toLowerCase()}`;
  const previous = list.find((item) => item.key === key);
  const merged: RecentProject = {
    key,
    name: entry.name,
    videoName: entry.videoName || previous?.videoName || '',
    thumbnail: boundedThumbnail(entry.thumbnail) ?? previous?.thumbnail ?? null,
    lastOpenedAt: entry.lastOpenedAt,
  };
  const rest = list.filter((item) => item.key !== key);
  return boundList([merged, ...rest].slice(0, MAX_RECENTS));
}

export function removeRecent<T extends { key: string }>(
  list: readonly T[],
  key: string,
): T[] {
  return list.filter((item) => item.key !== key);
}

/** Case-insensitive name search + date/name sort (pure, stable). */
export function searchRecents<T extends { name: string; lastOpenedAt: number }>(
  list: readonly T[],
  query: string,
  sort: LibrarySort,
): T[] {
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? list.filter((item) => item.name.toLowerCase().includes(needle))
    : [...list];
  filtered.sort((a, b) =>
    sort === 'name'
      ? a.name.localeCompare(b.name) || b.lastOpenedAt - a.lastOpenedAt
      : b.lastOpenedAt - a.lastOpenedAt,
  );
  return filtered;
}

export function upsertFavoriteFolder(
  list: readonly FavoriteFolder[],
  folder: FavoriteFolder,
): FavoriteFolder[] {
  const rest = list.filter((item) => item.path !== folder.path);
  return [folder, ...rest].slice(0, MAX_FAVORITE_FOLDERS);
}

export function removeFavoriteFolder(
  list: readonly FavoriteFolder[],
  path: string,
): FavoriteFolder[] {
  return list.filter((item) => item.path !== path);
}

export function isVideoFileName(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return (LIBRARY_VIDEO_EXTENSIONS as readonly string[]).includes(ext);
}

/**
 * Filter/sort/bound a raw folder listing: video extensions only,
 * hidden files dropped, name sort, capped. The Rust scan applies the
 * same rules server-side; this keeps the web folder pick consistent.
 */
export function filterFolderEntries(
  entries: readonly FolderVideoEntry[],
): FolderVideoEntry[] {
  return entries
    .filter(
      (entry) =>
        isVideoFileName(entry.name) &&
        !entry.relativePath.split(/[\\/]/).some((part) => part.startsWith('.')),
    )
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
    .slice(0, MAX_FOLDER_SCAN_ENTRIES);
}

// --- Defensive parsing of stored lists -------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function parseRecentVideos(raw: string | null): RecentVideo[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: RecentVideo[] = [];
    for (const item of parsed) {
      const record = asRecord(item);
      const name = record && asString(record.name);
      if (!record || !name) continue;
      const path = asString(record.path);
      const url = asString(record.url);
      list.push({
        key: asString(record.key) ?? recentVideoKey(name, path, url),
        name,
        path,
        url,
        durationSec: asNumber(record.durationSec),
        width: asNumber(record.width),
        height: asNumber(record.height),
        thumbnail: boundedThumbnail(asString(record.thumbnail)),
        lastOpenedAt: asNumber(record.lastOpenedAt) ?? 0,
        hasProject: record.hasProject === true,
      });
    }
    return boundList(list.slice(0, MAX_RECENTS));
  } catch {
    return [];
  }
}

export function parseRecentProjects(raw: string | null): RecentProject[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: RecentProject[] = [];
    for (const item of parsed) {
      const record = asRecord(item);
      const name = record && asString(record.name);
      if (!record || !name) continue;
      list.push({
        key: asString(record.key) ?? `project:${name.toLowerCase()}`,
        name,
        videoName: asString(record.videoName) ?? '',
        thumbnail: boundedThumbnail(asString(record.thumbnail)),
        lastOpenedAt: asNumber(record.lastOpenedAt) ?? 0,
      });
    }
    return boundList(list.slice(0, MAX_RECENTS));
  } catch {
    return [];
  }
}

export function parseFavoriteFolders(raw: string | null): FavoriteFolder[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: FavoriteFolder[] = [];
    for (const item of parsed) {
      const record = asRecord(item);
      const path = record && asString(record.path);
      if (!record || !path) continue;
      list.push({
        path,
        name: asString(record.name) ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path,
        addedAt: asNumber(record.addedAt) ?? 0,
      });
    }
    return list.slice(0, MAX_FAVORITE_FOLDERS);
  } catch {
    return [];
  }
}

// --- Workspace session -------------------------------------------------------

export interface WorkspaceVideoRef {
  name: string;
  path: string | null;
}

export interface WorkspaceState {
  version: 1;
  savedAt: number;
  videoA: WorkspaceVideoRef | null;
  videoB: WorkspaceVideoRef | null;
  mode: string;
  layout: CompareLayout;
  activePane: 'A' | 'B';
  timeA: number;
  timeB: number;
  rate: number;
  loop: LoopSegment;
  loopOn: boolean;
  linked: boolean;
  sync: SyncModel;
  overlayOpacity: number;
  blend: boolean;
  viewA: ViewState;
  viewB: ViewState;
}

const WORKSPACE_MODES = ['observe', 'annotate', 'measure', 'compare', 'export'];

function parseVideoRef(value: unknown): WorkspaceVideoRef | null {
  const record = asRecord(value);
  const name = record && asString(record.name);
  if (!record || !name) return null;
  return { name, path: asString(record.path) };
}

function parseView(value: unknown): ViewState {
  const record = asRecord(value);
  if (!record) return DEFAULT_VIEW;
  return clampView({
    zoom: asNumber(record.zoom) ?? DEFAULT_VIEW.zoom,
    panX: asNumber(record.panX) ?? 0,
    panY: asNumber(record.panY) ?? 0,
    mirror: record.mirror === true,
    rotation: ([0, 90, 180, 270].includes(record.rotation as number)
      ? record.rotation
      : 0) as ViewState['rotation'],
    brightness: asNumber(record.brightness) ?? 1,
    contrast: asNumber(record.contrast) ?? 1,
  });
}

export function serializeWorkspace(state: WorkspaceState): string {
  return JSON.stringify(state);
}

export function parseWorkspace(raw: string | null): WorkspaceState | null {
  if (!raw) return null;
  try {
    const record = asRecord(JSON.parse(raw) as unknown);
    if (!record || record.version !== 1) return null;
    const loopRecord = asRecord(record.loop);
    const layout = record.layout;
    return {
      version: 1,
      savedAt: asNumber(record.savedAt) ?? 0,
      videoA: parseVideoRef(record.videoA),
      videoB: parseVideoRef(record.videoB),
      mode: WORKSPACE_MODES.includes(record.mode as string)
        ? (record.mode as string)
        : 'observe',
      layout:
        layout === 'stacked' || layout === 'overlay' ? layout : 'side',
      activePane: record.activePane === 'B' ? 'B' : 'A',
      timeA: Math.max(0, asNumber(record.timeA) ?? 0),
      timeB: Math.max(0, asNumber(record.timeB) ?? 0),
      rate: Math.min(4, Math.max(0.05, asNumber(record.rate) ?? 1)),
      loop: {
        a: loopRecord ? asNumber(loopRecord.a) : null,
        b: loopRecord ? asNumber(loopRecord.b) : null,
      },
      loopOn: record.loopOn === true,
      linked: record.linked !== false,
      sync: normalizeSync(asRecord(record.sync) as Partial<SyncModel> | null),
      overlayOpacity: Math.min(1, Math.max(0, asNumber(record.overlayOpacity) ?? 0.5)),
      blend: record.blend === true,
      viewA: parseView(record.viewA),
      viewB: parseView(record.viewB),
    };
  } catch {
    return null;
  }
}

/** A saved session is worth offering only if it names a video or a mode. */
export function workspaceHasSession(state: WorkspaceState | null): boolean {
  return Boolean(state && (state.videoA || state.videoB));
}
