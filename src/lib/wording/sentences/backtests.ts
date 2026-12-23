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
  // The request block of a request's page: its facts, its requested types with their
  // periods, the four steps of the research, its remaining refusals and its actions, Update,
  // Reduce and Cancel request, with their answers (IHM-27, BKT-14, BKT-15, BKT-16, TAX-23,
  // IMP-24, CL-BKT-24, CL-IHM-18)
  requestReference: 'Reference',
  requestTrigger: 'Trigger',
  requestKind: 'Kind',
  requestStatus: 'Status',
  requestDeadline: 'Deadline',
  requestTimeRemaining: 'Time remaining',
  requestScheduleNotRead:
    'Not known yet: the schedule of the season is not read. It shows after the next statistics update.',
  requestPlayerNotFound:
    'Not known: the player of this request could not be found. Reload the screen to see the request as it stands.',
  requestCanceledOn: 'Canceled on',
  requestReason: 'Reason',
  requestNoReason: 'No reason given',
  requestedTypes: 'Requested types',
  requestPeriod: 'From {start} to {end}',
  requestPeriodFromFirstGame: 'From his first NBA game to {end}',
  requestOutdatedSheet: 'Prompt uses an earlier sheet version',
  requestEarlierSheetVersion:
    'This prompt uses an earlier version of a type sheet. Update the request before copying it.',
  requestHowTo: 'How to run the research',
  requestHowToCopy: 'Copy the prompt.',
  requestHowToResearch: 'Paste it into the research AI and start a deep research.',
  requestHowToCopyAnswer: 'Copy the whole answer.',
  requestHowToPaste: 'Come back to this request and paste it with Paste result.',
  requestRefusedEvent: 'Event {n} ({type}, {date})',
  requestNotProvided: 'not provided',
  pasteResult: 'Paste result',
  requestUpdate: 'Update',
  requestUpdateHint:
    'Adds the research types validated since its creation, ends every period today and produces the prompt again.',
  requestReduce: 'Reduce',
  requestReduceTypes: 'Types to take out of the prompt',
  requestReduceSeason: 'End the periods with a season',
  requestKeepEnds: 'Keep the current ends',
  requestSeasonEnd: '{season}, ending {date}',
  requestReduceNothingChosen: 'Choose a type to take out or a season to end with first.',
  requestCancel: 'Cancel request',
  requestCancelReasonHint: 'Optional. Say why in your own words, without quoting anyone.',
  requestCancelTitle: 'Cancel this request?',
  requestCancelDescription:
    'The request stays in the history as canceled, and you can then create a new one for this player.',
  requestCancelConfirm: 'Cancel the request',
  requestKeep: 'Keep the request',
  requestUpdated: 'Request updated. Its prompt was produced again under the same reference.',
  requestReduced: 'Request reduced. Its prompt was produced again under the same reference.',
  requestCanceled: 'Request canceled.',
  requestNotUpdated: 'Request not updated',
  requestNotReduced: 'Request not reduced',
  requestNotCanceled: 'Request not canceled',
  requestGone: 'This request no longer exists: open the to-do list to find the requests left.',
  requestNotToDo:
    'This request was imported or canceled meanwhile, so it can no longer change: reload the screen to see it.',
  requestSeasonNotOffered:
    'This season is no longer offered for this request: choose another one or keep the current ends.',
  requestReasonTooLong:
    'The reason has {length} characters, more than the maximum of {max}: shorten it.',
  requestReasonQuotationMark: 'The reason contains a quotation mark ({character}): remove it.',
  requestNotSaved: 'The request could not be saved right now: try again in a few minutes.',

  // The player backtest block of the player page (BKT-01, BKT-02, BKT-05 to BKT-07, BKT-10,
  // IMP-24, IMP-31, IHM-56, CL-BKT-26): why a player has no backtest yet, the choice between
  // "Fill gaps" and "Redo" with its hint, the request list and its columns, the coverage by
  // type and period, the import history, the remaining refusals, the proposed supplements
  // with their actions, and what each refused action says, with how to put it right
  unprofiledReason:
    'No research result has been imported for him yet, so no past event counts in his profiles. Request a backtest to look for them.',
  unprofiledWithdrawnReason:
    'No research result has been imported for him yet, so no past event counts in his profiles. Reactivate him to request a backtest.',
  fillGaps: 'Fill gaps',
  redo: 'Redo',
  requestKindHint:
    'Fill gaps researches only what his coverage lacks; Redo researches every type over his whole career again.',
  openTypes: 'Open the types',
  requestNotCreated: 'No request was created',
  requestCreatedOn: 'Created on',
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
  playerNotFound: 'This player is no longer followed. Open the players list to choose another.',
  playerWithdrawn:
    'This player is withdrawn, so nothing can be requested for him. Reactivate him first.',
  supplementNotProposed:
    'This supplement is no longer proposed. Reload the page to see what is proposed now.',
  actionUnavailable: 'The app could not do this now. Try again, and if it fails again, try later.',

  // The "Backtest requests" screen: its filter and pages, what each request shows, the
  // reasons a deadline is missing, and the empty state of each status, which says how a
  // request is born (IHM-26, IHM-18, IHM-56, BKT-16)
  showRequests: 'Show the requests',
  requestPages: 'Pages of the requests',
  gameStarted: 'The game has started',
  deadlineScheduleNotRead: 'Deadline not known yet: the schedule is not read.',
  deadlinePlayerNotFound: 'Deadline unknown: the player was not found.',
  noRequestToDo: 'No request to do',
  noRequestToDoReason:
    "A request is born when you ask for a backtest on a player's page, or when a detection, a validated, reactivated or broadened type or an incomplete import calls for one.",
  noRequestImported: 'No request imported',
  noRequestImportedReason: 'A request is imported once you paste its result on its screen.',
  noRequestCanceled: 'No request canceled',
  noRequestCanceledReason: 'A request is canceled from its screen, when you no longer need it.',
  openPlayers: 'Open the players',
  pageWithoutRequest: 'This page has no request',
  pageWithoutRequestReason: 'The requests of this status end before this page.',
  goToFirstPage: 'Go to the first page',

  // The "Backtest in progress" banner of Home: its message, its two actions, and what its
  // "Later" says when it was refused or when the setting changed meanwhile (IHM-40,
  // CL-IHM-13, CL-IHM-18)
  inProgress: 'Backtest in progress: {player} — prompt copied {when}',
  inProgressWithOthers:
    'Backtest in progress: {player} — prompt copied {when} — {k} other {k|request|requests} in progress',
  later: 'Later',
  bannerNotHidden: 'The banner was not hidden',
  bannerNotHiddenNow: 'The app cannot hide the banner right now: try again in a few minutes.',
  bannerHiddenSince: 'Hidden since {instant}',
  bannerShown: 'Not hidden',

  // The acceptance of all the supplements of a type at once: its button, the title of a
  // refusal and the two refusals, and why players are left after it (BKT-05, CL-BKT-10,
  // CL-BKT-25)
  acceptAllSupplements: 'Accept all the supplements',
  allSupplementsNotAccepted: 'No supplement was accepted',
  allSupplementsNotProposed:
    'These supplements are no longer proposed. Reload the page to see what is proposed now.',
  allCareersNotStarted:
    'The first NBA game of each of these players comes after today, so there is nothing to research yet.',
  playersLeftOut:
    'The first NBA game of the players left comes after today, so there is nothing to research for them yet.',

  // The attached events block of a request's page (Lot 2), whose two sentences the to-do list
  // of Home reads too: the mark of an urgent request and, once an event's measured game was
  // played, that the backtest comes too late for that game (BKT-18, CA-BKT-11)
  urgent: 'Urgent',
  backtestAfterGame: 'the backtest will come after the game',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
