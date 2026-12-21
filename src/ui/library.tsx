// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Phase 9a library view: recent videos/projects with thumbnails,
 * favorite folders, search/sort and the last-session choice. Purely
 * presentational: App owns the data, storage and opening logic.
 * All strings come from the i18n dictionaries.
 */

import { useMemo, useState } from 'react';
import {
  searchRecents,
  type FavoriteFolder,
  type FolderVideoEntry,
  type LibrarySort,
  type RecentProject,
  type RecentVideo,
} from '../core/library';
import type { Translate } from './shell';
import { formatBytes, type CachedVideoMeta } from '../core/videoCache';

export interface LibraryProps {
  t: Translate;
  language: string;
  desktop: boolean;
  /** File System Access available (Chrome/Edge): handles may reopen. */
  fileAccess?: boolean;
  hasVideo: boolean;
  recentVideos: RecentVideo[];
  recentProjects: RecentProject[];
  favoriteFolders: FavoriteFolder[];
  /** Scanned entries per favorite folder path (desktop). */
  folderEntries: Record<string, FolderVideoEntry[]>;
  folderTruncated: Record<string, boolean>;
  folderErrors: Record<string, boolean>;
  /** Lazily generated thumbnails by absolute path (desktop folders). */
  folderThumbnails: Record<string, string>;
  /** Web-only folder pick for this session (files kept in memory). */
  webFolder: { name: string; entries: FolderVideoEntry[] } | null;
  /** Names of the saved session videos, when one can be reopened. */
  sessionVideoName: string | null;
  sessionSecondName: string | null;
  onClose: () => void;
  onOpenVideo: () => void;
  onOpenUrl?: () => void;
  onOpenRecentVideo: (video: RecentVideo) => void;
  onRemoveRecentVideo: (key: string) => void;
  onOpenRecentProject: (project: RecentProject) => void;
  onRemoveRecentProject: (key: string) => void;
  onClearRecents: () => void;
  onAddFolder: () => void;
  onRemoveFolder: (path: string) => void;
  onRefreshFolder: (path: string) => void;
  onOpenFolderEntry: (entry: FolderVideoEntry) => void;
  onReopenSession: () => void;
  onStartFresh: () => void;
  /** Recent-video keys whose file was not found on the last open attempt. */
  missingVideoKeys?: ReadonlySet<string>;
  /** Pick a replacement file when a recent video is missing/unreadable. */
  onPickAgain?: () => void;
  /** Browser-private cached copies (opt-in, Firefox/Safari route). */
  cachedVideos?: CachedVideoMeta[];
  onDeleteCachedVideo?: (key: string) => void;
}

function formatDuration(sec: number | null): string | null {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return null;
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

function formatSize(bytes: number | null): string | null {
  if (bytes === null || bytes <= 0) return null;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function LibraryView(props: LibraryProps) {
  const { t, language } = props;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<LibrarySort>('date');
  const videos = useMemo(
    () => searchRecents(props.recentVideos, query, sort),
    [props.recentVideos, query, sort],
  );
  const projects = useMemo(
    () => searchRecents(props.recentProjects, query, sort),
    [props.recentProjects, query, sort],
  );
  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }),
    [language],
  );
  const searching = query.trim().length > 0;

  const folderSection = (
    title: string,
    entries: FolderVideoEntry[] | undefined,
    truncated: boolean,
    error: boolean,
    actions: React.ReactNode,
  ) => (
    <div className="library-folder" key={title}>
      <div className="library-folder-head">
        <h3 title={title}>{title}</h3>
        <span className="library-meta">
          {entries ? t('library.folderVideos', { count: entries.length }) : ''}
        </span>
        {actions}
      </div>
      {error ? (
        <p className="hint-text">{t('library.folderMissing')}</p>
      ) : !entries ? (
        <p className="hint-text">…</p>
      ) : entries.length === 0 ? (
        <p className="hint-text">{t('library.folderEmpty')}</p>
      ) : (
        <>
          <div className="library-grid">
            {entries.map((entry) => (
              <div
                key={entry.path ?? entry.relativePath}
                className="library-card"
                title={entry.relativePath}
              >
                {props.folderThumbnails[entry.path ?? entry.relativePath] ? (
                  <img
                    className="library-thumb"
                    src={props.folderThumbnails[entry.path ?? entry.relativePath]}
                    alt=""
                  />
                ) : (
                  <span className="library-thumb library-thumb-empty" aria-hidden="true" />
                )}
                <span className="library-card-name">{entry.name}</span>
                <span className="library-meta">
                  {[entry.relativePath !== entry.name ? entry.relativePath : null,
                    formatSize(entry.sizeBytes)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className="library-card-actions">
                  <button
                    type="button"
                    className="primary library-open"
                    aria-label={`${t('library.openItem')}: ${entry.name}`}
                    onClick={() => props.onOpenFolderEntry(entry)}
                  >
                    {t('library.openItem')}
                  </button>
                </span>
              </div>
            ))}
          </div>
          {truncated && <p className="hint-text">{t('library.folderTruncated')}</p>}
        </>
      )}
    </div>
  );

  return (
    <section className="library" aria-label={t('library.title')}>
      <div className="library-head">
        <div>
          <h2>{t('library.title')}</h2>
          <p className="hint-text">{t('library.hint')}</p>
          {!props.desktop && (
            <p className="hint-text web-limits">
              <strong>{t('web.limitsTitle')}:</strong> {t('web.limits')}
            </p>
          )}
        </div>
        <div className="group">
          <button type="button" className="primary" onClick={props.onOpenVideo}>
            {t('openVideo')}
          </button>
          {props.onOpenUrl && (
            <button type="button" onClick={props.onOpenUrl}>
              {t('openUrl.open')}
            </button>
          )}
          {props.hasVideo && (
            <button type="button" onClick={props.onClose}>
              {t('library.close')}
            </button>
          )}
        </div>
      </div>

      {props.sessionVideoName && (
        <div className="library-session" role="group" aria-label={t('library.sessionTitle')}>
          <div>
            <strong>{t('library.sessionTitle')}</strong>
            <p>
              {t('library.sessionBody', {
                name: props.sessionVideoName,
                second: props.sessionSecondName
                  ? t('library.sessionSecond', { name: props.sessionSecondName })
                  : '',
              })}
            </p>
          </div>
          <div className="group">
            <button type="button" className="primary" onClick={props.onReopenSession}>
              {t('library.reopenSession')}
            </button>
            <button type="button" onClick={props.onStartFresh}>
              {t('library.startFresh')}
            </button>
          </div>
        </div>
      )}

      <div className="library-toolbar">
        <input
          type="search"
          value={query}
          placeholder={t('library.search')}
          aria-label={t('library.search')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="field">
          {t('library.sortLabel')}
          <select value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
            <option value="date">{t('library.sortDate')}</option>
            <option value="name">{t('library.sortName')}</option>
          </select>
        </label>
        {(props.recentVideos.length > 0 || props.recentProjects.length > 0) && (
          <button type="button" onClick={props.onClearRecents}>
            {t('library.clearRecents')}
          </button>
        )}
      </div>

      {(props.recentVideos.length > 0 || props.recentProjects.length > 0) && (
        <p className="hint-text library-open-hint">{t('library.openHint')}</p>
      )}

      <h3 className="library-section">{t('library.recentVideos')}</h3>
      {videos.length === 0 ? (
        <p className="hint-text">
          {searching ? t('library.noMatches') : t('library.noVideos')}
        </p>
      ) : (
        <div className="library-grid">
          {videos.map((video) => {
            const missing = props.missingVideoKeys?.has(video.key) ?? false;
            return (
            <div className="library-card-wrap" key={video.key}>
              <div
                className={missing ? 'library-card library-card-missing' : 'library-card'}
                title={video.url ?? video.path ?? video.name}
              >
                {video.thumbnail ? (
                  <img className="library-thumb" src={video.thumbnail} alt="" />
                ) : (
                  <span className="library-thumb library-thumb-empty" aria-hidden="true" />
                )}
                <span className="library-card-name">{video.name}</span>
                <span className="library-meta">
                  {[
                    formatDuration(video.durationSec),
                    video.width && video.height ? `${video.width}×${video.height}` : null,
                    video.hasProject ? t('library.hasProject') : null,
                    video.url ? t('library.fromUrl') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className="library-meta">
                  {t('library.lastOpened', {
                    date: dateFormat.format(video.lastOpenedAt),
                  })}
                </span>
                {video.url && !missing && (
                  <span className="library-meta">{t('library.cardUrl')}</span>
                )}
                {props.desktop && video.path && !missing && (
                  <span className="library-meta">{t('library.cardDesktopPath')}</span>
                )}
                {!props.desktop && !missing &&
                  props.cachedVideos?.some((c) => c.key === video.key) && (
                    <span className="library-meta">{t('library.cardCached')}</span>
                  )}
                {!props.desktop && !video.url && !missing && (
                  <span className="library-meta">
                    {video.hasProject
                      ? t(props.fileAccess
                          ? 'library.cardAnalysisHandle'
                          : 'library.cardAnalysisWeb')
                      : t('library.cardVideoWeb')}
                  </span>
                )}
                {missing && (
                  <span className="library-meta library-missing-note" role="status">
                    {t('library.missingOnCard')}
                  </span>
                )}
                <span className="library-card-actions">
                  {missing ? (
                    <button
                      type="button"
                      className="primary library-open"
                      aria-label={`${t('library.pickAgain')}: ${video.name}`}
                      onClick={() => props.onPickAgain?.()}
                    >
                      {t('library.pickAgain')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary library-open"
                      aria-label={`${t(video.hasProject ? 'library.openAnalysis' : 'library.openVideoItem')}: ${video.name}`}
                      onClick={() => props.onOpenRecentVideo(video)}
                    >
                      {t(video.hasProject ? 'library.openAnalysis' : 'library.openVideoItem')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="library-remove-text"
                    aria-label={`${t('library.remove')}: ${video.name}`}
                    onClick={() => props.onRemoveRecentVideo(video.key)}
                  >
                    {t('library.removeShort')}
                  </button>
                </span>
              </div>
            </div>
            );
          })}
        </div>
      )}
      {!props.desktop && props.recentVideos.length > 0 && (
        <p className="hint-text">{t('library.reopenWeb')}</p>
      )}

      {!props.desktop && (props.cachedVideos?.length ?? 0) > 0 && (
        <>
          <h3 className="library-section">{t('library.cachedCopies')}</h3>
          <div className="library-grid">
            {props.cachedVideos?.map((cached) => (
              <div className="library-card-wrap" key={cached.key}>
                <div className="library-card">
                  <span className="library-card-name">{cached.name}</span>
                  <span className="library-meta">
                    {t('library.cachedCopyMeta', {
                      size: formatBytes(cached.sizeBytes),
                      date: dateFormat.format(cached.storedAt),
                      backend: cached.backend === 'opfs' ? 'OPFS' : 'IndexedDB',
                    })}
                  </span>
                  <span className="library-card-actions">
                    <button
                      type="button"
                      className="library-remove-text"
                      onClick={() => props.onDeleteCachedVideo?.(cached.key)}
                    >
                      {t('library.deleteCachedCopy')}
                    </button>
                  </span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <h3 className="library-section">{t('library.recentProjects')}</h3>
      {projects.length === 0 ? (
        <p className="hint-text">
          {searching ? t('library.noMatches') : t('library.noProjects')}
        </p>
      ) : (
        <div className="library-grid">
          {projects.map((project) => (
            <div className="library-card-wrap" key={project.key}>
              <div className="library-card">
                {project.thumbnail ? (
                  <img className="library-thumb" src={project.thumbnail} alt="" />
                ) : (
                  <span className="library-thumb library-thumb-empty" aria-hidden="true" />
                )}
                <span className="library-card-name">{project.name}</span>
                <span className="library-meta">
                  {[
                    project.videoName
                      ? t('library.projectVideo', { name: project.videoName })
                      : null,
                    t('library.lastOpened', {
                      date: dateFormat.format(project.lastOpenedAt),
                    }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {!props.desktop && (
                  <span className="library-meta">{t('library.cardProjectWeb')}</span>
                )}
                <span className="library-card-actions">
                  <button
                    type="button"
                    className="primary library-open"
                    aria-label={`${t('library.openAnalysis')}: ${project.name}`}
                    onClick={() => props.onOpenRecentProject(project)}
                  >
                    {t('library.openAnalysis')}
                  </button>
                  <button
                    type="button"
                    className="library-remove-text"
                    aria-label={`${t('library.remove')}: ${project.name}`}
                    onClick={() => props.onRemoveRecentProject(project.key)}
                  >
                    {t('library.removeShort')}
                  </button>
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="library-folder-head">
        <h3 className="library-section">{t('library.favorites')}</h3>
        <button type="button" onClick={props.onAddFolder}>
          {props.desktop ? t('library.addFolder') : t('library.folderWebPick')}
        </button>
      </div>
      {!props.desktop && <p className="hint-text">{t('library.folderWebHint')}</p>}
      {props.desktop && props.favoriteFolders.length === 0 && (
        <p className="hint-text">{t('library.noFavorites')}</p>
      )}
      {props.desktop &&
        props.favoriteFolders.map((folder) =>
          folderSection(
            folder.path,
            props.folderEntries[folder.path],
            Boolean(props.folderTruncated[folder.path]),
            Boolean(props.folderErrors[folder.path]),
            <span className="group">
              <button type="button" onClick={() => props.onRefreshFolder(folder.path)}>
                {t('library.refresh')}
              </button>
              <button
                type="button"
                title={t('library.removeFolder')}
                aria-label={`${t('library.removeFolder')}: ${folder.name}`}
                onClick={() => props.onRemoveFolder(folder.path)}
              >
                ×
              </button>
            </span>,
          ),
        )}
      {!props.desktop &&
        props.webFolder &&
        folderSection(props.webFolder.name, props.webFolder.entries, false, false, null)}
    </section>
  );
}
