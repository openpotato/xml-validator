/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Extends the standard ECMAScript ImportMeta interface with the
 * Vite-specific environment properties used by the application.
 *
 * Only explicitly required properties are declared to avoid a
 * dependency on Vite's complete client type definitions.
 */
interface ImportMeta {
  /**
   * Environment properties provided by Vite during development
   * and production builds.
   */
  readonly env: {
    /**
     * Base URL under which the application is served.
     *
     * Used to resolve the WebAssembly validation engine worker and its
     * associated browser assets independently of the deployment
     * location, including GitHub Pages subdirectories.
     *
     * Corresponds to the `base` option in vite.config.js.
     */
    readonly BASE_URL: string;
  };
}
