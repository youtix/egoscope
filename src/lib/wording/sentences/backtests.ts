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

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
