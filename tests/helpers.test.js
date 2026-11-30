/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textOffset } from '../src/helpers.js';
import { normalizeSchemaName } from '../src/files.js';
import { SAMPLE_XML, SAMPLE_XSD } from '../src/examples.js';

test('text offset navigates to the correct line and clamps overflow', () => {
  // Convert one-based diagnostic positions to zero-based textarea
  // offsets, including the newline characters between lines.
  assert.equal(textOffset('one\ntwo\nthree', 2, 2), 5);

  // Positions beyond the document boundaries must be clamped
  // to the end of the document.
  assert.equal(textOffset('one\ntwo\nthree', 50, 50), 13);

  // The first line and column correspond to the beginning of the text.
  assert.equal(textOffset('one\ntwo\nthree', 1, 1), 0);
});

test('schema filenames are bare names, even for directory inputs', () => {
  // Local schema dependencies are indexed by bare filenames.
  // Normalize both Windows and Unix directory separators.
  assert.equal(
    normalizeSchemaName('schemas\\imports\\types.xsd'),
    'types.xsd'
  );

  assert.equal(
    normalizeSchemaName('schemas/types.xsd'),
    'types.xsd'
  );
});

test('example XML and XSD are complete documents', () => {
  // Perform basic structural checks on the built-in example documents.
  // Actual XML Schema validation is covered by the engine integration tests.
  assert.match(SAMPLE_XML, /<catalog[^>]*>/);
  assert.match(SAMPLE_XSD, /<xs:schema[^>]*>/);
});
