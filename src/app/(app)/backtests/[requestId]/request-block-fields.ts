// The names of the fields of the forms of the request block, which the forms and the
// Server Actions that read them share: a plain module, so that the client component and
// the actions import the same names (IHM-27, BKT-14, BKT-15).

/** The start of the name of the box that takes a requested type out of the prompt, followed by its identifier. */
export const REMOVED_TYPE_FIELD_PREFIX = 'remove:';

/** The season whose end the periods of a reduction end on, empty to keep their ends (CL-BKT-09). */
export const SEASON_FIELD = 'season';

/** The optional reason of a cancellation (BKT-14). */
export const REASON_FIELD = 'reason';

/** The name of the box that takes the type `typeId` out of the prompt (BKT-15). */
export function removedTypeField(typeId: string): string {
  return `${REMOVED_TYPE_FIELD_PREFIX}${typeId}`;
}
