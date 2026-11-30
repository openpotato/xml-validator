/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Represents an XML document decoded from its original byte representation.
 *
 * @typedef {Object} DecodedXml
 * @property {string} text - Decoded Unicode document text.
 * @property {string} encoding - Canonical name of the detected source encoding.
 */

/**
 * Represents a recognized XML encoding signature.
 *
 * @typedef {Object} EncodingSignature
 * @property {string} encoding - Canonical encoding name, including byte order.
 * @property {number} bom - Length of the byte order mark in bytes, or zero
 *   if the encoding was detected without a BOM.
 */

// Match the encoding pseudo-attribute of an XML declaration at the
// beginning of a document. Capture the preceding declaration text,
// quotation mark and encoding name separately so that the encoding
// can be replaced without modifying the remaining declaration.
//
// Processing instructions, comments and attributes elsewhere in the
// document must not be mistaken for an XML encoding declaration.
const DECLARATION = /^(<\?xml[\t\r\n ]+version[\t\r\n ]*=[\t\r\n ]*(?:"1\.[0-9]+"|'1\.[0-9]+')[\t\r\n ]+encoding[\t\r\n ]*=[\t\r\n ]*)(["'])([A-Za-z][A-Za-z0-9._-]*)\2(?=[\t\r\n ]|\?>)/;

/**
 * Extracts the encoding name from an XML declaration.
 *
 * The input may be either a fully decoded XML document or an
 * ASCII-compatible prefix containing its declaration.
 *
 * @param {string} text - XML document text or declaration prefix.
 * @returns {string | undefined} Declared encoding name, or undefined
 *   if no encoding declaration is present.
 */
function declaredEncoding(text) {
  return DECLARATION.exec(text)?.[3];
}

/**
 * Resolves an encoding label to its canonical decoder name.
 *
 * US-ASCII and ISO-8859-1 retain their original character mappings
 * rather than being mapped to Windows-1252 as required by the
 * WHATWG Encoding Standard for web compatibility.
 *
 * Other supported legacy encoding labels are resolved using the
 * native TextDecoder API.
 *
 * @param {string} label - Encoding name or recognized alias.
 * @returns {string} Canonical decoder name.
 * @throws {Error} If the encoding is not supported.
 */
function canonicalEncoding(label) {
  // XML encoding names are case-insensitive.
  const name = label.toLowerCase();

  // Preserve strict US-ASCII semantics for common historical aliases.
  if ([
    'ascii',
    'us-ascii',
    'iso646-us',
    'iso-ir-6',
    'ansi_x3.4-1968',
    'ansi_x3.4-1986',
    'cp367',
    'ibm367',
    'us',
    'csascii'
  ].includes(name)) {
    return 'us-ascii';
  }

  // Preserve the original ISO-8859-1 byte-to-code-point mapping.
  if ([
    'iso-8859-1',
    'iso_8859-1',
    'iso_8859-1:1987',
    'iso8859-1',
    'iso88591',
    'iso-ir-100',
    'latin1',
    'latin-1',
    'l1',
    'ibm819',
    'cp819',
    'csisolatin1'
  ].includes(name)) {
    return 'iso-8859-1';
  }

  // Preserve generic UTF-16 and UTF-32 declarations until the actual
  // byte order has been resolved. UTF-32 is decoded by this module
  // because it is not supported by the native TextDecoder API.
  if (['utf-16', 'utf-32', 'utf-32le', 'utf-32be'].includes(name)) {
    return name;
  }

  // Delegate alias resolution for other encodings to the browser.
  try {
    return new TextDecoder(name, { fatal: true }).encoding;
  } catch {
    throw new Error(`Unsupported XML encoding "${label}".`);
  }
}

/**
 * Decodes UTF-32 bytes into a JavaScript Unicode string.
 *
 * Each UTF-32 code unit occupies four bytes and must represent a valid
 * Unicode scalar value. Surrogate code points and values outside the
 * Unicode range are rejected.
 *
 * @param {Uint8Array} bytes - UTF-32 payload without its byte order mark.
 * @param {boolean} littleEndian - Whether the payload uses little-endian byte order.
 * @returns {string} Decoded Unicode text.
 * @throws {Error} If the payload contains truncated code units or
 *   invalid Unicode scalar values.
 */
function decodeUtf32(bytes, littleEndian) {
  // Every UTF-32 code unit must contain exactly four bytes.
  if (bytes.length % 4) {
    throw new Error('Truncated UTF-32 sequence.');
  }

  // Respect the byte offset of the supplied view, which may represent
  // a subsection of the original file after removing its BOM.
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength
  );

  const parts = [];

  for (let offset = 0; offset < bytes.length; offset += 4) {
    const value = view.getUint32(offset, littleEndian);

    // Unicode scalar values exclude UTF-16 surrogate code points
    // and values above U+10FFFF.
    if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
      throw new Error('Invalid UTF-32 code point.');
    }

    parts.push(String.fromCodePoint(value));
  }

  return parts.join('');
}

/**
 * Decodes a byte sequence using the specified canonical encoding.
 *
 * Invalid byte sequences are rejected rather than silently replaced
 * with Unicode replacement characters. Encodings requiring special
 * handling are decoded explicitly; all others use TextDecoder.
 *
 * This function performs character decoding only. XML syntax and
 * character validity are checked separately by the XML parser.
 *
 * @param {Uint8Array} bytes - Encoded payload without its byte order mark.
 * @param {string} encoding - Canonical encoding name.
 * @returns {string} Decoded Unicode text.
 * @throws {Error} If the payload contains an invalid byte sequence.
 */
function decodeBytes(bytes, encoding) {
  // UTF-32 is not supported by the native TextDecoder API.
  if (encoding === 'utf-32le' || encoding === 'utf-32be') {
    return decodeUtf32(bytes, encoding === 'utf-32le');
  }

  // WHATWG TextDecoder maps ASCII and ISO-8859-1 to Windows-1252.
  // XML needs their actual byte-to-code-point mappings instead.
  if (encoding === 'us-ascii' || encoding === 'iso-8859-1') {
    if (encoding === 'us-ascii' && bytes.some(byte => byte > 0x7f)) {
      throw new Error('Invalid US-ASCII byte.');
    }

    const parts = [];

    // Decode in bounded chunks to avoid exceeding the JavaScript
    // function argument limit when processing large files.
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      parts.push(
        String.fromCharCode(...bytes.subarray(offset, offset + 8192))
      );
    }

    return parts.join('');
  }

  // Use the WHATWG Windows-1252 mapping explicitly because some Node.js
  // builds decode its C1 range as Latin-1 instead of Windows-1252.
  //
  // This ensures consistent results between browser execution and
  // Node.js unit tests.
  if (encoding === 'windows-1252') {
    const c1 = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';

    const parts = [];

    for (let offset = 0; offset < bytes.length; offset += 8192) {
      // Windows-1252 differs from ISO-8859-1 in the byte range
      // 0x80–0x9F. All other bytes retain their direct mapping.
      parts.push(
        Array.from(
          bytes.subarray(offset, offset + 8192),
          byte => byte >= 0x80 && byte <= 0x9f
            ? c1[byte - 0x80]
            : String.fromCharCode(byte)
        ).join('')
      );
    }

    return parts.join('');
  }

  // Strict decoding prevents malformed byte sequences from being
  // silently converted into replacement characters.
  //
  // BOM handling is performed explicitly by decodeXml(), so the
  // decoder must not consume any additional leading BOM characters.
  try {
    return new TextDecoder(encoding, {
      fatal: true,
      ignoreBOM: true
    }).decode(bytes);
  } catch {
    throw new Error(`Invalid byte sequence for ${encoding}.`);
  }
}

/**
 * Detects an XML encoding and byte order from the original byte sequence.
 *
 * Detection is based on byte order marks and characteristic byte
 * patterns described in XML 1.0 Appendix F.
 *
 * UTF-32 signatures must be checked before UTF-16 signatures because
 * their byte order marks can share the same leading bytes.
 *
 * @param {Uint8Array} bytes - Original XML file contents.
 * @returns {EncodingSignature | null} Detected encoding and BOM length,
 *   or null if no recognized signature is present.
 * @throws {Error} If the byte sequence identifies an unsupported
 *   UCS-4 byte order or EBCDIC encoding.
 *
 * @see https://www.w3.org/TR/xml/#sec-guessing
 */
function signature(bytes) {
  /**
   * Checks whether the byte sequence begins with the specified prefix.
   *
   * @param {...number} prefix - Expected leading byte values.
   * @returns {boolean} Whether all prefix bytes match.
   */
  const starts = (...prefix) =>
    prefix.every((byte, index) => bytes[index] === byte);

  // UTF-32 byte order marks.
  if (starts(0, 0, 0xfe, 0xff)) {
    return { encoding: 'utf-32be', bom: 4 };
  }

  if (starts(0xff, 0xfe, 0, 0)) {
    return { encoding: 'utf-32le', bom: 4 };
  }

  // XML recognizes additional historical UCS-4 byte orders.
  // These uncommon byte arrangements are intentionally unsupported.
  if (
    starts(0, 0, 0xff, 0xfe) ||
    starts(0xfe, 0xff, 0, 0) ||
    starts(0, 0, 0x3c, 0) ||
    starts(0, 0x3c, 0, 0)
  ) {
    throw new Error('Unsupported unusual UCS-4 byte order.');
  }

  // UTF-8 byte order mark.
  if (starts(0xef, 0xbb, 0xbf)) {
    return { encoding: 'utf-8', bom: 3 };
  }

  // UTF-16 byte order marks.
  if (starts(0xfe, 0xff)) {
    return { encoding: 'utf-16be', bom: 2 };
  }

  if (starts(0xff, 0xfe)) {
    return { encoding: 'utf-16le', bom: 2 };
  }

  // UTF-32 without a BOM: recognize the encoded opening '<' character.
  if (starts(0, 0, 0, 0x3c)) {
    return { encoding: 'utf-32be', bom: 0 };
  }

  if (starts(0x3c, 0, 0, 0)) {
    return { encoding: 'utf-32le', bom: 0 };
  }

  // UTF-16 without a BOM: infer byte order from the opening character.
  if (starts(0, 0x3c)) {
    return { encoding: 'utf-16be', bom: 0 };
  }

  if (starts(0x3c, 0)) {
    return { encoding: 'utf-16le', bom: 0 };
  }

  // Recognize the characteristic EBCDIC representation of '<?xml'.
  // EBCDIC requires a decoder not provided by this application.
  if (starts(0x4c, 0x6f, 0xa7, 0x94)) {
    throw new Error('EBCDIC XML encodings are not supported.');
  }

  // No recognized signature: inspect the XML declaration separately.
  return null;
}

/**
 * Decodes an XML document or schema from its original byte representation.
 *
 * Encoding detection follows the principles described in XML 1.0
 * Appendix F:
 *
 * 1. Detect a byte order mark or characteristic byte signature.
 * 2. Inspect the encoding declaration.
 * 3. Check consistency between the declaration and detected byte order.
 * 4. Decode the document using the resolved encoding.
 *
 * ASCII-compatible documents without an encoding declaration default
 * to UTF-8. No heuristic charset guessing is performed.
 *
 * The original XML declaration is preserved in the returned text.
 * Only the leading byte order mark, if present, is removed.
 *
 * @param {Uint8Array} bytes - Original XML or XSD file contents.
 * @returns {DecodedXml} Decoded Unicode text and canonical source encoding.
 * @throws {Error} If the encoding is unsupported, the declaration
 *   conflicts with the detected encoding, required encoding information
 *   is missing or the document contains invalid byte sequences.
 *
 * @see https://www.w3.org/TR/xml/#sec-guessing
 * @see https://encoding.spec.whatwg.org/
 */
export function decodeXml(bytes) {
  const detected = signature(bytes);

  if (detected) {
    // The byte signature provides enough information to decode the
    // document before inspecting its XML declaration.
    const text = decodeBytes(
      bytes.subarray(detected.bom),
      detected.encoding
    );

    const label = declaredEncoding(text);

    if (label) {
      const declared = canonicalEncoding(label);

      // Generic UTF-16 and UTF-32 declarations are compatible with
      // their corresponding endian-specific encodings. Other encoding
      // declarations must match the detected encoding exactly.
      if (
        declared !== detected.encoding &&
        !(declared === 'utf-16' && detected.encoding.startsWith('utf-16')) &&
        !(declared === 'utf-32' && detected.encoding.startsWith('utf-32'))
      ) {
        throw new Error(
          `XML encoding declaration "${label}" conflicts with detected ${detected.encoding}.`
        );
      }
    }

    // Enforce the application's encoding policy for UTF-16 and UTF-32
    // documents without a byte order mark. Such documents must declare
    // their specific endian encoding explicitly.
    if (!detected.bom && !label) {
      throw new Error(
        `Missing encoding declaration for ${detected.encoding} without BOM.`
      );
    }

    if (!detected.bom && label?.toLowerCase() === 'utf-16') {
      throw new Error(
        'UTF-16 requires a byte order mark or an explicit endian encoding.'
      );
    }

    if (!detected.bom && label?.toLowerCase() === 'utf-32') {
      throw new Error(
        'UTF-32 requires a byte order mark or an explicit endian encoding.'
      );
    }

    return {
      text,
      encoding: detected.encoding
    };
  }

  // For ASCII-compatible encodings, the XML declaration itself uses
  // ASCII characters. Inspect only this prefix before selecting a
  // decoder for the complete document.
  //
  // Decoding the entire document as UTF-8 at this stage could reject
  // valid legacy-encoded characters or corrupt their representation.
  let label;

  if (
    bytes[0] === 0x3c &&
    bytes[1] === 0x3f &&
    bytes[2] === 0x78 &&
    bytes[3] === 0x6d &&
    bytes[4] === 0x6c
  ) {
    let end = 5;

    // Scan until the declaration terminator, a non-ASCII byte or
    // the end of the available input.
    while (
      end < bytes.length &&
      bytes[end] < 128 &&
      !(bytes[end] === 0x3f && bytes[end + 1] === 0x3e)
    ) {
      end++;
    }

    // Include the closing '?>' delimiter when it is available.
    label = declaredEncoding(
      decodeBytes(
        bytes.subarray(
          0,
          Math.min(
            end + (
              bytes[end] === 0x3f && bytes[end + 1] === 0x3e
                ? 2
                : 0
            ),
            bytes.length
          )
        ),
        'us-ascii'
      )
    );
  }

  // XML documents without encoding information default to UTF-8.
  const encoding = canonicalEncoding(label || 'utf-8');

  // An ASCII-compatible byte sequence cannot represent a UTF-16
  // or UTF-32 document. Reject contradictory encoding declarations.
  if (/^utf-(16|32)/.test(encoding)) {
    throw new Error(
      `XML encoding declaration "${label}" conflicts with the file byte order.`
    );
  }

  return {
    text: decodeBytes(bytes, encoding),
    encoding
  };
}

/**
 * Normalizes the encoding declaration of an XML validation snapshot
 * to UTF-8.
 *
 * JavaScript strings contain Unicode text. When xmllint-wasm transfers
 * these strings into its virtual filesystem, they are encoded as UTF-8.
 * Retaining a declaration for another encoding could therefore cause
 * libxml2 to interpret the resulting bytes incorrectly.
 *
 * Only the encoding name is replaced. The remaining declaration,
 * quotation style and document contents are preserved. Documents
 * without an encoding declaration remain unchanged.
 *
 * This function operates on the internal validation snapshot, not
 * the original editor contents.
 *
 * @param {string} text - Decoded XML or XSD document source.
 * @returns {string} Document source with its encoding declaration
 *   normalized to UTF-8, if present.
 */
export function normalizeXmlEncoding(text) {
  return text.replace(
    DECLARATION,
    (_match, prefix, quote) => `${prefix}${quote}UTF-8${quote}`
  );
}
