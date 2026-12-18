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

  // The "Backtest requests" screen: its filter and pages, what each request shows, the
  // reasons a deadline is missing, and the empty state of each status, which says how a
  // request is born (IHM-26, IHM-18, IHM-56, BKT-16)
  showRequests: 'Show the requests',
  requestPages: 'Pages of the requests',
  reference: 'Reference',
  trigger: 'Trigger',
  deadline: 'Deadline',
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

  // The "Backtest in progress" banner of Home: its message, its two actions, and what its
  // "Later" says when it was refused or when the setting changed meanwhile (IHM-40,
  // CL-IHM-13, CL-IHM-18)
  inProgress: 'Backtest in progress: {player} — prompt copied {when}',
  inProgressWithOthers:
    'Backtest in progress: {player} — prompt copied {when} — {k} other {k|request|requests} in progress',
  pasteResult: 'Paste result',
  later: 'Later',
  bannerNotHidden: 'The banner was not hidden',
  bannerNotHiddenNow: 'The app cannot hide the banner right now: try again in a few minutes.',
  bannerHiddenSince: 'Hidden since {instant}',
  bannerShown: 'Not hidden',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
