/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateXML } from 'xmllint-wasm';
import { SAMPLE_XML, SAMPLE_XSD } from '../src/examples.js';
import { createValidationOptions, mapDiagnostics } from '../src/validator.js';

const request = { xml: SAMPLE_XML, xmlName: 'example.xml', schema: SAMPLE_XSD, schemaName: 'example.xsd', additional: new Map() };
const validate = overrides => validateXML(createValidationOptions({ ...request, ...overrides }));

test('validates the built-in example with libxml2', async () => {
  assert.equal((await validate()).valid, true);
});

test('rejects invalid decimal values and missing required elements', async () => {
  for (const xml of [SAMPLE_XML.replace('24.90', 'invalid'), SAMPLE_XML.replace('<title>Learning XML</title>', '')]) {
    const result = await validate({ xml });
    assert.equal(result.valid, false);
    assert.ok(mapDiagnostics(result.errors, request).some(item => item.target === 'xml'));
  }
});

test('rejects schemas that cannot be compiled', async () => {
  await assert.rejects(validate({ schema: SAMPLE_XSD.replace('xs:decimal', 'xs:unknownType') }), error => error.code === 5);
});

test('resolves a supplementary schema in the virtual filesystem', async () => {
  const schema = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:include schemaLocation="types.xsd"/><xs:element name="value" type="ValueType"/></xs:schema>';
  const types = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:simpleType name="ValueType"><xs:restriction base="xs:integer"/></xs:simpleType></xs:schema>';
  const additional = new Map([['types.xsd', types]]);
  assert.equal((await validate({ xml: '<value>42</value>', schema, additional })).valid, true);
  assert.equal((await validate({ xml: '<value>no</value>', schema, additional })).valid, false);
});

test('validates Unicode content from legacy-encoded XML and XSD declarations', async () => {
  const header = '<?xml version="1.0" encoding="ISO-8859-1"?>';
  const xml = `${header}<value>Jörg</value>`;
  const schema = `${header}<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:include schemaLocation="types.xsd"/><xs:element name="value" type="NameType"/></xs:schema>`;
  const types = `${header}<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:simpleType name="NameType"><xs:restriction base="xs:string"><xs:enumeration value="Jörg"/></xs:restriction></xs:simpleType></xs:schema>`;
  const additional = new Map([['types.xsd', types]]);
  assert.equal((await validate({ xml, schema, additional })).valid, true);
  assert.equal((await validate({ xml: xml.replace('Jörg', 'Jorg'), schema, additional })).valid, false);
});

test('checks XML syntax without a schema using libxml2', async () => {
  const { createSyntaxOptions } = await import('../src/validator.js');
  const options = contents => createSyntaxOptions([{ fileName: 'input/document.xml', contents }]);
  assert.equal((await validateXML(options('<root/>'))).valid, true);
  assert.equal((await validateXML(options('<root>'))).valid, false);
});

test('validates a representative XML document of approximately 20 MB', { timeout: 60000 }, async () => {
  const row = '<item>' + 'x'.repeat(240) + '</item>';
  const xml = '<root>' + row.repeat(80000) + '</root>';
  assert.ok(Buffer.byteLength(xml) >= 15 * 1048576);
  const schema = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="root"><xs:complexType><xs:sequence><xs:element name="item" type="xs:string" maxOccurs="unbounded"/></xs:sequence></xs:complexType></xs:element></xs:schema>';
  assert.equal((await validate({ xml, schema })).valid, true);
});

// The browser uses the pinned upstream worker protocol directly to support
// cancellation. Exercise the same message against the Node worker as well.
test('pinned worker protocol accepts syntax-only requests', { timeout: 30000 }, async () => {
  const { Worker } = await import('node:worker_threads');
  const { createRequire } = await import('node:module');
  const { dirname, join } = await import('node:path');
  const { engineMessage } = await import('../src/engine.js');
  const { createSyntaxOptions } = await import('../src/validator.js');
  const require = createRequire(import.meta.url);
  const worker = new Worker(join(dirname(require.resolve('xmllint-wasm/package.json')), 'xmllint-node.js'));
  try {
    const result = await new Promise((resolve, reject) => {
      worker.on('message', data => {
        if (data?.['xmllint-wasm'] === true) resolve(data);
      });
      worker.on('error', reject);
      worker.on('exit', code => reject(new Error(`Worker exited before reporting a result (${code}).`)));
      worker.postMessage(engineMessage(createSyntaxOptions([{ fileName: 'input/document.xml', contents: '<root/>' }])));
    });
    assert.equal(result.exitCode, 0);
  } finally {
    await worker.terminate();
  }
});
