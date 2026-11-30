/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Converts a one-based line and column number to a zero-based character
 * offset suitable for textarea selection and caret positioning.
 *
 * Missing or invalid positions default to the beginning of the document
 * or line. Positions outside the source boundaries are clamped.
 *
 * @param {string} source - Complete document source.
 * @param {number} line - One-based line number.
 * @param {number} column - One-based column number.
 * @returns {number} Zero-based character offset in UTF-16 code units.
 */
export function textOffset(source, line, column) {
  const parts = String(source).split('\n');

  // Keep the requested line within the document boundaries.
  const safeLine = Math.max(1, Math.min(Number(line) || 1, parts.length));
  const safeColumn = Math.max(1, Number(column) || 1);

  let offset = 0;

  // Include the newline character after each preceding line.
  for (let i = 0; i < safeLine - 1; i++) offset += parts[i].length + 1;

  // Prevent the requested column from extending beyond the selected line.
  return offset + Math.min(safeColumn - 1, parts[safeLine - 1].length);
}
