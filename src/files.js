/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { decodeXml } from './encoding.js';

/**
 * @typedef {import('./encoding.js').DecodedXml} DecodedXml
 */

/**
 * Represents a collection of locally supplied XML Schema files.
 *
 * The collection consists of a main schema and optional supplementary
 * schemas used to resolve local imports and includes.
 *
 * @typedef {Object} SchemaCollection
 * @property {string} mainName - Filename of the main schema.
 * @property {string} mainContent - Decoded contents of the main schema.
 * @property {Map<string, string>} additional - Supplementary schemas indexed by their local filenames.
 * @property {Map<string, string>} encodings - Original character encodings of the schema files loaded by the current operation.
 */

/**
 * Maximum permitted original XML file size in bytes (50 MiB).
 *
 * The limit applies before character decoding, regardless of the
 * document's character encoding.
 */
export const MAX_XML_BYTES = 50 * 1024 * 1024;

/**
 * Maximum permitted original size of an individual XSD file
 * in bytes (10 MiB).
 *
 * The same limit applies to the main schema and each supplementary
 * schema.
 */
export const MAX_XSD_BYTES = 10 * 1024 * 1024;

/**
 * Maximum number of distinct XSD files in a schema collection,
 * including the main schema and all supplementary schemas.
 */
export const MAX_SCHEMA_FILES = 20;

/**
 * Extracts a bare filename from a potentially path-qualified name.
 *
 * Both Windows and Unix path separators are supported. The application
 * uses bare filenames to identify documents and resolve locally supplied
 * schema dependencies.
 *
 * This function performs normalization only. It does not validate
 * whether the resulting filename is suitable for the validation engine.
 *
 * @param {string} name - Filename or path-qualified filename.
 * @returns {string} Filename without directory components or surrounding
 *   whitespace, or an empty string if no filename is available.
 */
export function normalizeSchemaName(name) {
  return String(name || '').split(/[\\/]/).pop()?.trim() || '';
}

/**
 * Reads and decodes a local XML or XSD file.
 *
 * The file is read as binary data so that character encoding detection
 * can inspect its original byte-order mark, byte signatures and XML
 * declaration before decoding.
 *
 * All processing takes place locally within the browser. Document
 * contents are never uploaded to a server.
 *
 * This function provides the default file reader for schema collection
 * operations. Callers may supply an alternative implementation that
 * supports progress reporting and cancellation.
 *
 * @param {File} file - Locally selected XML or XSD file.
 * @param {number} maxSize - Maximum permitted original file size in bytes.
 * @returns {Promise<DecodedXml>} Decoded document contents and detected
 *   character encoding.
 * @throws {Error} If the file exceeds its size limit, cannot be read
 *   or cannot be decoded.
 */
export async function readTextFile(file, maxSize) {
  // Reject oversized files before allocating memory for their contents.
  if (file.size > maxSize) {
    throw new Error(
      `${file.name} exceeds the ${maxSize / 1048576} MiB file limit.`
    );
  }

  try {
    // Preserve the original bytes until encoding detection has
    // determined how the document must be decoded.
    return decodeXml(
      new Uint8Array(await file.arrayBuffer())
    );
  } catch (error) {
    // Include the filename so failures can be associated with the
    // affected document or supplementary schema.
    throw new Error(
      `${file.name}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Loads selected XSD files and constructs a replacement or merged
 * schema collection.
 *
 * In replacement mode, the first selected file becomes the main schema
 * and the remaining files become its supplementary schemas. The previous
 * schema collection is discarded.
 *
 * In merge mode, the existing main schema is preserved. Selected files
 * are added to the supplementary collection or replace supplementary
 * schemas with matching filenames.
 *
 * Filenames and collection limits are checked before reading any file
 * contents. All selected files must be read successfully before a new
 * collection is returned, allowing the caller to update application
 * state atomically.
 *
 * Files are decoded sequentially to avoid simultaneous file-reading
 * and decoding operations and to support meaningful per-file progress
 * reporting.
 *
 * @param {FileList | File[]} files - Selected or dropped schema files.
 * @param {boolean} replace - Whether to replace the entire schema
 *   collection using the first selected file as the main schema.
 * @param {string} mainName - Current main schema filename.
 * @param {string} mainContent - Current decoded main schema contents.
 * @param {Map<string, string>} additional - Current supplementary schemas.
 * @param {typeof readTextFile} [reader=readTextFile] - File-reading
 *   implementation. A custom reader may provide progress reporting
 *   and cancellation.
 * @returns {Promise<SchemaCollection>} Replacement or merged schema
 *   collection and character encodings of the newly loaded files.
 * @throws {Error} If no files are selected, filenames are invalid or
 *   ambiguous, resource limits are exceeded or a file cannot be decoded.
 */
export async function readSchemaFiles(
  files,
  replace,
  mainName,
  mainContent,
  additional,
  reader = readTextFile
) {
  // Normalize FileList and array inputs into a common collection.
  const selected = Array.from(files);

  if (!selected.length) {
    throw new Error('No schema files selected.');
  }

  // Reject an oversized selection before inspecting individual files.
  if (selected.length > MAX_SCHEMA_FILES) {
    throw new Error(
      `At most ${MAX_SCHEMA_FILES} XSD files are supported.`
    );
  }

  // Validate filenames before reading file contents. Local schema
  // references rely on unique and unambiguous bare filenames.
  const names = selected.map(file => {
    const name = normalizeSchemaName(file.name);

    // Accept the XSD extension independently of filename casing.
    if (!name.toLowerCase().endsWith('.xsd')) {
      throw new Error(`${name}: expected an .xsd file.`);
    }

    // Reject characters and patterns that may interfere with local
    // URI resolution, virtual filesystem paths or command-line arguments.
    if (/[\\/:?#%]/.test(name) || /(^|\s)-/.test(name)) {
      throw new Error(`${name}: unsupported schema filename.`);
    }

    return name;
  });

  // Duplicate filenames within a single selection are ambiguous
  // because supplementary schemas are indexed by filename.
  if (new Set(names).size !== names.length) {
    throw new Error(
      'The selected schema files must have distinct filenames.'
    );
  }

  // In merge mode, prevent a supplementary schema from replacing
  // the existing main schema.
  if (!replace && names.includes(mainName)) {
    throw new Error(`${mainName} is already the main schema.`);
  }

  // Calculate the number of distinct files in the resulting collection.
  //
  // Replacement mode counts all selected files.
  // Merge mode counts unique supplementary filenames and adds one
  // for the existing main schema.
  //
  // Replacing an existing supplementary schema does not increase
  // the total number of files.
  const count = replace
    ? names.length
    : new Set([...additional.keys(), ...names]).size + 1;

  if (count > MAX_SCHEMA_FILES) {
    throw new Error(
      `At most ${MAX_SCHEMA_FILES} XSD files are supported.`
    );
  }

  /**
   * Successfully decoded files, indexed by their normalized filenames.
   *
   * @type {[string, DecodedXml][]}
   */
  const entries = [];

  // Read and decode files sequentially rather than using Promise.all().
  // This avoids overlapping temporary byte buffers and decoding work.
  //
  // Do not modify the existing schema collection while loading files.
  // A failure or cancellation must leave the previous collection intact.
  for (const [index, file] of selected.entries()) {
    entries.push([
      names[index],
      await reader(file, MAX_XSD_BYTES)
    ]);
  }

  // Preserve the detected source encodings independently of the
  // decoded document contents.
  const encodings = new Map(
    entries.map(([name, decoded]) => [
      name,
      decoded.encoding
    ])
  );

  /**
   * Decoded schema contents indexed by their normalized filenames.
   *
   * @type {[string, string][]}
   */
  const contents = entries.map(([name, decoded]) => [
    name,
    decoded.text
  ]);

  if (replace) {
    // The first selected file becomes the main schema. All remaining
    // files form a new supplementary collection.
    const [[name, content], ...extras] = contents;

    return {
      mainName: name,
      mainContent: content,
      additional: new Map(extras),
      encodings
    };
  }

  // Preserve the existing main schema and merge supplementary files.
  // Newly loaded schemas replace existing entries with matching names.
  //
  // Construct a new Map rather than modifying the caller's collection.
  return {
    mainName,
    mainContent,
    additional: new Map([
      ...additional,
      ...contents
    ]),
    encodings
  };
}
