// The text of a feed's body (syndication-xml.ts): its bytes decoded in the encoding that
// its byte order mark names, else the charset of its answer, else its XML declaration,
// else UTF-8, as appendix F of XML 1.0 and RFC 7303 §3 order them (TRV-17).

/** A body's text, and whether its bytes are text in their encoding. */
export type BodyText = Readonly<{ text: string; isText: boolean }>;

/** An encoding, and its byte order mark as ISO-8859-1 reads its bytes. */
type ByteOrderMark = readonly [label: string, mark: string];

// The XML declaration, which may name the encoding, sits at the very start of a body.
const DECLARATION_BYTES = 200;
// ISO-8859-1, in which every byte is a character: the decoder reads it as windows-1252.
const LATIN_1 = 'latin1';
const CHARSET = /charset\s*=\s*"?(?<label>[^";\s]+)/iu;
const XML_ENCODING = /^<\?xml[^>]+encoding\s*=\s*["'](?<label>[\w.:-]+)/u;
// XML's whitespace (XML 1.0 §2.3, S), which some servers write before the XML declaration.
const LEADING_XML_SPACE = /^[\t\n\r ]+/u;
// The marks that name an encoding at the start of a body (XML 1.0, appendix F), the bytes
// EF BB BF, FE FF and FF FE. The decoder of that encoding drops its mark from the text.
const BYTE_ORDER_MARKS: readonly ByteOrderMark[] = [
  ['utf8', '\u{EF}\u{BB}\u{BF}'],
  ['utf-16be', '\u{FE}\u{FF}'],
  ['utf-16le', '\u{FF}\u{FE}'],
];

/**
 * `text` without the XML whitespace it starts with, which some servers write before the
 * XML declaration: a no-break space, say, stays (TRV-17).
 */
export const withoutLeadingSpace = (text: string): string => text.replace(LEADING_XML_SPACE, '');

/** The encoding that the byte order mark at the start of `head` names, if it starts with one. */
const markedEncoding = (head: string): string | undefined =>
  BYTE_ORDER_MARKS.find(([, mark]) => head.startsWith(mark))?.[0];

/** The encoding that the XML declaration at the start of `head` names, if it names one. */
const declaredEncoding = (head: string): string | undefined =>
  XML_ENCODING.exec(withoutLeadingSpace(head))?.groups?.['label'];

/** `bytes` as text in the encoding that `label` names, each byte that is no text in it replaced, else in ISO-8859-1, which reads every byte. */
function leniently(bytes: Uint8Array, label: string | undefined): string {
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder(LATIN_1).decode(bytes);
  }
}

/**
 * The text of a body in the encoding that its byte order mark names, else in the charset
 * of its answer, else in that of its XML declaration, else in UTF-8, and whether its bytes
 * are text in that encoding (TRV-17, COL-41). A mark takes precedence over the charset and
 * the declaration (XML 1.0 appendix F, RFC 7303 §3), and a body in UTF-16 without a mark
 * names no encoding, as XML 1.0 §4.3.3 requires the mark of UTF-16. When the bytes are no
 * text in their encoding, or when the encoding is one that the decoder does not know, the
 * text is read in a decoding that cannot fail, in which a feed's start tag, written in
 * ASCII, can still be found.
 */
export function decoded(bytes: Uint8Array, contentType: string | null): BodyText {
  // The first bytes of the body, one character each.
  const head = new TextDecoder(LATIN_1).decode(bytes.subarray(0, DECLARATION_BYTES));
  const label =
    markedEncoding(head) ??
    CHARSET.exec(contentType ?? '')?.groups?.['label'] ??
    declaredEncoding(head);
  try {
    // Without a label, the decoder reads UTF-8, the encoding of an XML document that names none.
    return { text: new TextDecoder(label, { fatal: true }).decode(bytes), isText: true };
  } catch {
    return { text: leniently(bytes, label), isText: false };
  }
}
