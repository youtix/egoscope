import { describe, expect, it } from 'vitest';

import {
  COVERS_MORE_FIELD,
  isCoveringMore,
  MAX_SPLIT_SHEETS,
  sentSheetPrefixes,
  SHEET_INDICES,
} from './split-fields';

/** A form that holds `entries`, each a name and its value. */
function formOf(...entries: readonly (readonly [string, string])[]): FormData {
  const formData = new FormData();
  for (const [name, value] of entries) {
    formData.append(name, value);
  }
  return formData;
}

describe('the fields of the split', () => {
  it('[TAX-29] offers ten sheets at most, indexed from 0', () => {
    expect(MAX_SPLIT_SHEETS).toBe(10);
    expect(SHEET_INDICES).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('[TAX-29] reads the sheets sent in the order of the form, an empty name included, each once', () => {
    const formData = formOf(
      ['sheet-2-name', 'Public feud with a teammate'],
      ['sheet-0-name', ''],
      ['sheet-0-name', 'Sent twice'],
      ['sheet-5-definition', 'A sheet without its name field'],
    );

    expect(sentSheetPrefixes(formData)).toStrictEqual(['sheet-2-', 'sheet-0-']);
  });

  it('[TAX-29] ignores a name beyond the sheets offered, and reads none from an empty form', () => {
    expect(
      sentSheetPrefixes(formOf(['sheet-9-name', 'The last one'], ['sheet-10-name', 'Beyond'])),
    ).toStrictEqual(['sheet-9-']);
    expect(sentSheetPrefixes(formOf())).toStrictEqual([]);
  });

  it('[CL-BKT-06] reads the one answer on the broadening from its box, unchecked when absent', () => {
    expect(isCoveringMore(formOf([COVERS_MORE_FIELD, 'on']))).toBe(true);
    expect(isCoveringMore(formOf([COVERS_MORE_FIELD, 'yes']))).toBe(false);
    expect(isCoveringMore(formOf())).toBe(false);
    expect(COVERS_MORE_FIELD).toBe('covers-more');
  });
});
