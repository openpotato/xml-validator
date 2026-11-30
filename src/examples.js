/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Built-in XML example representing a simple book catalog.
 *
 * The document demonstrates namespace-qualified elements, an identifier
 * attribute and a decimal value. It is valid against {@link SAMPLE_XSD}.
 *
 * @type {string}
 */
export const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="urn:example:catalog">
  <book id="bk-001">
    <title>Learning XML</title>
    <price>24.90</price>
  </book>
</catalog>`;

/**
 * Built-in XSD 1.0 schema defining the structure of a book catalog.
 *
 * The schema demonstrates target namespaces, qualified elements,
 * nested complex types, element sequences, occurrence constraints,
 * required attributes and built-in XML Schema data types.
 *
 * It is used to validate {@link SAMPLE_XML}.
 *
 * @type {string}
 */
export const SAMPLE_XSD = `<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"
           targetNamespace="urn:example:catalog"
           xmlns="urn:example:catalog"
           elementFormDefault="qualified">
  <xs:element name="catalog">
    <xs:complexType>
      <xs:sequence>
        <xs:element name="book" maxOccurs="unbounded">
          <xs:complexType>
            <xs:sequence>
              <xs:element name="title" type="xs:string"/>
              <xs:element name="price" type="xs:decimal"/>
            </xs:sequence>
            <xs:attribute name="id" type="xs:ID" use="required"/>
          </xs:complexType>
        </xs:element>
      </xs:sequence>
    </xs:complexType>
  </xs:element>
</xs:schema>`;
