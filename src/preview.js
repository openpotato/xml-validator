/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Represents a bounded excerpt from a document's source text.
 *
 * @typedef {Object} SourceExcerpt
 * @property {string} text - Visible source text.
 * @property {number} firstLine - One-based line number at which the excerpt starts.
 * @property {boolean} truncated - Whether additional source text follows the excerpt.
 */

/**
 * Threshold above which documents are initially displayed as
 * read-only previews instead of fully editable text.
 *
 * The application compares both the original file size in bytes
 * and the decoded document length against this threshold.
 *
 * This avoids expensive textarea rendering for large documents.
 *
 * @type {number}
 */
export const PREVIEW_THRESHOLD = 2 * 1024 * 1024;

/**
 * Maximum length of a document preview or diagnostic source excerpt,
 * measured in UTF-16 code units.
 *
 * This limit applies only to the displayed text. Validation always
 * operates on the complete document.
 *
 * @type {number}
 */
export const PREVIEW_LENGTH = 32 * 1024;

/**
 * Formats a read-only document preview with an optional omission notice.
 *
 * The notice indicates that additional source content exists beyond
 * the visible preview. It is intended exclusively for presentation
 * and must never become part of the document passed to the validator.
 *
 * Complete previews are returned unchanged.
 *
 * @param {string} text - Visible source text.
 * @param {boolean} truncated - Whether additional source content
 *   follows the preview.
 * @returns {string} Formatted preview with an omission notice when needed.
 */
export function formatPreview(text, truncated) {
  return truncated
    ? `${text}\n\n[Remaining content omitted from preview.]`
    : text;
}

/**
 * Formats a byte count using human-readable binary size units.
 *
 * Sizes are expressed in bytes, kibibytes (KiB) or mebibytes (MiB),
 * depending on their magnitude. Binary units are based on powers
 * of 1024 rather than powers of 1000.
 *
 * The formatted value is used in document metadata alongside the
 * filename and detected character encoding.
 *
 * @param {number} bytes - File or document size in bytes.
 * @returns {string} Formatted size with the appropriate binary unit.
 */
export function formatSize(bytes) {
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(2)} MiB`
    : bytes >= 1024
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${bytes} B`;
}

/**
 * Extracts a bounded source excerpt starting at a requested diagnostic line.
 *
 * The excerpt contains the requested line and up to six following
 * lines, subject to the maximum preview length.
 *
 * Line navigation is performed by scanning newline sequences directly
 * rather than splitting the entire document into an array of lines.
 * This reduces temporary memory allocations when processing large
 * XML documents and schemas.
 *
 * Windows (CRLF), Unix (LF) and legacy Macintosh (CR) line endings
 * are supported.
 *
 * If the requested line does not exist, an empty excerpt is returned.
 *
 * @param {string} text - Complete decoded XML or XSD document.
 * @param {number} line - Requested one-based diagnostic line number.
 * @returns {SourceExcerpt} Bounded source excerpt with its starting
 *   line number and trailing content indication.
 */
export function sourceExcerpt(text, line) {
  // Clamp line numbers below the beginning of the document.
  const firstLine = Math.max(1, line);

  let offset = 0;

  // Recognize CRLF as a single line ending while also supporting
  // standalone CR and LF characters.
  const breaks = /\r\n|[\r\n]/g;

  // Locate the requested line without allocating an array containing
  // every line of the document.
  for (let n = 1; n < firstLine; n++) {
    if (!breaks.exec(text)) {
      return {
        text: '',
        firstLine,
        truncated: false
      };
    }

    offset = breaks.lastIndex;
  }

  // Start directly at the requested line so a very long preceding
  // line cannot consume the available preview budget.
  //
  // Bound the excerpt before searching for its ending position.
  // This also limits processing when the requested line itself
  // exceeds the maximum preview length.
  const excerpt = text.slice(offset, offset + PREVIEW_LENGTH);

  const following = /\r\n|[\r\n]/g;

  // Include the requested line and up to six following lines,
  // provided they fit within the preview budget.
  for (let n = 0; n < 7; n++) {
    if (!following.exec(excerpt)) {
      return {
        text: excerpt,
        firstLine,
        truncated: offset + excerpt.length < text.length
      };
    }
  }

  // End the excerpt after the seventh line. Compare its ending
  // position with the complete document length to determine whether
  // a trailing omission notice is required.
  return {
    text: excerpt.slice(0, following.lastIndex),
    firstLine,
    truncated: offset + following.lastIndex < text.length
  };
}
