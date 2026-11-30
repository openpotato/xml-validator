/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * @typedef {Object} ValidationRequest
 * @property {string} xml - XML document source.
 * @property {string} xmlName - Original XML filename.
 * @property {string} schema - Main XSD schema source.
 * @property {string} schemaName - Main XSD schema filename.
 * @property {Map<string, string>} additional - Supplementary schemas by filename.
 */

/**
 * @typedef {Object} ValidationError
 * @property {string} [rawMessage] - Original validation engine message.
 * @property {string} [message] - Extracted diagnostic message.
 * @property {{fileName: string, lineNumber: number} | null} [loc] - Source location.
 */

/**
 * @typedef {'xml' | 'xsd' | 'external'} DiagnosticTarget
 * Identifies the editor or external source associated with a diagnostic.
 */

/**
 * @typedef {Object} Diagnostic
 * @property {DiagnosticTarget} target - Associated source.
 * @property {string} [file] - Displayed source filename.
 * @property {number} [line] - One-based line number, or zero if unavailable.
 * @property {number} [column] - One-based column number, or zero if unavailable.
 * @property {'error' | 'warning'} severity - Diagnostic severity.
 * @property {string} message - Human-readable diagnostic message.
 */

import { normalizeXmlEncoding } from './encoding.js';
import { MAX_XML_BYTES, MAX_XSD_BYTES } from './files.js';

// Keep the XML document separate from schema filenames in the virtual filesystem.
const XML_PATH = 'input/document.xml';

/**
 * Reject unsupported document constructs before invoking libxml2.
 * Comments, CDATA and processing instructions cannot introduce a DTD.
 * @param {string} text - Document source.
 * @param {string} file - Original filename.
 * @param {DiagnosticTarget} target - Diagnostic destination.
 * @returns {Diagnostic | null} Policy violation, if any.
 */
export function documentPolicyError(text, file, target) {
  const limit = target === 'xml' ? MAX_XML_BYTES : MAX_XSD_BYTES;
  const size = new TextEncoder().encode(text).byteLength;
  const message = !text.trim() ? 'The document is empty.'
    : size > limit ? `The document exceeds the ${limit / 1048576} MiB limit (decoded UTF-8 size: ${(size / 1048576).toFixed(2)} MiB).`
    : /<!DOCTYPE\b/i.test(text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g, ''))
      ? 'DOCTYPE declarations are not supported. Remove DTDs and external entities before validating.' : null;
  return message ? { severity: 'error', target, file, message } : null;
}

const XSD_NAMESPACE = 'http://www.w3.org/2001/XMLSchema';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';

/**
 * Resolves XML attribute references after syntax validation. XML normalizes
 * literal whitespace before expanding numeric and predefined references.
 * @param {string} value - Attribute content without quotes.
 * @returns {string} Parsed attribute value.
 */
function attributeValue(value) {
  return value.replace(/\r\n|[\r\n\t]/g, ' ').replace(/&#x([0-9a-fA-F]+);|&#([0-9]+);|&(amp|lt|gt|quot|apos);/g, (whole, hex, dec, entity) => {
    if (hex || dec) return String.fromCodePoint(parseInt(hex || dec, hex ? 16 : 10));
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[/** @type {'amp'|'lt'|'gt'|'quot'|'apos'} */ (entity)] || whole;
  });
}

/**
 * Checks local schema references in well-formed XML without DOMParser.
 * libxml2 has already parsed the entire document successfully; this scanner
 * only enforces application policy, and is not an alternative XML parser.
 * @param {string} source - Well-formed schema source.
 * @param {Map<string, string>} files - Available schema files.
 * @returns {string | null} First unsupported reference.
 */
export function schemaReferenceError(source, files) {
  // Match whole tags, respecting quotes; ignore comments, CDATA and PIs.
  const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/([^\s>]+)\s*>|<([^\s/!?<>]+)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/g;
  // Track namespace declarations in scope so foreign annotation elements
  // are not mistaken for XML Schema composition elements.
  /** @type {Map<string, string>[]} */
  const scopes = [new Map([['xml', XML_NAMESPACE]])];
  for (const tag of source.matchAll(tags)) {
    if (tag[1]) { if (scopes.length > 1) scopes.pop(); continue; }
    if (!tag[2]) continue;
    const attrs = [...tag[3].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
    const scope = new Map(scopes[scopes.length - 1]);
    for (const attr of attrs) {
      if (attr[1] === 'xmlns' || attr[1].startsWith('xmlns:')) {
        scope.set(attr[1] === 'xmlns' ? '' : attr[1].slice(6), attributeValue(attr[2] ?? attr[3]));
      }
    }
    const [prefix, local] = tag[2].includes(':') ? tag[2].split(':') : ['', tag[2]];
    const composition = scope.get(prefix) === XSD_NAMESPACE && ['include', 'import', 'redefine', 'override'].includes(local);
    for (const attr of attrs) {
      const name = attr[1];
      if (name === 'xml:base' || (name.includes(':') && name.split(':')[1] === 'base' && scope.get(name.split(':')[0]) === XML_NAMESPACE)) {
        return 'xml:base is not supported in local schema files.';
      }
      if (!composition || name !== 'schemaLocation') continue;
      const reference = attributeValue(attr[2] ?? attr[3]).trim();
      if (!reference || /[\\/:?#%]/.test(reference) || !files.has(reference)) {
        return `Schema reference "${reference}" must match a locally supplied XSD filename.`;
      }
    }
    if (!tag[3].endsWith('/')) scopes.push(scope);
  }
  return null;
}

/**
 * Creates syntax-only options for the same libxml2 engine used for XSDs.
 * @param {{fileName: string, contents: string}[]} files - Documents to parse.
 */
export function createSyntaxOptions(files) {
  return {
    xml: files.map(file => ({ ...file, contents: normalizeXmlEncoding(file.contents) })),
    initialMemoryPages: 1024,
    maxMemoryPages: 8192,
    modifyArguments: (/** @type {string[]} */ args) => ['--nonet', ...args]
  };
}

/**
 * Creates the same in-memory validation options for browser and Node engines.
 * @param {ValidationRequest} request - Document and schema collection.
 */
export function createValidationOptions(request) {
  return {
    xml: {
      fileName: XML_PATH,
      contents: normalizeXmlEncoding(request.xml)
    },
    schema: {
      fileName: `schemas/${request.schemaName}`,
      contents: normalizeXmlEncoding(request.schema)
    },

    // Place supplementary schemas alongside the main schema so that
    // relative schemaLocation references can be resolved locally.
    preload: [...request.additional].map(([name, contents]) => ({
      fileName: `schemas/${name}`,
      contents: normalizeXmlEncoding(contents)
    })),

    // WebAssembly memory pages are 64 KiB each.
    // Start with 64 MiB and permit growth up to 512 MiB.
    initialMemoryPages: 1024,
    maxMemoryPages: 8192,

    // Request that libxml2 prohibit network access during validation.
    modifyArguments: (/** @type {string[]} */ args) => ['--nonet', ...args]
  };
}

/**
 * Converts libxml2 validation errors into application diagnostics.
 *
 * Virtual filesystem paths are mapped back to the original filenames.
 * Diagnostics associated with the XML document or main schema can
 * be used to navigate directly to the corresponding editor location.
 *
 * Diagnostics associated with supplementary schemas or the validation
 * engine itself are marked as external because these sources do not
 * have dedicated editors.
 *
 * @param {ValidationError[] | undefined} errors - Validation engine diagnostics.
 * @param {ValidationRequest} request - Original validation request used
 *   to resolve filenames.
 * @param {DiagnosticTarget} [fallback='external'] - Default target for
 *   diagnostics without a recognized source location.
 * @returns {Diagnostic[]} Normalized, non-empty application diagnostics.
 */
export function mapDiagnostics(errors, request, fallback = 'external') {
  return (errors || []).map(/** @returns {Diagnostic} */ error => {
    const raw = error.rawMessage || error.message || '';

    // Some engine messages contain a source location only in their
    // raw text. Recognize the conventional filename:line:message format.
    const match = /^(.+?):(\d+):\s*(.*)$/.exec(raw);

    // Prefer structured location information when available.
    // Remove leading slashes to normalize virtual filesystem paths.
    const path = (error.loc?.fileName || match?.[1] || '').replace(/^\/+/, '');
    const name = path.split('/').pop() || '';

    let target = fallback;
    let file = fallback === 'xsd' ? request.schemaName : fallback === 'xml' ? request.xmlName : 'Validator';

    // Translate internal filesystem paths into user-visible filenames
    // and associate diagnostics with the appropriate editor.
    if (path === XML_PATH || path === 'document.xml') {
      target = 'xml';
      file = request.xmlName;
    } else if (name === request.schemaName) {
      target = 'xsd';
      file = name;
    } else if (request.additional.has(name)) {
      target = 'external';
      file = name;
    }

    const message = match?.[3] || error.message || raw;

    // The engine does not provide reliable column information.
    // Use zero to indicate that the column is unavailable.
    return {
      target,
      file,
      line: Number(error.loc?.lineNumber || match?.[2]) || 0,
      column: 0,
      severity: /\bwarning\s*:/i.test(message) ? 'warning' : 'error',
      message
    };
  }).filter(item => item.message.trim());
}
