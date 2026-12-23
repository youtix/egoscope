// The sheet version of an event's qualification as the screens write it: the number alone
// when the sheet is its type's own, and the sheet's type besides when the qualification
// names another type's sheet, such as an absorbed one after a merge (CL-TAX-08).

import { formatCount, sentence } from '@/lib/wording';

/**
 * The label of version `versionNumber` of a sheet (TAX-23, CL-TAX-08): the number alone,
 * or "{version}, sheet of {type}" with `otherTypeName`, the name of the type whose sheet it
 * is, when that type is not the event's own.
 */
export function sheetVersionLabel(versionNumber: number, otherTypeName: string | null): string {
  const version = formatCount(versionNumber);
  return otherTypeName === null
    ? version
    : sentence('interface.versionOfSheet', { version, type: otherTypeName });
}
