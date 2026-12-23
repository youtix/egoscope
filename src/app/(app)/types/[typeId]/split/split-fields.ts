// The names of the fields that are the split's own, beside those of each sheet that the
// shared parts give (`sheetFieldNames(sheetPrefix(index))`), and their reading from the form
// that schema.ts parses. The server renders every sheet's fields (split-read.tsx), since the
// client form cannot import the shared parts, whose module also holds server code; the form
// shows and hides them.

import { sheetFieldNames, sheetPrefix } from '@/lib/screen-parts';

/** The name of the one question on the broadening, a box checked when the new types cover more (CL-BKT-06). */
export const COVERS_MORE_FIELD = 'covers-more';

/**
 * The most sheets that the form offers, each rendered ahead by the server: a split into
 * more than ten types is no split of one category, and the form says so on its button.
 */
export const MAX_SPLIT_SHEETS = 10;

/** The index of every sheet that the form offers, each the suffix of its field names. */
export const SHEET_INDICES: readonly number[] = Array.from(
  { length: MAX_SPLIT_SHEETS },
  (_, index) => index,
);

// What a checked box sends.
const CHECKED = 'on';

// The prefix of each sheet that the form offers, by the name of its name field.
const PREFIX_BY_NAME_FIELD = new Map(
  SHEET_INDICES.map((index) => [sheetFieldNames(sheetPrefix(index)).name, sheetPrefix(index)]),
);

/**
 * The prefixes of the sheets that the form sent, in the order of the form, which is the
 * order of the screen: each sheet whose name field the form holds, sent even when left
 * empty; a sheet removed from the screen leaves a gap that ends nothing, and a name beyond
 * the sheets offered is ignored (TAX-29).
 */
export function sentSheetPrefixes(formData: FormData): readonly string[] {
  const sent = new Set<string>();
  for (const name of formData.keys()) {
    const prefix = PREFIX_BY_NAME_FIELD.get(name);
    if (prefix !== undefined) {
      sent.add(prefix);
    }
  }
  return [...sent];
}

/** Whether the owner answered that the new types together cover more than the original (TAX-24, CL-BKT-06). */
export function isCoveringMore(formData: FormData): boolean {
  return formData.get(COVERS_MORE_FIELD) === CHECKED;
}
