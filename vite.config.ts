// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export default defineConfig(({ mode }) => ({
  // Web build (GitHub Pages under /kinetika/, any subpath): relative
  // base so assets resolve wherever the folder is served from.
  // Desktop/dev keep the default absolute base Tauri expects.
  base: mode === 'web' ? './' : '/',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // Tauri expects a fixed dev port and ignores src-tauri changes
  server: { port: 5173, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  test: {
    include: ['src/**/*.test.ts'],
    globals: true,
    environment: 'node',
  },
}));
