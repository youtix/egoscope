/**
 * The fixed sentences of 02 Event taxonomy in English (glossary section 7) that only the
 * type sheet, /types/[typeId], reads, by name, in commented groups, one per block or task,
 * each naming the requirements it serves. They are read under the keys of taxonomy.ts
 * (`taxonomy.<name>`), whose cap of lines they would pass.
 */
export const taxonomyTypeSheetSentences = {
  // The facts of the sheet block (IHM-31, TAX-01, TAX-03, TAX-08, TAX-10, TAX-13, TAX-31,
  // CL-TAX-11, CL-TAX-16): the labels that the sheet fields of the edit screens do not
  // give, a dated change of status, the risk of a hard type (TAX-08), the reasons of a
  // rejection or a withdrawal and the illustration sources of a proposal
  typeIdentifier: 'Identifier',
  typeStatus: 'Status',
  typeCreated: 'Created',
  statusChanges: 'Status changes',
  statusChange: '{from} to {to}, {date}',
  statusSet: '{to}, {date}',
  hardTypeRisk:
    'The events found will mostly be those people remember, often because a big game followed, which threatens exhaustive counting.',
  rejectionReason: 'Reason',
  rejectionComment: 'Comment',
  withdrawalReason: 'Reason',
  illustrationSources: 'Illustration sources',
  illustrationSourcesHint:
    'Real articles that the exploration cited for this proposal. They are erased once it is validated or rejected.',

  // The decisions of the sheet block and the screens it opens, by status (TAX-10, TAX-13,
  // TAX-14, TAX-31, CL-TAX-11, CL-TAX-16, CL-TAX-20, CL-IHM-18): the rejection with its
  // closed-list reason, optional comment and confirmation, whose second question warns
  // that the illustration sources are erased; the reopening; the withdrawal with its typed
  // reason; what each answers, and each refusal with what to put right
  decisionsTitle: 'Decisions',
  reviewTypeEvents: 'Review the events of this type',
  splitThisType: 'Split this type',
  rejectionCommentHint: 'Optional: a short note on why the proposal is rejected.',
  rejectProposal: 'Reject this proposal',
  rejectTitle: 'Reject this proposal?',
  rejectDescription:
    'It becomes a rejected type with its reason and comment, and is not proposed again. You can reopen it later.',
  rejectConfirm: 'Reject the proposal',
  keepProposal: 'Keep the proposal',
  rejectSourcesTitle: 'Erase its illustration sources?',
  rejectSourcesDescription:
    'Rejecting the proposal erases its illustration sources, and they cannot be brought back, even if you reopen it.',
  rejectAndErase: 'Reject and erase the sources',
  proposalRejected: 'Proposal rejected',
  proposalNotRejected: 'The proposal was not rejected',
  rejectionReasonMissing: 'Choose a reason for the rejection from the list.',
  commentTooLong:
    'The comment has {length} characters, more than the maximum of {max}: shorten it.',
  commentQuotationMark: 'The comment contains a quotation mark ({character}): remove it.',
  typeNotProposed:
    'This type is no longer a proposal (its status is now {status}): reload the screen to see it.',
  reopenType: 'Reopen this type',
  reopenHint:
    'It becomes a proposal again, with the sheet it had and without its rejection reason.',
  typeReopened: 'Type reopened as a proposal',
  typeNotReopened: 'The type was not reopened',
  typeNotRejected:
    'This type is no longer rejected (its status is now {status}): reload the screen to see it.',
  withdrawType: 'Withdraw this type',
  withdrawHint:
    'Its events and cases are kept, and its profiles and trend stay readable, marked archived.',
  typeWithdrawn: 'Type withdrawn',
  typeNotWithdrawn: 'The type was not withdrawn',
  withdrawalReasonRequired: 'Type the reason for the withdrawal.',
  withdrawalReasonTooLong:
    'The reason for the withdrawal has {length} characters, more than the maximum of {max}: shorten it.',
  withdrawalReasonQuotationMark:
    'The reason for the withdrawal contains a quotation mark ({character}): remove it.',
  typeNotValidated:
    'This type is no longer validated (its status is now {status}): reload the screen to see it.',
  decisionNotSaved: 'The decision could not be saved right now: try again in a few minutes.',

  // The reactivation of a withdrawn type through its checklist (TAX-10, TAX-32, CL-TAX-11,
  // CL-TAX-20, CL-IHM-18): what it answers, each refusal with what to do instead, and the
  // derivation that the reactivation of a calendar-derived type starts
  reactivateType: 'Reactivate this type',
  typeReactivated: 'Type reactivated',
  typeNotReactivated: 'The type was not reactivated',
  typeNoLongerWithdrawn:
    'This type is no longer withdrawn (its status is now {status}): reload the screen to see it.',
  mergedTypeNotReactivated:
    'This type was merged into another one and cannot be reactivated: use the type that replaced it.',
  splitTypeNotReactivated:
    'This type was split into new types and cannot be reactivated: use the types that replaced it.',
  reactivationDerivationStarted:
    'Its full calendar derivation started when it was reactivated: it adds the events missed while the type was withdrawn.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
