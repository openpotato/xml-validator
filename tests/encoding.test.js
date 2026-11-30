/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeXml, normalizeXmlEncoding } from '../src/encoding.js';

/**
 * Encodes a Unicode string as UTF-8 without a byte order mark.
 *
 * @param {string} text - Source text.
 * @returns {Uint8Array} UTF-8 encoded bytes.
 */
const utf8 = text => new TextEncoder().encode(text);

/**
 * Creates an XML test document with the specified encoding declaration.
 *
 * The default value contains characters from different Unicode ranges,
 * including a supplementary character represented by a surrogate pair
 * in JavaScript.
 *
 * This function creates Unicode text only. The actual byte encoding
 * is performed separately by the test.
 *
 * @param {string} encoding - Encoding name used in the XML declaration.
 * @param {string} [value='Jörg € 😀'] - Element content.
 * @returns {string} XML test document.
 */
const xml = (encoding, value = 'Jörg € 😀') =>
  `<?xml version="1.0" encoding="${encoding}"?><name>${value}</name>`;

/**
 * Encodes Unicode text as UTF-16 or UTF-32 using the specified byte order.
 *
 * An optional byte order mark is prepended to the encoded payload.
 * This helper generates test fixtures independently of the application's
 * decoding implementation.
 *
 * @param {string} text - Source text.
 * @param {number} width - Number of bytes per code unit (2 or 4).
 * @param {boolean} little - Whether to use little-endian byte order.
 * @param {number[]} [bom=[]] - Optional byte order mark.
 * @returns {Uint8Array} Encoded document bytes.
 */
function wide(text, width, little, bom = []) {
  // UTF-16 operates on code units, including surrogate pairs.
  // UTF-32 operates on complete Unicode code points.
  const values = width === 2
    ? text.split('').map(c => c.charCodeAt(0))
    : Array.from(text, c => c.codePointAt(0));

  // Allocate space for both the optional BOM and the encoded payload.
  const bytes = new Uint8Array(bom.length + values.length * width);
  bytes.set(bom);

  const view = new DataView(bytes.buffer);

  // DataView allows the byte order to be selected explicitly,
  // independently of the host system's native byte order.
  values.forEach((value, i) =>
    view[width === 2 ? 'setUint16' : 'setUint32'](
      bom.length + i * width,
      value,
      little
    )
  );

  return bytes;
}

test('decodes UTF-8 with or without a BOM and defaults to UTF-8', () => {
  const text = '<name>Jörg 😀</name>';

  // XML without explicit encoding information defaults to UTF-8.
  assert.deepEqual(
    decodeXml(utf8(text)),
    { text, encoding: 'utf-8' }
  );

  // A leading UTF-8 BOM must be recognized and removed from the text.
  assert.deepEqual(
    decodeXml(Uint8Array.from([
      0xef, 0xbb, 0xbf,
      ...utf8(text)
    ])),
    { text, encoding: 'utf-8' }
  );
});

// Generate equivalent tests for both Unicode encoding families and
// both byte orders instead of maintaining four separate test cases.
for (const width of [2, 4]) {
  for (const little of [true, false]) {
    const family = `UTF-${width * 8}`;
    const encoding = `${family}${little ? 'LE' : 'BE'}`;

    // UTF-16 and UTF-32 use different BOM lengths and byte sequences.
    const bom = width === 2
      ? (little ? [255, 254] : [254, 255])
      : (little ? [255, 254, 0, 0] : [0, 0, 254, 255]);

    test(`decodes ${encoding} with BOM or explicit endian declaration`, () => {
      // A generic UTF-16 or UTF-32 declaration relies on the BOM
      // to identify the actual byte order.
      const text = xml(family);

      assert.deepEqual(
        decodeXml(wide(text, width, little, bom)),
        { text, encoding: encoding.toLowerCase() }
      );

      // An explicit endian declaration allows the document to be
      // decoded without a BOM.
      const explicit = xml(encoding);

      assert.deepEqual(
        decodeXml(wide(explicit, width, little)),
        { text: explicit, encoding: encoding.toLowerCase() }
      );
    });
  }
}

test('decodes Latin-1 and Windows-1252 with distinct byte mappings', () => {
  // ISO-8859-1 maps byte 0x80 directly to Unicode U+0080.
  // It must not be interpreted using Windows-1252 semantics.
  const latin = xml('ISO-8859-1', 'Jörg \u0080');

  assert.deepEqual(
    decodeXml(Uint8Array.from(latin, c => c.charCodeAt(0))),
    { text: latin, encoding: 'iso-8859-1' }
  );

  // Windows-1252 maps the same byte to the euro sign (U+20AC).
  const win = xml('windows-1252', 'Jörg €');

  assert.deepEqual(
    decodeXml(
      Uint8Array.from(win, c => c === '€' ? 128 : c.charCodeAt(0))
    ),
    { text: win, encoding: 'windows-1252' }
  );
});

test('decodes Shift_JIS and ISO-8859-15 declarations', () => {
  /**
   * Creates the ASCII-compatible prefix of an encoded XML document.
   *
   * The non-ASCII element content is appended separately using
   * explicitly specified bytes.
   *
   * @param {string} encoding - XML encoding declaration.
   * @returns {Uint8Array} Encoded XML prefix.
   */
  const prefix = encoding =>
    utf8(`<?xml version="1.0" encoding="${encoding}"?><name>`);

  const suffix = utf8('</name>');

  // Shift_JIS represents the Hiragana character 'あ' using two bytes.
  assert.equal(
    decodeXml(Uint8Array.from([
      ...prefix('Shift_JIS'),
      0x82, 0xa0,
      ...suffix
    ])).text,
    xml('Shift_JIS', 'あ')
  );

  // ISO-8859-15 replaces the original Latin-1 currency sign
  // at byte 0xA4 with the euro sign.
  assert.equal(
    decodeXml(Uint8Array.from([
      ...prefix('ISO-8859-15'),
      0xa4,
      ...suffix
    ])).text,
    xml('ISO-8859-15', '€')
  );
});

test('rejects conflicting byte-order and encoding declarations', () => {
  // A UTF-8 BOM conflicts with a Latin-1 declaration.
  assert.throws(
    () => decodeXml(Uint8Array.from([
      239, 187, 191,
      ...utf8(xml('ISO-8859-1'))
    ])),
    /conflicts/
  );

  // A little-endian UTF-16 payload and BOM conflict with
  // an explicit big-endian declaration.
  assert.throws(
    () => decodeXml(wide(xml('UTF-16BE'), 2, true, [255, 254])),
    /conflicts/
  );

  // UTF-8 bytes cannot represent a UTF-16LE document merely
  // because its declaration specifies that encoding.
  assert.throws(
    () => decodeXml(utf8(xml('UTF-16LE'))),
    /conflicts/
  );

  // The application requires a BOM when a generic UTF-16
  // declaration does not explicitly identify the byte order.
  assert.throws(
    () => decodeXml(wide(xml('UTF-16'), 2, true)),
    /byte order mark/
  );
});

test('rejects unsupported encodings and invalid byte sequences', () => {
  // Unknown encoding labels must produce an explicit error
  // rather than silently falling back to UTF-8.
  assert.throws(
    () => decodeXml(utf8(xml('made-up-encoding'))),
    /Unsupported/
  );

  // 0xC3 must be followed by a valid UTF-8 continuation byte.
  // The following byte, 0x28, makes this sequence invalid.
  assert.throws(
    () => decodeXml(Uint8Array.from([60, 97, 62, 0xc3, 0x28])),
    /Invalid byte/
  );

  // Strict US-ASCII decoding must reject bytes above 0x7F.
  assert.throws(
    () => decodeXml(
      Uint8Array.from(xml('US-ASCII', 'é'), c => c.charCodeAt(0))
    ),
    /Invalid US-ASCII/
  );

  // A UTF-16 payload must contain complete two-byte code units.
  assert.throws(
    () => decodeXml(Uint8Array.from([255, 254, 60])),
    /Invalid byte/
  );

  // A UTF-32 payload must contain complete four-byte code units.
  assert.throws(
    () => decodeXml(Uint8Array.from([255, 254, 0, 0, 0])),
    /Truncated UTF-32/
  );

  // UTF-32 must not encode surrogate code points directly.
  // The payload below represents the invalid scalar value U+D800.
  assert.throws(
    () => decodeXml(Uint8Array.from([
      255, 254, 0, 0,
      0, 216, 0, 0
    ])),
    /Invalid UTF-32/
  );
});

test('normalizes only the declaration in a validation snapshot', () => {
  const source = `<?xml version='1.0' encoding='ISO-8859-1' standalone='yes'?>\n<name encoding="ISO-8859-1">Jörg</name>`;

  // Normalize only the XML declaration while preserving its quotation
  // style, standalone declaration and the remaining document contents.
  assert.equal(
    normalizeXmlEncoding(source),
    source.replace("encoding='ISO-8859-1'", "encoding='UTF-8'")
  );

  // An ordinary element attribute named encoding is not part
  // of the XML declaration and must remain unchanged.
  assert.equal(
    normalizeXmlEncoding('<name encoding="ISO-8859-1"/>'),
    '<name encoding="ISO-8859-1"/>'
  );

  // An XML stylesheet processing instruction must not be mistaken
  // for an XML declaration, despite its similar opening sequence.
  assert.equal(
    normalizeXmlEncoding('<?xml-stylesheet encoding="ISO-8859-1"?>'),
    '<?xml-stylesheet encoding="ISO-8859-1"?>'
  );
});
