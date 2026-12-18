// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Packaging step invariants: version alignment (tag = package =
 * tauri.conf = Cargo), signed-updater configuration, Linux codec
 * dependencies, and a valid installable PWA manifest whose icons
 * exist. These guard the release workflow's assumptions.
 */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const readJson = (path: string) => JSON.parse(read(path));

describe('packaging', () => {
  it('keeps package, tauri.conf and Cargo versions aligned', () => {
    const pkg = readJson('package.json');
    const conf = readJson('src-tauri/tauri.conf.json');
    const cargo = read('src-tauri/Cargo.toml');
    const cargoVersion = cargo.match(/^version = "([^"]+)"/m)?.[1];
    expect(conf.version).toBe(pkg.version);
    expect(cargoVersion).toBe(pkg.version);
  });

  it('configures signed updater artifacts and endpoint', () => {
    const conf = readJson('src-tauri/tauri.conf.json');
    expect(conf.bundle.createUpdaterArtifacts).toBe(true);
    expect(conf.plugins.updater.pubkey).toBeTruthy();
    expect(conf.plugins.updater.endpoints).toEqual([
      'https://github.com/napo/kinetika/releases/latest/download/latest.json',
    ]);
    expect(conf.plugins.updater.windows.installMode).toBe('passive');
  });

  it('declares GStreamer codec dependencies for deb and rpm', () => {
    const conf = readJson('src-tauri/tauri.conf.json');
    expect(conf.bundle.linux.deb.depends).toContain('gstreamer1.0-libav');
    expect(conf.bundle.linux.rpm.depends).toContain('gstreamer1-libav');
    expect(conf.bundle.linux.appimage.bundleMediaFramework).toBe(true);
  });

  it('ships a valid PWA manifest with existing icons', () => {
    const manifest = readJson('public/manifest.webmanifest');
    expect(manifest.name).toBe('Kinetika');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('.');
    const sizes = manifest.icons.map((icon: { sizes: string }) => icon.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    for (const icon of manifest.icons) {
      expect(existsSync(new URL(`public/${icon.src}`, root))).toBe(true);
    }
    expect(existsSync(new URL('public/sw.js', root))).toBe(true);
  });

  it('uses a relative base for the web build only', () => {
    const vite = read('vite.config.ts');
    expect(vite).toContain("mode === 'web' ? './' : '/'");
  });
});
