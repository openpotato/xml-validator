/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { decodeXml } from './encoding.js';
import { MAX_XML_BYTES, readSchemaFiles } from './files.js';
import {
  PREVIEW_LENGTH,
  PREVIEW_THRESHOLD,
  sourceExcerpt
} from './preview.js';
import {
  createSyntaxOptions,
  createValidationOptions,
  documentPolicyError,
  mapDiagnostics,
  schemaReferenceError
} from './validator.js';
import { runEngine } from './engine.js';

/**
 * @typedef {import('./encoding.js').DecodedXml} DecodedXml
 * @typedef {import('./engine.js').EngineOptions} EngineOptions
 * @typedef {import('./validator.js').ValidationRequest} ValidationRequest
 * @typedef {import('./validator.js').Diagnostic} Diagnostic
 * @typedef {import('./validator.js').DiagnosticTarget} DiagnosticTarget
 */

/**
 * Represents the outcome of an XML or XSD validation operation.
 *
 * @typedef {Object} ValidationResult
 * @property {string} label - Short validation status label.
 * @property {string} state - Visual status classification.
 * @property {string} message - Human-readable result summary.
 * @property {Diagnostic[]} items - Associated validation diagnostics.
 */

// Each processing worker handles a single operation. Expensive document
// processing is isolated from the main browser thread to keep the user
// interface responsive.

/**
 * Active file reader, retained to support cancellation during file loading.
 *
 * @type {FileReader | null}
 */
let reader = null;

/**
 * Active validation engine operation, retained to allow termination
 * of the underlying WebAssembly worker.
 *
 * @type {ReturnType<typeof runEngine> | null}
 */
let engine = null;

// Prevent cancelled operations from publishing obsolete results.
let cancelled = false;

/**
 * Reports the current processing stage to the main browser thread.
 *
 * A numeric progress value represents measurable completion.
 * A null value indicates an indeterminate operation for which
 * the remaining processing time cannot be estimated reliably.
 *
 * @param {string} message - Human-readable processing status.
 * @param {number | null} [progress=null] - Completion percentage
 *   between 0 and 100, or null for indeterminate progress.
 */
function progress(message, progress = null) {
  self.postMessage({
    type: 'progress',
    message,
    progress
  });
}

/**
 * Reads and decodes a local XML or XSD file.
 *
 * FileReader provides asynchronous byte-level progress reporting
 * and supports cancellation. Character encoding detection and
 * decoding are performed within this processing worker rather
 * than on the main browser thread.
 *
 * The original file size is checked before allocating memory
 * for its contents.
 *
 * @param {File} file - Locally selected XML or XSD file.
 * @param {number} limit - Maximum permitted original file size in bytes.
 * @returns {Promise<DecodedXml>} Decoded document text and source encoding.
 * @throws {Error} If the file exceeds its size limit, cannot be read,
 *   contains an unsupported encoding or has invalid byte sequences.
 * @throws {DOMException} If the operation is cancelled.
 */
async function readFile(file, limit) {
  // Reject oversized files before reading their contents into memory.
  if (file.size > limit) {
    throw new Error(
      `${file.name}: ${(file.size / 1048576).toFixed(2)} MiB exceeds the ${limit / 1048576} MiB file limit.`
    );
  }

  progress(`Reading ${file.name}…`, 0);

  /** @type {ArrayBuffer} */
  const buffer = await new Promise((resolve, reject) => {
    // Retain the reader so an incoming cancellation request can
    // interrupt the active file operation.
    const active = reader = new FileReader();

    active.onprogress = event => {
      // Report actual byte-level progress when the total size is known.
      // Otherwise, use an indeterminate progress indicator.
      progress(
        `Reading ${file.name}…`,
        event.lengthComputable && event.total
          ? event.loaded / event.total * 100
          : null
      );
    };

    active.onload = () => {
      resolve(/** @type {ArrayBuffer} */ (active.result));
    };

    active.onerror = () => {
      reject(active.error || new Error('Unable to read file.'));
    };

    active.onabort = () => {
      reject(new DOMException('Operation cancelled.', 'AbortError'));
    };

    // Preserve the original bytes so encoding detection can inspect
    // the BOM, byte-order signatures and XML declaration.
    active.readAsArrayBuffer(file);
  });

  reader = null;

  // Decoding is synchronous within the worker. Its processing
  // progress cannot be measured through the FileReader API.
  progress(`Detecting encoding and decoding ${file.name}…`);

  try {
    return decodeXml(new Uint8Array(buffer));
  } catch (error) {
    // Include the filename so decoding failures can be associated
    // with the affected document or supplementary schema.
    throw new Error(
      `${file.name}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Executes a libxml2 operation through the WebAssembly engine adapter.
 *
 * The engine runs in a separate worker. Its handle is retained while
 * the operation is active so cancellation can terminate the underlying
 * computation rather than merely discard its result.
 *
 * @param {string} base - Application base URL used to resolve engine assets.
 * @param {EngineOptions} options - Engine arguments, input files
 *   and memory configuration.
 * @returns {Promise<Awaited<ReturnType<typeof runEngine>['promise']>>}
 *   Engine result containing its exit code and diagnostic output.
 * @throws {DOMException} If the operation has been cancelled.
 * @throws {Error} If the validation engine cannot complete its work.
 */
async function lint(base, options) {
  // Do not start another engine operation after cancellation.
  if (cancelled) {
    throw new DOMException('Operation cancelled.', 'AbortError');
  }

  engine = runEngine(base, options);

  try {
    return await engine.promise;
  } finally {
    // Release the active handle regardless of success or failure.
    engine = null;
  }
}

/**
 * Converts raw libxml2 diagnostic output into a bounded collection
 * of application diagnostics.
 *
 * Large documents can produce long source lines and substantial
 * numbers of repeated validation errors. Limiting the returned
 * diagnostics prevents excessive message transfers and expensive
 * rendering on the main browser thread.
 *
 * @param {string} stderr - Raw standard error output from libxml2.
 * @param {ValidationRequest} request - Original validation request
 *   used to resolve document and schema filenames.
 * @param {DiagnosticTarget} fallback - Default diagnostic target
 *   when a source location cannot be identified.
 * @returns {Diagnostic[]} Normalized and bounded diagnostics.
 */
function diagnostics(stderr, request, fallback) {
  // Ignore empty lines and successful validation messages.
  const lines = stderr.split('\n').filter(
    line => line.trim() && !line.trim().endsWith(' validates')
  );

  // Limit both the number of diagnostic lines and their individual
  // lengths before mapping them to application diagnostics.
  const items = mapDiagnostics(
    lines.slice(0, 100).map(rawMessage => ({
      rawMessage: rawMessage.slice(0, 2000)
    })),
    request,
    fallback
  );

  // Inform the user when additional diagnostics have been omitted.
  // This is a presentation limit, not a validation limit.
  if (lines.length > 100) {
    items.push({
      severity: 'warning',
      target: 'external',
      message: `${lines.length - 100} further diagnostic lines omitted.`
    });
  }

  return items;
}

/**
 * Checks XML well-formedness and optionally validates the document
 * against an XSD 1.0 schema.
 *
 * Validation is divided into three stages:
 *
 * 1. Check the XML document policy and well-formedness.
 * 2. Check the supplied schemas and their local references.
 * 3. Compile the schemas and validate the XML document.
 *
 * Each stage reports its current status to the main browser thread.
 * Processing stops immediately when a stage detects an error.
 *
 * Both syntax checking and schema validation use libxml2, ensuring
 * consistent parser behavior and diagnostics across browsers.
 *
 * @param {string} base - Application base URL.
 * @param {ValidationRequest} request - XML document, main schema
 *   and supplementary schema collection.
 * @param {boolean} useXsd - Whether to perform XML Schema validation
 *   after checking XML well-formedness.
 * @returns {Promise<ValidationResult>} Validation status and diagnostics.
 * @throws {Error} If an engine operation fails unexpectedly.
 */
async function validate(base, request, useXsd) {
  /**
   * Creates a consistent validation result for the main browser thread.
   *
   * @param {string} label - Short status label.
   * @param {string} state - Visual status classification.
   * @param {string} message - Human-readable result summary.
   * @param {Diagnostic[]} [items=[]] - Associated diagnostics.
   * @returns {ValidationResult} Validation result.
   */
  const result = (label, state, message, items = []) => ({
    label,
    state,
    message,
    items
  });

  // Stage 1: Check XML document policy and well-formedness.
  //
  // Apply application-specific restrictions before passing document
  // contents to the WebAssembly parser.
  progress('Checking XML syntax…');

  const policy = documentPolicyError(
    request.xml,
    request.xmlName,
    'xml'
  );

  if (policy) {
    return result(
      'Invalid XML',
      'error',
      'Check the XML document.',
      [policy]
    );
  }

  const syntax = await lint(
    base,
    createSyntaxOptions([
      {
        fileName: 'input/document.xml',
        contents: request.xml
      }
    ])
  );

  if (syntax.exitCode !== 0) {
    const items = diagnostics(syntax.stderr, request, 'xml');

    // Always provide a visible diagnostic, even if the engine
    // returned a failure code without explanatory output.
    if (!items.length) {
      items.push({
        severity: 'error',
        target: 'xml',
        file: request.xmlName,
        message: `Parser exited with code ${syntax.exitCode}.`
      });
    }

    // Distinguish parser-reported document failures from other
    // engine failures that prevent syntax checking from completing.
    const invalid = [1, 3, 4].includes(syntax.exitCode);

    return result(
      invalid ? 'Invalid XML' : 'Engine error',
      'error',
      invalid
        ? 'The document is not well-formed XML.'
        : 'The local parser could not complete its work.',
      items
    );
  }

  // Syntax-only validation is complete at this point.
  // No schema files need to be parsed or compiled.
  if (!useXsd) {
    return result(
      'Valid XML',
      'success',
      'The document is well-formed XML. XSD validation was not requested.'
    );
  }

  // Stage 2: Check the supplied schemas and their local references.
  progress('Checking supplied schemas and local references…');

  // Combine the main schema and its supplementary dependencies
  // into a single collection for local reference resolution.
  const files = new Map([
    [request.schemaName, request.schema],
    ...request.additional
  ]);

  // Apply the document policy to every supplied schema, including
  // dependencies that may not be referenced directly by the main schema.
  for (const [name, content] of files) {
    const target = name === request.schemaName
      ? 'xsd'
      : 'external';

    const error = documentPolicyError(content, name, target);

    if (error) {
      return result(
        'Invalid XSD',
        'error',
        'Check the supplied XML Schema.',
        [error]
      );
    }
  }

  // Check that every supplied schema is well-formed XML before
  // attempting to resolve its references or compile its definitions.
  const schemas = await lint(
    base,
    createSyntaxOptions(
      [...files].map(([name, contents]) => ({
        fileName: `schemas/${name}`,
        contents
      }))
    )
  );

  if (schemas.exitCode !== 0) {
    return result(
      'Invalid XSD',
      'error',
      'The supplied schemas could not be parsed.',
      diagnostics(schemas.stderr, request, 'xsd')
    );
  }

  // Enforce local-only schema reference resolution before invoking
  // the schema compiler. Only explicitly supplied dependencies
  // are available to the validation engine.
  for (const [name, content] of files) {
    const message = schemaReferenceError(content, files);

    if (message) {
      return result(
        'Invalid XSD',
        'error',
        'Check the supplied schema references.',
        [
          {
            severity: 'error',
            target: name === request.schemaName
              ? 'xsd'
              : 'external',
            file: name,
            message
          }
        ]
      );
    }
  }

  // Stage 3: Compile the schema collection and validate the XML.
  //
  // Validation always uses the complete document contents, including
  // documents displayed only as truncated previews in the interface.
  progress('Compiling schemas and validating XML…');

  const validation = await lint(
    base,
    createValidationOptions(request)
  );

  if (validation.exitCode === 0) {
    return result(
      'Valid',
      'success',
      'XML is well-formed and valid against the supplied XSD 1.0 schema.'
    );
  }

  // Interpret xmllint exit codes to distinguish schema compilation
  // failures, document validation failures and other engine errors.
  const schemaError = validation.exitCode === 5;
  const invalid = [3, 4].includes(validation.exitCode);

  const items = diagnostics(
    validation.stderr,
    request,
    schemaError ? 'xsd' : invalid ? 'xml' : 'external'
  );

  // Provide a fallback message if no usable diagnostics were returned.
  if (!items.length) {
    items.push({
      severity: 'error',
      target: 'external',
      message: `Validator exited with code ${validation.exitCode}.`
    });
  }

  return result(
    schemaError ? 'Schema error' : invalid ? 'Invalid' : 'Engine error',
    'error',
    schemaError
      ? 'The XSD could not be compiled.'
      : invalid
        ? 'XML is well-formed but does not satisfy the XSD.'
        : 'The local validator could not complete validation.',
    items
  );
}

/**
 * Processes operation requests received from the main browser thread.
 *
 * Supported operations:
 *
 * - openXml: Read, decode and prepare an XML document.
 * - openXsd: Load a main schema and its supplementary dependencies.
 * - validate: Check XML syntax and optionally validate against XSD.
 * - excerpt: Extract a bounded source excerpt around a diagnostic.
 * - cancel: Cancel the active processing operation.
 *
 * Progress, results and errors are communicated through worker messages.
 * Cancelled operations must not publish subsequent results or errors.
 */
self.onmessage = async ({ data }) => {
  // Handle cancellation separately from normal processing requests.
  if (data.type === 'cancel') {
    cancelled = true;

    // Interrupt active file reading or WebAssembly validation.
    // Synchronous processing, such as decoding, cannot handle this
    // message until it yields control; the caller can terminate
    // the processing worker if necessary.
    reader?.abort();
    engine?.cancel();

    self.postMessage({ type: 'cancelled' });
    return;
  }

  try {
    let result;

    if (data.type === 'openXml') {
      const decoded = await readFile(data.file, MAX_XML_BYTES);

      progress('Preparing document preview…');

      // Large documents retain their complete decoded contents
      // but are initially displayed using a bounded preview.
      //
      // Consider both the original byte size and decoded string
      // length when deciding whether editor rendering may be expensive.
      result = {
        ...decoded,
        large:
          data.file.size > PREVIEW_THRESHOLD ||
          decoded.text.length > PREVIEW_THRESHOLD,
        preview: decoded.text.slice(0, PREVIEW_LENGTH)
      };
    } else if (data.type === 'openXsd') {
      // Reuse the schema collection management logic while supplying
      // the worker's progress-aware and encoding-aware file reader.
      result = await readSchemaFiles(
        data.files,
        data.replace,
        data.mainName,
        data.mainContent,
        data.additional,
        readFile
      );
    } else if (data.type === 'validate') {
      result = await validate(
        data.base,
        data.request,
        data.useXsd
      );
    } else if (data.type === 'excerpt') {
      // Extract diagnostic context in the background so navigating
      // a large document does not require scanning it on the UI thread.
      result = sourceExcerpt(data.text, data.line);
    } else {
      throw new Error('Unknown processing operation.');
    }

    // A cancelled operation must never overwrite newer application state.
    if (!cancelled) {
      self.postMessage({
        type: 'result',
        result
      });
    }
  } catch (error) {
    // Cancellation is reported separately and must not be presented
    // to the user as an unexpected processing failure.
    if (!cancelled) {
      self.postMessage({
        type: 'error',
        message: error instanceof Error
          ? error.message
          : String(error)
      });
    }
  }
};
