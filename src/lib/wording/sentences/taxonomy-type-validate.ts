/**
 * The fixed sentences of 02 Event taxonomy in English (glossary section 7) that only the
 * validation screen reads, by name, in commented groups, each naming the requirements it
 * serves. They are read under the keys of taxonomy.ts (`taxonomy.<name>`), beside the
 * sentences of the other type screens.
 */
export const taxonomyTypeValidateSentences = {
  // The validation of a proposal, /types/[typeId]/validate (TAX-01, TAX-12, TAX-19, CL-IHM-18,
  // CL-IHM-19): the missing elements of its sheet, {elements} being their labels, the title
  // of the sheet under validation, a type gone or no longer a proposal, {status} being the
  // label of its status, the title of a refusal and a server that cannot answer
  validationSheetIncomplete:
    'This proposal cannot be validated until its sheet is complete. Missing: {elements}. Edit the type sheet to fill them in.',
  validationSheetTitle: 'Sheet to validate',
  validationTypeGone: 'This type no longer exists: open the types list to find those left.',
  validationNotProposed:
    'This type is no longer a proposal, so it cannot be validated here. Its status: {status}.',
  validationRefused: 'The type was not validated',
  validationUnavailable: 'The type could not be validated right now: try again in a few minutes.',

  // What a validated type leads to (TAX-20, CL-TAX-19, CL-TAX-20, CL-BKT-25, CL-BKT-26,
  // CL-IHM-31): the type validated, the derivation that a calendar-derived type started,
  // the supplementary requests proposed to the players whose imported backtest lacks a
  // research type, none, the hint of an offer to update a request to do, and the refusals
  // of an acceptance
  typeValidated: 'This type is validated.',
  validationDerivationStarted:
    'Its events are derived from the schedule: their derivation for the followed players started at its validation.',
  supplementaryRequests: 'Supplementary requests',
  supplementsIntro:
    'These players have an imported backtest that lacks this type: each line says how to research it for him.',
  noSupplementsTitle: 'No supplementary request proposed',
  noSupplementsReason:
    'No player with an imported backtest lacks this type, so there is nothing to request for it now.',
  supplementUpdateHint: 'Open his request to do and update it: the update adds this type.',
  supplementNotAccepted: 'Supplement not accepted',
  supplementNoLongerProposed:
    'This supplement is no longer proposed: reload the screen to see those left.',
  supplementCareerNotStarted:
    "This player's first NBA game is still to come, so there is nothing to research for him yet.",
  supplementUnavailable:
    'The supplement could not be accepted right now: try again in a few minutes.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
