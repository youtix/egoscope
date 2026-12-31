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

  // The screen that deletes a player's data, /players/[playerId]/delete: what a deletion is, its
  // refusal for an active or paused player, and the counts of what disappears (JOU-24,
  // CA-JOU-15, CL-JOU-06)
  deletionExplained:
    "Deleting a player's data erases his identity, his backtest requests with their coverage and imports, and every one of his events with its case.",
  deletionNeedsWithdrawal:
    "This player's status is {status}. Withdraw him first: only the data of a withdrawn player can be deleted.",
  deletionEvents: '{k} {k|event|events}',
  deletionCases: '{k} {k|case|cases}',
  deletionRequests: '{k} {k|request|requests}',

  // Its limits, in the order of CL-JOU-06 (JOU-24, CL-TRV-06)
  deletionLimits: 'Limits of the deletion',
  deletionLimitBackups:
    'Backups keep his data until they rotate out, at most {horizon}. A restore made before then deletes him again, except a restore into a new database without the old one.',
  deletionLimitExports: 'Exports you already downloaded keep his data; deleting them is up to you.',
  deletionLimitFinal:
    'The deletion cannot be undone. The count of withdrawn events, which names nobody, grows by the number of his events.',

  // Its two questions, the result, which names nobody, and what is told when nothing was
  // deleted (JOU-24, IHM-55, IHM-62)
  deletionTitle: "Delete this player's data?",
  deletionDescription:
    'Everything listed on this screen as disappearing is erased, and the general trends are calculated again without him.',
  deletionContinue: 'Continue the deletion',
  deletionKeep: 'Keep his data',
  deletionSecondTitle: 'Delete his data for good?',
  deletionSecondDescription: 'Nothing can bring these data back.',
  deletionForGood: 'Delete the data for good',
  deletionDone: "The player's data were deleted.",
  openPlayerList: 'Go to the player list',
  dataNotDeleted: 'The data were not deleted',
  deletionUnavailable:
    "The app cannot delete this player's data right now: try again in a few minutes.",

  // What became of the Telegram messages, in the results of a withdrawal and of a deletion: how
  // many were deleted, how many stay in the chat, and the line of a digest among those, a line
  // being the send instant alone otherwise (TEL-38, CL-TEL-09)
  messagesDeleted: '{k} {k|Telegram message|Telegram messages} deleted.',
  messagesLeft:
    '{k} {k|message stays|messages stay} in the chat for you to delete, since Telegram did not delete {k|it|them}.',
  messageLeftDigest: '{sentAt}, a digest',

  // What a Lot 2 erasure reaches, read before the confirmation of a withdrawal and of a deletion:
  // the limit of the messages already sent, of each screen, then what "What disappears" says of
  // the alert sheets and of the articles (DSN-27, DSN-28, CL-DSN-19, CL-DSN-23, JOU-24)
  limitMessages:
    '{n} {n|message already sent mentions|messages already sent mention} this event. Telegram may refuse to delete the older ones; they then stay in the chat for you to delete.',
  deletionLimitMessages:
    '{n} {n|message already sent mentions|messages already sent mention} this player. Telegram may refuse to delete the older ones; they then stay in the chat for you to delete.',
  sheetsErased:
    '{k} {k|sheet|sheets} erased whole, with {k|its entry|their entries} in the alert history.',
  sheetsKept:
    '{k} {k|sheet|sheets} kept for another event, without the parts about what is erased.',
  articlesErased: '{k} {k|article|articles} erased.',
  articlesKept: '{k} {k|article|articles} kept for another event.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
