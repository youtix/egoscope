// The names of the fields of the request form of the backtest block, which the form and the
// action that reads it share: a plain module, so that the client component and the Server
// Action import the same names (BKT-01).

/** The choice of a profiled player's request: "Fill gaps" or "Redo" (BKT-01, BKT-09). */
export const KIND_FIELD = 'kind';

/** The value of "Fill gaps", the default choice, a supplementary request. */
export const FILL_GAPS = 'supplement';

/** The value of "Redo", a full redo. */
export const REDO = 'full_redo';
