// The names of the fields of the deletion form of the historical block, which the form and
// the action that reads it share: a plain module, so that the client component and the
// Server Action import the same names (IMP-33).

/** The reason chosen from the closed list of IMP-33. */
export const REASON_FIELD = 'reason';

/** The short precision that the reason `other` requires (IMP-33). */
export const DETAIL_FIELD = 'detail';
