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

  // The prompt block of a request's page: the prompt folded, copied or shared in one tap,
  // the time of its last copy and the warning when the prompt changed after it, the
  // research tool; offline, the copy goes to the clipboard and its time is not recorded
  // (IHM-27, IHM-39, IHM-44, BKT-20, CL-BKT-12, CL-IHM-14)
  promptCopy: 'Copy prompt',
  promptShare: 'Share',
  promptCopied: 'Prompt copied',
  promptCopiedOffline: 'Prompt copied. Offline: the time of this copy is not recorded.',
  promptCopyRefused:
    'Your phone did not allow copying. The text is selected: press and hold it, then choose Copy.',
  promptShowAll: 'Show all',
  promptShowLess: 'Show less',
  promptLastCopy: 'prompt copied on {date} at {time}',
  copiedTextStale: 'The copied text is no longer up to date',
  openResearchTool: 'Open research tool',
  promptUnavailable: 'The prompt could not be read: reload the screen to try again.',
  copyRequestGone: 'This request no longer exists, so the copy was not recorded.',
  copyNotRecorded:
    'The prompt is copied, but its copy time was not recorded: copy it again to record it.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
