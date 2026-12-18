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
  // onnxruntime-web ships its own WASM/mjs workers: Vite's dep
  // optimizer rewrites them into .vite/deps and the dynamic import
  // then fails in Firefox dev ("error loading dynamically imported
  // module"). Exclude it so the package loads as-is; the .wasm/.mjs
  // assets are emitted via ?url imports in detectionRuntime.ts.
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  worker: { format: 'es' },
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // Tauri expects a fixed dev port and ignores src-tauri changes
  server: { port: 5173, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  test: {
    include: ['src/**/*.test.ts'],
    globals: true,
    environment: 'node',
  },
}));
