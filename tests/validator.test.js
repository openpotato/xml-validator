/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createValidationOptions, createSyntaxOptions, documentPolicyError, mapDiagnostics, schemaReferenceError } from '../src/validator.js';

const request = { xmlName: 'example.xml', schemaName: 'example.xsd', additional: new Map([['types.xsd', '']]) };
test('maps XML and schema diagnostics to their original filenames', () => {
  const result = mapDiagnostics([
    { loc: { fileName: 'input/document.xml', lineNumber: 4 }, message: 'invalid value' },
    { rawMessage: 'schemas/example.xsd:2: invalid type' },
    { rawMessage: 'schemas/types.xsd:3: warning: missing definition' }
  ], request);
  assert.deepEqual(result.map(({ target, file, line, severity }) => ({ target, file, line, severity })), [
    { target: 'xml', file: 'example.xml', line: 4, severity: 'error' },
    { target: 'xsd', file: 'example.xsd', line: 2, severity: 'error' },
    { target: 'external', file: 'types.xsd', line: 3, severity: 'warning' }
  ]);
});


test('normalizes all validation inputs without changing the original request', () => {
  const original = '<?xml version="1.0" encoding="ISO-8859-1"?><name>Jörg</name>';
  const request = { xml: original, xmlName: 'test.xml', schemaName: 'main.xsd', schema: original, additional: new Map([['types.xsd', original]]) };
  const options = createValidationOptions(request);
  const expected = original.replace('ISO-8859-1', 'UTF-8');
  assert.equal(options.xml.contents, expected);
  assert.equal(options.schema.contents, expected);
  assert.equal(options.preload[0].contents, expected);
  assert.equal(request.xml, original);
  assert.equal(request.schema, original);
  assert.equal(request.additional.get('types.xsd'), original);
});

// The worker uses libxml2 for syntax and these pure checks for local policy.
test('rejects DTDs without mistaking quoted or commented text for declarations', () => {
  assert.match(documentPolicyError('<!DOCTYPE a><a/>', 'a.xml', 'xml').message, /DOCTYPE/);
  assert.equal(documentPolicyError('<a><!-- <!DOCTYPE a> --><![CDATA[<!DOCTYPE a>]]></a>', 'a.xml', 'xml'), null);
  assert.equal(documentPolicyError('<?p <!DOCTYPE a>?><a/>', 'a.xml', 'xml'), null);
  assert.match(documentPolicyError('', 'a.xml', 'xml').message, /empty/);
});

test('checks namespaced local schema references and rejects remote or base URI overrides', () => {
  const ns = 'http://www.w3.org/2001/XMLSchema';
  const files = new Map([['types.xsd', '']]);
  const wrap = inner => `<schema xmlns="${ns}">${inner}</schema>`;
  assert.equal(schemaReferenceError(wrap('<include schemaLocation="types.xsd"/>'), files), null);
  assert.equal(schemaReferenceError(wrap('<include schemaLocation="types&#46;xsd"/>'), files), null);
  assert.equal(schemaReferenceError(wrap('<include xmlns="urn:other" schemaLocation="https://example.com/"/>'), files), null);
  assert.match(schemaReferenceError(wrap('<include schemaLocation="https&#58;//example.com/types.xsd"/>'), files), /locally supplied/);
  assert.match(schemaReferenceError(wrap('<include schemaLocation="missing.xsd"/>'), files), /locally supplied/);
  assert.match(schemaReferenceError(wrap('<annotation xml:base="https://example.com/"/>'), files), /xml:base/);
  assert.match(schemaReferenceError(`<s:schema xmlns:s="${ns}"><s:include schemaLocation="../types.xsd"/></s:schema>`, files), /locally supplied/);
  assert.equal(schemaReferenceError(wrap('<!-- <include schemaLocation="remote.xsd"/> -->'), files), null);
});

test('syntax-only options normalize encoding and disable network access', () => {
  const options = createSyntaxOptions([{ fileName: 'input/document.xml', contents: '<?xml version="1.0" encoding="UTF-16"?><a/>' }]);
  assert.match(options.xml[0].contents, /encoding="UTF-8"/);
  assert.deepEqual(options.modifyArguments(['--noout']), ['--nonet', '--noout']);
  assert.equal(options.maxMemoryPages, 8192);
});
