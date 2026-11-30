/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Represents an input file provided to the validation engine.
 *
 * Files are loaded into the WebAssembly virtual filesystem rather
 * than accessed directly from the user's local filesystem.
 *
 * @typedef {Object} EngineFile
 * @property {string} fileName - Relative path within the virtual filesystem.
 * @property {string} contents - Decoded document contents.
 */

/**
 * Configuration for an XML parsing or schema validation operation.
 *
 * Memory limits are expressed in WebAssembly memory pages,
 * each representing 64 KiB.
 *
 * @typedef {Object} EngineOptions
 * @property {EngineFile | EngineFile[]} xml - XML documents to process.
 * @property {EngineFile} [schema] - Main XSD schema used for validation.
 * @property {EngineFile[]} [preload] - Supplementary files loaded into the virtual filesystem, such as imported or included schemas.
 * @property {number} initialMemoryPages - Initial WebAssembly memory allocation.
 * @property {number} maxMemoryPages - Maximum permitted WebAssembly memory.
 * @property {(args: string[]) => string[]} modifyArguments - Callback for customizing the generated xmllint command-line arguments.
 */

/**
 * Represents the result of an xmllint execution.
 *
 * @typedef {Object} EngineResult
 * @property {number} exitCode - Process exit code returned by xmllint. A value of zero indicates successful execution.
 * @property {string} stderr - Diagnostic output written to standard error.
 */

/**
 * Represents an active validation engine operation.
 *
 * @typedef {Object} EngineHandle
 * @property {Promise<EngineResult>} promise - Promise resolving to the engine execution result.
 * @property {() => void} cancel - Terminates the engine worker and rejects the operation promise.
 */

/**
 * Constructs a request compatible with the internal worker protocol
 * of xmllint-wasm 5.3.0.
 *
 * The request contains the input files, xmllint command-line arguments
 * and WebAssembly memory configuration required to execute the operation.
 *
 * Direct access to the underlying engine worker allows the application
 * to terminate expensive parsing and validation operations explicitly,
 * rather than merely discarding their results.
 *
 * This protocol is an upstream implementation detail, not a documented
 * public API. Compatibility must therefore be reviewed whenever the
 * pinned xmllint-wasm dependency is upgraded.
 *
 * @param {EngineOptions} options - Engine execution configuration.
 * @returns {{
 *   'xmllint-wasm': boolean,
 *   inputFiles: EngineFile[],
 *   args: string[],
 *   initialMemory: number,
 *   maxMemory: number
 * }} Request message understood by the engine worker.
 */
export function engineMessage(options) {
  // Normalize single-document and multi-document operations
  // into a common collection of XML input files.
  const xml = Array.isArray(options.xml)
    ? options.xml
    : [options.xml];

  // Enable XSD validation only when a main schema is supplied.
  // Without a schema, xmllint checks document well-formedness.
  const args = options.schema
    ? ['--schema', options.schema.fileName]
    : [];

  // Suppress normal XML output because the application requires
  // only the execution status and diagnostic messages.
  args.push(
    '--noout',
    ...xml.map(file => file.fileName)
  );

  return {
    // Protocol marker identifying an xmllint-wasm worker request.
    'xmllint-wasm': true,

    // Load all required documents into the virtual filesystem before
    // execution. Supplementary schemas are available for resolving
    // local imports and includes.
    inputFiles: [
      ...xml,
      ...(options.schema ? [options.schema] : []),
      ...(options.preload || [])
    ],

    // Allow the caller to apply additional parser options and
    // application-specific restrictions, such as disabling network access.
    args: options.modifyArguments(args),

    // Translate application memory settings into the property names
    // expected by the upstream worker protocol.
    initialMemory: options.initialMemoryPages,
    maxMemory: options.maxMemoryPages
  };
}

/**
 * Starts a dedicated libxml2 WebAssembly worker.
 *
 * Each engine invocation owns its worker independently, allowing
 * explicit cancellation and deterministic resource cleanup.
 *
 * The worker loads the locally hosted xmllint-wasm assets and executes
 * the requested parsing or validation operation entirely within the
 * browser. Document contents are transferred only between local
 * browser execution contexts and are not uploaded to a server.
 *
 * A non-zero xmllint exit code is returned as a normal execution result.
 * The caller is responsible for interpreting it and presenting the
 * corresponding validation diagnostics.
 *
 * Worker execution failures, message deserialization failures and
 * cancellation instead cause the operation promise to reject.
 *
 * @param {string} base - Absolute application base URL used to resolve
 *   the locally hosted validation engine assets.
 * @param {EngineOptions} options - Engine execution configuration.
 * @returns {EngineHandle} Handle for observing the execution result
 *   and cancelling the underlying worker.
 */
export function runEngine(base, options) {
  // Resolve the upstream worker relative to the application base URL.
  // This supports deployments under a subdirectory, such as GitHub Pages.
  const worker = new Worker(
    new URL(
      'vendor/xmllint-wasm/xmllint-browser.mjs',
      base
    ),
    { type: 'module' }
  );

  /**
   * Rejects the engine promise from outside its executor.
   *
   * Required because explicit worker termination does not automatically
   * settle the associated application promise.
   *
   * @type {(reason: Error) => void}
   */
  let rejectEngine = () => {};

  /** @type {Promise<EngineResult>} */
  const promise = new Promise((resolve, reject) => {
    rejectEngine = reject;

    // Accept execution results identified by the upstream protocol
    // marker. The returned exit code and diagnostic output are
    // interpreted by the higher-level validation pipeline.
    worker.onmessage = ({ data }) => {
      if (data?.['xmllint-wasm'] === true) {
        resolve(data);
      }
    };

    // Handle unexpected worker execution errors, such as failures
    // during WebAssembly initialization or engine execution.
    worker.onerror = event => {
      reject(
        new Error(event.message || 'Validation engine failed.')
      );
    };

    // Handle failures while deserializing messages received from
    // the engine worker through the structured clone mechanism.
    worker.onmessageerror = () => {
      reject(
        new Error('Invalid validation engine response.')
      );
    };

    // Submit the operation only after all message and error handlers
    // have been registered.
    worker.postMessage(engineMessage(options));
  }).finally(() => {
    // Release the worker and its associated resources regardless
    // of whether execution succeeded, failed or was cancelled.
    worker.terminate();
  });

  return {
    promise,

    /**
     * Cancels the active engine execution.
     *
     * Terminating the worker interrupts the underlying WebAssembly
     * computation without waiting for xmllint to finish processing.
     *
     * The associated promise is explicitly rejected with an
     * AbortError so the caller can distinguish intentional
     * cancellation from unexpected engine failures.
     *
     * @returns {void}
     */
    cancel() {
      // Stop the underlying computation immediately.
      worker.terminate();

      // Worker termination alone does not settle the promise.
      // Reject explicitly to notify the awaiting caller.
      rejectEngine(
        new DOMException('Operation cancelled.', 'AbortError')
      );
    }
  };
}
