// The names of the fields of the decision forms of the type sheet, which the forms and the
// Server Actions that read them share: a plain module, so that the client component and
// the actions import the same names (TAX-13, TAX-31, CL-TAX-11).

/** The reason of a decision: the closed-list reason of a rejection, or the typed reason of a withdrawal. */
export const REASON_FIELD = 'reason';

/** The optional comment of a rejection (TAX-13, CL-TAX-11). */
export const COMMENT_FIELD = 'comment';
