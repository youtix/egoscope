/**
 * The fixed sentences of 05 Backtest request and prompt in English (glossary section
 * 7), by name, in commented groups, one per screen or task, each naming the
 * requirements it serves.
 */
export const backtestsSentences = {
  // Why no backtest request can be created, on the Types screen without a validated type
  // and wherever a request is offered (BKT-02, CL-BKT-03, IHM-55)
  noRequestPossible:
    'To request a backtest, first validate an event type that research can look for. Types derived from the calendar need no backtest.',

  // Why "Request a backtest" created nothing on a player's page: "Fill gaps" found every
  // research type covered up to today, and offers "Redo" (CL-BKT-05 rule 6); or his first
  // NBA game comes after today, which leaves an initial request or a full redo no day to
  // research (BKT-08, CL-BKT-10)
  coverageComplete: 'Coverage is complete up to today. Redo the backtest instead?',
  careerNotStarted:
    "The player's first NBA game comes after today, so there is nothing to research yet.",

  // Why an update or a reduction of a request changed nothing: it would leave no type to
  // research (CL-BKT-08, CL-BKT-09)
  updateLeavesNoType:
    'This update would leave no type to research. Validate a research type or cancel the request.',
  reductionLeavesNoType:
    'This reduction would leave no type to research. Choose a later season or keep at least one type.',

  // The player backtest block of the player page (BKT-01, BKT-02, BKT-05 to BKT-07, BKT-10,
  // IMP-24, IMP-31, IHM-56, CL-BKT-26): why a player has no backtest yet, the choice between
  // "Fill gaps" and "Redo" with its hint, the request list and its columns, the coverage by
  // type and period, the import history, the remaining refusals, the proposed supplements
  // with their actions, and what each refused action says, with how to put it right
  unprofiledReason:
    'No research result has been imported for him yet, so no past event counts in his profiles. Request a backtest to look for them.',
  requestKind: 'Kind',
  fillGaps: 'Fill gaps',
  redo: 'Redo',
  requestKindHint:
    'Fill gaps researches only what his coverage lacks; Redo researches every type over his whole career again.',
  openTypes: 'Open the types',
  requestNotCreated: 'No request was created',
  requestReference: 'Reference',
  requestTrigger: 'Trigger',
  requestStatus: 'Status',
  requestCreatedOn: 'Created on',
  requestedTypes: 'Requested types',
  notCovered: 'Not covered',
  coveredPeriod: 'From {start} to {end}, sheet version {version}',
  coveredUnderEarlierVersion: 'Covered only under an earlier sheet version',
  importHistory: 'Import history',
  importOf: 'Import {n} of {date}, request {reference}',
  importTally:
    '{added} added, {duplicates} recognized as duplicates, {ignored} ignored, {refused} refused, {deleted} deleted by replacement',
  refusalLine: 'Event {position}: {type}, {date}',
  notProvided: 'not provided',
  proposedSupplements: 'Proposed supplements',
  typeSupplement: '{type} over his whole career',
  uncoveredSince: '{type}, uncovered from {start} to {end}',
  uncoveredFromFirstGame: '{type}, uncovered from his first NBA game to {end}',
  supplementWaits: 'Available once the current request is imported or canceled.',
  acceptSupplement: 'Accept the supplement',
  supplementNotAccepted: 'The supplement was not accepted',
  updateRequest: 'Update the request',
  requestNotUpdated: 'The request was not updated',
  playerNotFound: 'This player is no longer followed. Open the players list to choose another.',
  playerWithdrawn:
    'This player is withdrawn, so nothing can be requested for him. Reactivate him first.',
  supplementNotProposed:
    'This supplement is no longer proposed. Reload the page to see what is proposed now.',
  requestNotToDo:
    'This request is no longer to do: it was imported or canceled meanwhile. Reload the page to see it as it now stands.',
  actionUnavailable: 'The app could not do this now. Try again, and if it fails again, try later.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
