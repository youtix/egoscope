// The text fields of a feed's items (syndication-xml.ts, fake.ts): without the control
// characters that XML refuses, trimmed and bounded (TRV-17).

/**
 * The longest text field of an item, in UTF-16 code units: 65,536. Nothing else bounds a
 * field but the body's byte bound, and the collection stores a title as the feed gives it
 * and runs the excerpt through its removal of markup, which keeps far fewer characters
 * (`collection.excerptMaxLength`, 1,000 at most), so that the bound cuts no excerpt short
 * and keeps a field's weight and the work it costs within reach (TRV-17).
 */
export const MAX_FIELD_CHARS = 65_536;

// The C0 control characters but the tab, the line feed and the carriage return: XML 1.0
// refuses them, and an XML 1.1 document may write them as references (`&#1;`). Both
// refuse U+0000, which only an item made by hand holds, and which Postgres refuses.
const CONTROL_CHARACTERS = /[^\P{Cc}\t\n\r\u{7F}-\u{9F}]/gu;
// The last code point that one UTF-16 code unit writes: a greater one takes a surrogate pair.
const LAST_SINGLE_UNIT = 0xff_ff;

/**
 * `text` without the C0 control characters, U+0000 included, but the tab, the line feed and
 * the carriage return: XML refuses them, though an XML 1.1 document may write them as
 * references, and an item's text fields never hold them (TRV-17).
 */
export const withoutControlCharacters = (text: string): string =>
  text.replaceAll(CONTROL_CHARACTERS, '');

/** `text` cut to `MAX_FIELD_CHARS`, at a code point: never between the two halves of a surrogate pair. */
function bounded(text: string): string {
  const lastKept = text.codePointAt(MAX_FIELD_CHARS - 1) ?? 0;
  return text.slice(0, lastKept > LAST_SINGLE_UNIT ? MAX_FIELD_CHARS - 1 : MAX_FIELD_CHARS);
}

/**
 * `text` as a text field of an item: without its control characters, trimmed and cut to
 * `MAX_FIELD_CHARS`, or null when nothing is left. Every text field that the reader gives
 * comes from here (TRV-17, COL-27).
 */
export function fieldText(text: string | null | undefined): string | null {
  const value = withoutControlCharacters(text ?? '').trim();
  return value === '' ? null : bounded(value);
}
