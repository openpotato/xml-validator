/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { copyFile, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve the installed validation engine through Node.js module
// resolution rather than assuming a specific node_modules layout.
// This also makes the script independent of the working directory.
const require = createRequire(import.meta.url);
const source = dirname(require.resolve('xmllint-wasm/package.json'));

// Resolve the destination relative to this script. Vite serves files
// from the public directory during development and copies them
// unchanged into the production distribution.
const target = fileURLToPath(
  new URL('../public/vendor/xmllint-wasm/', import.meta.url)
);

// Remove obsolete files from this generated vendor directory before
// copying the exact assets needed by the current engine.
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });

// Copy the browser-specific validation engine and its associated assets.
//
// Preserve the original filenames and directory structure because
// the worker resolves its WebAssembly binary relatively.
//
// Copying these assets directly avoids unnecessary bundler
// transformations and excludes the Node.js-specific implementation.
// The upstream license notice is distributed alongside the engine.
for (const name of [
  'xmllint-browser.mjs',
  'xmllint.wasm',
  'COPYING'
]) {
  await copyFile(join(source, name), join(target, name));
}
