// The names and the values of the fields of the review forms of the events to review, which
// the forms and the action that reads them share: a plain module, so that the client
// component and the Server Action import the same names (TAX-25, TAX-29).

/** The owner's choice for the event: one of `REVIEW_CHOICES`. */
export const CHOICE_FIELD = 'choice';

/** The type that the event goes to, for a reassignment or a distribution. */
export const TARGET_FIELD = 'target';

/**
 * The choices that a review form sends, in the glossary's values: the three of a
 * requalification (`RequalificationChoice`, TAX-25) and the two of a distribution (TAX-29).
 */
export const REVIEW_CHOICES = {
  conforms: 'conforms',
  reassigned: 'reassigned',
  nonConforming: 'non_conforming',
  distributed: 'distributed',
  fitsNone: 'fits_none',
} as const;

/** A choice that a review form sends. */
export type ReviewChoiceValue = (typeof REVIEW_CHOICES)[keyof typeof REVIEW_CHOICES];
