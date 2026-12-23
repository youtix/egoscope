/**
 * The fixed sentences of 13 Sensitive data in English (glossary section 7), by name, in
 * commented groups, one per screen or task, each naming the requirements it serves.
 */
export const sensitiveDataSentences = {
  // The description the application writes for a calendar-derived event, naming only
  // the player and, for a former-team event, that team (CL-DSN-20, ADR 0015)
  birthdayDescription: '{player} plays on his birthday.',
  formerTeamDescription:
    '{player} faces his former team {team} for the first time since leaving it.',

  // The notice of a device whose drafts typed offline were discarded at its next contact,
  // in the withdrawn-events counter's own words (CL-DSN-22, CL-DSN-04)
  offlineDraftsDiscarded:
    'Drafts typed offline were discarded because events were withdrawn or declined for sensitivity meanwhile.',

  // The withdrawal screen, /events/[eventId]/withdraw: what a withdrawal is, distinct from a
  // dismissal and a deletion, and its reminder (DSN-26, DSN-28, IHM-68)
  withdrawalExplained:
    'A withdrawal erases the event for good. It is neither a dismissal, which keeps the event, nor a deletion, which corrects an error.',
  withdrawalReminder:
    'A withdrawal answers a sensitivity reason and never depends on the game that followed.',

  // What disappears, by origin and case of the event (DSN-27, DSN-28, CL-SUI-17, CL-DSN-20)
  whatDisappears: 'What disappears',
  context: 'Context',
  sourcesErased: 'Every source recorded for the event, with its link.',
  contextErased: 'Every indication recorded about a return from injury or the game stakes.',
  caseErased: 'Erased with the event: it holds no other.',
  caseRebuilt:
    'Rebuilt from its other events, as if this one had never been recorded: only its part in the case goes.',
  correctionsErased: 'Every correction made to the event.',
  contextCorrectionsErased: 'Every correction made to its context.',
  importMentionsErased: 'Every mention of the event, counts included.',

  // Its limits, in the order of CL-DSN-19, among them those of the import draft of the
  // event's player (DSN-28, CL-DSN-22) and of a calendar-derived event (CL-DSN-09)
  withdrawalLimits: 'Limits of the withdrawal',
  limitBackups:
    'Backups keep this event until they rotate out, at most {horizon}. A restore made before then withdraws it again, except a restore into a new database without the old one.',
  limitExports: 'Exports you already downloaded keep it; deleting them is up to you.',
  limitDevices: 'A device left offline shows it until its next refresh.',
  importDraftDiscarded: 'The import draft in progress for {player} will be discarded.',
  limitDraftCopy:
    'A device keeps its copy of that draft until it next connects, and at most until the draft expires.',
  limitReturn:
    'Until {horizonEnd}, detection will not recreate it and a later import will flag it; after that, collection or a later backtest can bring it back, to decline or withdraw again.',
  limitCalendarDerived:
    'A later full derivation can bring it back once {horizon} have passed; excluding its case is the permanent alternative.',

  // Its two questions, the result, which names nothing, and what is told when nothing was
  // withdrawn (IHM-55, IHM-62, IHM-68, DSN-29)
  withdrawalTitle: 'Withdraw and erase this event?',
  withdrawalDescription:
    'Everything listed on this screen as disappearing is erased, and the profiles are calculated again without the event.',
  withdrawalContinue: 'Continue the withdrawal',
  withdrawalSecondTitle: 'Erase this event for good?',
  withdrawalSecondDescription:
    'A withdrawal cannot be undone. Only the count of withdrawn events, which names nothing, grows by one.',
  withdrawalForGood: 'Erase the event for good',
  withdrawalDone: 'An event was withdrawn.',
  openPlayerPage: "Go to the player's page",
  eventNotWithdrawn: 'The event was not withdrawn',
  withdrawalUnavailable:
    'The app cannot withdraw this event right now: try again in a few minutes.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
