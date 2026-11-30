/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

/**
 * Resolves paths relative to this configuration, independent of the working directory.
 * @param {string} path - Project-relative path.
 * @returns {string} Absolute filesystem path.
 */
const projectPath = path => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: projectPath('./src/'),
  publicDir: projectPath('./public/'),
  // Keep deployments portable across GitHub Pages project subdirectories.
  base: './',
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    outDir: projectPath('./dist/'),
    // The output directory is outside the application root.
    emptyOutDir: true
  }
});
