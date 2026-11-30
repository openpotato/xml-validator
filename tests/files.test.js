/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSchemaFiles, readTextFile, MAX_SCHEMA_FILES } from '../src/files.js';

const schema = (name, content = '<schema/>') => new File([content], name);

test('loads a main schema and its supplementary files', async () => {
  const result = await readSchemaFiles([schema('main.xsd'), schema('types.xsd')], true, '', '', new Map());
  assert.equal(result.mainName, 'main.xsd');
  assert.deepEqual([...result.additional.keys()], ['types.xsd']);
});

test('allows replacement of a supplementary schema at the file count limit', async () => {
  const existing = new Map(Array.from({ length: MAX_SCHEMA_FILES - 1 }, (_, i) => [`type${i}.xsd`, 'old']));
  const result = await readSchemaFiles([schema('type0.xsd', 'new')], false, 'main.xsd', 'main', existing);
  assert.equal(result.additional.size, MAX_SCHEMA_FILES - 1);
  assert.equal(result.additional.get('type0.xsd'), 'new');
  assert.equal(existing.get('type0.xsd'), 'old');
  await assert.rejects(readSchemaFiles([schema('extra.xsd')], false, 'main.xsd', 'main', existing), /At most/);
});

test('rejects duplicate, invalid and main-schema filenames', async () => {
  const read = files => readSchemaFiles(files, false, 'main.xsd', '', new Map());
  await assert.rejects(read([schema('a.xsd'), schema('a.xsd')]), /distinct/);
  await assert.rejects(read([schema('main.xsd')]), /already the main/);
  await assert.rejects(read([schema('a.xml')]), /expected an/);
  await assert.rejects(read([schema('a?.xsd')]), /unsupported/);
});

test('rejects files larger than the byte limit', async () => {
  await assert.rejects(readTextFile(new File(['ä'], 'test.xml'), 1), /file limit/);
});

test('loads non-UTF-8 XML and reports its detected encoding', async () => {
  const text = '<?xml version="1.0" encoding="ISO-8859-1"?><name>Jörg</name>';
  const file = new File([Uint8Array.from(text, c => c.charCodeAt(0))], 'names.xml');
  assert.deepEqual(await readTextFile(file, 1024), { text, encoding: 'iso-8859-1' });
});

test('tracks encodings of main and supplementary schemas', async () => {
  const text = '<?xml version="1.0" encoding="ISO-8859-1"?><schema><!-- Größe --></schema>';
  const legacy = new File([Uint8Array.from(text, c => c.charCodeAt(0))], 'types.xsd');
  const result = await readSchemaFiles([schema('main.xsd'), legacy], true, '', '', new Map());
  assert.equal(result.additional.get('types.xsd'), text);
  assert.deepEqual([...result.encodings], [['main.xsd', 'utf-8'], ['types.xsd', 'iso-8859-1']]);
});
