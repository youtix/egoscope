// The longest texts of a feed item that collection stores, in UTF-8 bytes (COL-06, COL-18,
// COL-28, COL-30, CL-COL-01, CL-COL-25). Postgres refuses a btree index row over 2,704 bytes,
// which holds its header, the length of each long text and its other columns, and a feed
// decides the texts of three indexes:
//
//   articles_link_uq           link                                  2,692 bytes at most
//   article_sightings_item_uq  press_source_id, feed_item_id         2,688 bytes at most
//   articles_title_dedup_idx   outlet_name, title_key, an instant    2,677 bytes for the two
//
// The index holds a long text compressed when it compresses, so only one that does not is sure
// to meet these limits. A text over its bound says nothing, and is never cut: two articles cut
// at the same place would become one.
import { cleanLink } from '@/lib/stats-engine';

const MAX_LINK_BYTES = 2600;
const MAX_IDENTIFIER_BYTES = 2600;
const MAX_OUTLET_BYTES = 600;
// 500 characters, the longest title kept, of 4 bytes each.
const MAX_TITLE_KEY_BYTES = 2000;

const isWithin = (text: string, maxBytes: number): boolean => Buffer.byteLength(text) <= maxBytes;

/** A text that its index holds, or none: a missing text stays missing. */
const textWithin = (text: string | null, maxBytes: number): string | null =>
  text !== null && isWithin(text, maxBytes) ? text : null;

/**
 * Whether an item's link, as published, can be stored: cleaned of the ad-tracking parameters,
 * the form that is stored (COL-28), it takes 2,600 bytes at most. An item whose link does not
 * fit has no usable link, and is incomplete (COL-18).
 */
export function isStorableLink(link: string): boolean {
  return isWithin(cleanLink(link), MAX_LINK_BYTES);
}

/**
 * A feed item's identifier as it is stored and compared: null over 2,600 bytes, so that the
 * item is one without an identifier (COL-30, CL-COL-01).
 */
export function storableIdentifier(identifier: string | null): string | null {
  return textWithin(identifier, MAX_IDENTIFIER_BYTES);
}

/**
 * The origin outlet that a feed names, as it is stored and compared: null over 600 bytes, so
 * that the feed is taken as naming none and the outlet is the source's name (COL-06, COL-30).
 */
export function storableOutlet(outlet: string | null): string | null {
  return textWithin(outlet, MAX_OUTLET_BYTES);
}

/**
 * A title key as it is stored and compared: empty over 2,000 bytes, so that the item is never
 * a duplicate by its title (COL-30, CL-COL-25).
 */
export function storableTitleKey(key: string): string {
  return isWithin(key, MAX_TITLE_KEY_BYTES) ? key : '';
}
