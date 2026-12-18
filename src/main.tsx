// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { I18nProvider } from './i18n';
import './styles.css';
import { initStorage } from './platform/storage';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
// Hydrate IndexedDB-backed storage (library, autosave, presets)
// before first render so synchronous loaders see migrated data.
// Bounded wait: storage must never block startup.
await Promise.race([
  initStorage(),
  new Promise((resolve) => setTimeout(resolve, 1500)),
]);
createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
