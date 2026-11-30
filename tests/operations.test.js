/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineMessage } from '../src/engine.js';
import { createSyntaxOptions, createValidationOptions } from '../src/validator.js';
import { formatPreview, formatSize, PREVIEW_LENGTH, sourceExcerpt } from '../src/preview.js';
import { startOperation } from '../src/operations.js';

// Check the protocol against xmllint-wasm 5.3.0's worker entry point.
test('builds syntax-only and schema engine messages with bounded memory', () => {
  const syntax = engineMessage(createSyntaxOptions([{ fileName: 'input/document.xml', contents: '<a/>' }]));
  assert.deepEqual(syntax.args, ['--nonet', '--noout', 'input/document.xml']);
  assert.equal(syntax['xmllint-wasm'], true);
  assert.equal(syntax.initialMemory, 1024);
  assert.equal(syntax.maxMemory, 8192);
  const schema = engineMessage(createValidationOptions({ xml: '<a/>', xmlName: 'a.xml', schema: '<schema/>', schemaName: 'main.xsd', additional: new Map([['types.xsd', '<schema/>']]) }));
  assert.deepEqual(schema.args, ['--nonet', '--schema', 'schemas/main.xsd', '--noout', 'input/document.xml']);
  assert.deepEqual(schema.inputFiles.map(file => file.fileName), ['input/document.xml', 'schemas/main.xsd', 'schemas/types.xsd']);
});

test('formats file sizes and bounds excerpts even on very long lines', () => {
  assert.equal(formatSize(18 * 1048576), '18.00 MiB');
  assert.equal(sourceExcerpt('first\nsecond\nthird', 2).text, 'second\nthird');
  assert.equal(sourceExcerpt('first\rsecond\rthird', 2).text, 'second\rthird');
  assert.equal(sourceExcerpt('first\r\nsecond\r\nthird', 2).text, 'second\r\nthird');
  assert.equal(sourceExcerpt('x'.repeat(PREVIEW_LENGTH * 2) + '\nerror', 2).text, 'error');
  assert.equal(sourceExcerpt('x'.repeat(PREVIEW_LENGTH * 2), 1).text.length, PREVIEW_LENGTH);
});

test('cancellation discards obsolete results and terminates the owned worker', async () => {
  const oldWorker = globalThis.Worker;
  const oldWindow = globalThis.window;
  let instance;
  class FakeWorker {
    constructor() { instance = this; this.terminated = false; }
    postMessage(message) { this.lastMessage = message; }
    terminate() { this.terminated = true; }
  }
  globalThis.Worker = FakeWorker;
  globalThis.window = { setTimeout };
  try {
    const seen = [];
    const operation = startOperation({ type: 'validate' }, (...args) => seen.push(args));
    instance.onmessage({ data: { type: 'progress', message: 'Reading', progress: 10 } });
    assert.deepEqual(seen, [['Reading', 10]]);
    operation.cancel();
    assert.equal(instance.lastMessage.type, 'cancel');
    instance.onmessage({ data: { type: 'result', result: 'obsolete' } });
    instance.onmessage({ data: { type: 'cancelled' } });
    await assert.rejects(operation.promise, { name: 'AbortError' });
    assert.equal(instance.terminated, true);
  } finally {
    globalThis.Worker = oldWorker;
    globalThis.window = oldWindow;
  }
});

test('cancellation fallback terminates a busy processing worker', async () => {
  const oldWorker = globalThis.Worker;
  const oldWindow = globalThis.window;
  let instance;
  globalThis.Worker = class {
    constructor() { instance = this; }
    postMessage() {}
    terminate() { this.terminated = true; }
  };
  globalThis.window = { setTimeout };
  try {
    const operation = startOperation({ type: 'openXml' }, () => {});
    operation.cancel();
    await assert.rejects(operation.promise, { name: 'AbortError' });
    assert.equal(instance.terminated, true);
  } finally {
    globalThis.Worker = oldWorker;
    globalThis.window = oldWindow;
  }
});

test('engine cancellation terminates the actual validation worker', async () => {
  const { runEngine } = await import('../src/engine.js');
  const oldWorker = globalThis.Worker;
  let instance;
  globalThis.Worker = class {
    constructor(url) { instance = this; this.url = url; }
    postMessage(data) { this.data = data; }
    terminate() { this.terminated = true; }
  };
  try {
    const engine = runEngine('https://example.test/xml-validator/', createSyntaxOptions([{ fileName: 'input/document.xml', contents: '<a/>' }]));
    assert.equal(instance.url.href, 'https://example.test/xml-validator/vendor/xmllint-wasm/xmllint-browser.mjs');
    assert.deepEqual(instance.data.args, ['--nonet', '--noout', 'input/document.xml']);
    engine.cancel();
    await assert.rejects(engine.promise, { name: 'AbortError' });
    assert.equal(instance.terminated, true);
  } finally {
    globalThis.Worker = oldWorker;
  }
});


test('adds an omission notice only when trailing preview content is hidden', () => {
  assert.equal(formatPreview('<root>', true), '<root>\n\n[Remaining content omitted from preview.]');
  assert.equal(formatPreview('<root/>', false), '<root/>');
  assert.equal(sourceExcerpt('first\nsecond', 2).truncated, false);
  assert.equal(sourceExcerpt('x'.repeat(PREVIEW_LENGTH + 1), 1).truncated, true);
  assert.equal(sourceExcerpt('line\n'.repeat(10), 1).truncated, true);
});
