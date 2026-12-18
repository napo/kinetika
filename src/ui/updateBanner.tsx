// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Update banner (packaging step): shown when the signed updater finds
 * a newer release. Download progress, install + relaunch, dismiss.
 * On Linux the note is honest: self-update works from the AppImage;
 * deb/rpm installs update via package manager or a fresh download.
 */

import { useState } from 'react';
import { useI18n } from '../i18n';
import type { AvailableUpdate } from '../platform/updater';
import { DonateButton } from './about';

export function UpdateBanner({
  update,
  platform,
  onDismiss,
}: {
  update: AvailableUpdate;
  platform: string;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  const [progress, setProgress] = useState<number | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const installing = progress !== undefined && !failed;

  const install = () => {
    setFailed(false);
    setProgress(null);
    update
      .install((fraction) => setProgress(fraction))
      .catch(() => setFailed(true));
  };

  return (
    <div className="update-banner" role="status">
      <div className="update-banner-text">
        <strong>
          {t('update.available', {
            version: update.version,
            current: update.currentVersion,
          })}
        </strong>
        {update.notes && <span className="update-banner-notes">{update.notes}</span>}
        {platform === 'linux' && (
          <span className="update-banner-notes">{t('update.linuxNote')}</span>
        )}
        {failed && <span className="warning-text">{t('update.failed')}</span>}
      </div>
      {installing ? (
        <span className="update-banner-progress">
          <span className="proxy-progress" aria-hidden="true">
            <span style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
          </span>
          {progress === null
            ? t('update.downloading')
            : t('update.downloadingPct', { pct: Math.round(progress * 100) })}
        </span>
      ) : (
        <span className="update-banner-actions">
          <button type="button" className="primary" onClick={install}>
            {t('update.install')}
          </button>
          <DonateButton />
          <button type="button" onClick={onDismiss}>
            {t('update.later')}
          </button>
        </span>
      )}
    </div>
  );
}
