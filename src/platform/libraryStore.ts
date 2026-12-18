// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Local persistence for the phase 9a library: recent videos/projects,
 * favorite folders and the workspace session, via the IndexedDB-backed
 * storage layer (localStorage fallback + migration, packaging step).
 *
 * Bounds live in src/core/library.ts: capped lists, small thumbnails,
 * oldest thumbnails dropped past a total budget. Everything here is
 * best-effort: storage failures (private mode, quota) never break
 * the app, they just mean an empty library next launch.
 */

import {
  parseFavoriteFolders,
  parseRecentProjects,
  parseRecentVideos,
  parseWorkspace,
  serializeWorkspace,
  type FavoriteFolder,
  type RecentProject,
  type RecentVideo,
  type WorkspaceState,
} from '../core/library';
import { storageGet, storageSet } from './storage';

const RECENT_VIDEOS_KEY = 'kinetika-library-recent-videos-v1';
const RECENT_PROJECTS_KEY = 'kinetika-library-recent-projects-v1';
const FAVORITE_FOLDERS_KEY = 'kinetika-library-favorite-folders-v1';
const WORKSPACE_KEY = 'kinetika-workspace-v1';

function read(key: string): string | null {
  return storageGet(key);
}

function write(key: string, value: string | null): void {
  storageSet(key, value);
}

export function loadRecentVideos(): RecentVideo[] {
  return parseRecentVideos(read(RECENT_VIDEOS_KEY));
}

export function saveRecentVideos(list: readonly RecentVideo[]): void {
  write(RECENT_VIDEOS_KEY, JSON.stringify(list));
}

export function loadRecentProjects(): RecentProject[] {
  return parseRecentProjects(read(RECENT_PROJECTS_KEY));
}

export function saveRecentProjects(list: readonly RecentProject[]): void {
  write(RECENT_PROJECTS_KEY, JSON.stringify(list));
}

export function loadFavoriteFolders(): FavoriteFolder[] {
  return parseFavoriteFolders(read(FAVORITE_FOLDERS_KEY));
}

export function saveFavoriteFolders(list: readonly FavoriteFolder[]): void {
  write(FAVORITE_FOLDERS_KEY, JSON.stringify(list));
}

export function loadWorkspace(): WorkspaceState | null {
  return parseWorkspace(read(WORKSPACE_KEY));
}

export function saveWorkspace(state: WorkspaceState | null): void {
  write(WORKSPACE_KEY, state ? serializeWorkspace(state) : null);
}

/**
 * Analysis snapshots, keyed by recent-video / recent-project key.
 * A card with "analysis saved" must be able to land in that
 * analysis without the video file, so the project JSON is kept
 * locally per video (IndexedDB-backed storage). Bounded: snapshots
 * past the cap are not stored (the explicit project file remains
 * the record), and removing a recent should drop its snapshot.
 */
const MAX_SNAPSHOT_CHARS = 2_000_000;

function snapshotKey(kind: 'video' | 'project', key: string): string {
  return `kinetika-analysis-${kind}:${key}`;
}

export function saveAnalysisSnapshot(
  kind: 'video' | 'project',
  key: string,
  projectJson: string,
): boolean {
  if (projectJson.length > MAX_SNAPSHOT_CHARS) return false;
  write(snapshotKey(kind, key), projectJson);
  return true;
}

export function loadAnalysisSnapshot(
  kind: 'video' | 'project',
  key: string,
): string | null {
  return read(snapshotKey(kind, key));
}

export function dropAnalysisSnapshot(
  kind: 'video' | 'project',
  key: string,
): void {
  write(snapshotKey(kind, key), null);
}
