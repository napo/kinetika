// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Local persistence for the phase 9a library: recent videos/projects,
 * favorite folders and the workspace session, all in localStorage
 * (same place as the project autosave and language choice).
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

const RECENT_VIDEOS_KEY = 'kinetika-library-recent-videos-v1';
const RECENT_PROJECTS_KEY = 'kinetika-library-recent-projects-v1';
const FAVORITE_FOLDERS_KEY = 'kinetika-library-favorite-folders-v1';
const WORKSPACE_KEY = 'kinetika-workspace-v1';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Best-effort: quota or private mode.
  }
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
