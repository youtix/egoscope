/**
 * The fixed sentences of 14 Cross-cutting requirements in English (glossary section 7),
 * by name, in commented groups, one per screen or task, each naming the requirements it
 * serves.
 */
export const crossCuttingSentences = {
  // The activity journal: how an entry names an item that an erasure removed, a deleted
  // player and any other item, and how it records a withdrawal, which names nothing
  // (CL-TRV-10, CL-JOU-24)
  eventWithdrawn: 'an event was withdrawn',
  itemNoLongerExists: 'an item that no longer exists',
  deletedPlayer: 'a deleted player',

  // The activity journal: how an entry names a live item, read at display through its
  // reference: a type by its name, an event by its type, player and reference date, a case
  // by its player and type, a request by its reference and an import by its number and its
  // request (TRV-41, CL-TRV-10)
  typeNamed: 'the type {type}',
  eventNamed: 'the {type} event of {player} on {date}',
  undatedEventNamed: 'the undated {type} event of {player}',
  caseNamed: 'the case of {player} for {type}',
  requestNamed: 'the backtest request {reference}',
  importNamed: 'import {number} of the backtest request {reference}',

  // The quota use in plain words that the status screen lists, its reset in the owner's
  // zone, which the screen states once at its top; a limit not entered yet; and the
  // reference values the app does not enforce (TRV-03, TRV-46, CL-TRV-12)
  quotaUseToday: '{service}: {used} of {limit} today, resets at {time}',
  quotaUseThisMonth: '{service}: {used} of {limit} this month, resets on {date}',
  quotaUseThisMinute: '{service}: {used} of {limit} this minute, resets at {time}',
  quotaUseThisSecond: '{service}: {used} of {limit} this second',
  quotaUseLastMinute: '{service}: {used} of {limit} over the last minute',
  quotaUseLast24Hours: '{service}: {used} of {limit} over the last 24 hours',
  quotaLimitNotEntered: '{limit}: not entered yet',
  quotaReferenceValue: '{limit}: {value}, a reference value that the app does not enforce',
  quotaServiceStatsSource: 'Stats source',
  quotaServiceWorkersAi: 'Workers AI',
  quotaServiceGroq: 'Groq',
  quotaServiceBackupStorage: 'Backup storage',
  quotaServiceTelegram: 'Telegram',
  quotaServiceDatabase: 'Database',

  // The installable app: its name under the icon on the phone's home screen, and the
  // offline page that the service worker shows when nothing is cached on the device yet
  // (TRV-21, TRV-22, IHM-02)
  appName: 'Egoscope',
  offlinePageHeading: 'Offline',
  offlinePageMessage:
    'This screen has not been loaded on this device yet: connect to the internet to open it.',

  // The offline page of a screen that needs the network, which the device keeps no copy of
  // (IHM-57, module map section 3.3), F-offline
  offlinePageNotKept: 'This screen is not available offline: connect to the internet to open it.',

  // The activity journal screen: its list and filter (the category, its whole list and its
  // refusal; the technical details, shown on demand, with who they are for), the move to
  // the older entries and back to the newest, with the count shown, an unreadable page, the
  // empty state with its cause, the link to an entry's item and back to every entry, and the
  // export of the filtered period, unavailable until both its days are chosen (IHM-38,
  // IHM-56, TRV-26, TRV-44, TRV-49)
  journalEntries: 'Journal entries',
  journalCategory: 'Category',
  journalAllCategories: 'All categories',
  journalCategoryUnknown: 'This category is not in the list: choose one in the field.',
  journalShowDetails: 'Show the technical details',
  journalDetailsFor: 'Technical details, for the person who helps you diagnose a problem',
  journalShowEntries: 'Show the entries',
  journalPages: 'Pages of the journal',
  journalEntriesShown: '{n} {n|entry|entries} shown',
  journalNewestEntries: 'Newest entries',
  journalPageUnreadable: 'The page asked for cannot be read: the newest entries are shown.',
  journalNoEntries: 'No entries to show',
  journalNoEntryMatches: 'No entry matches these filters: clear them to see every entry.',
  journalNothingWritten:
    'The app has written no entry yet: it writes one at each task pass, change and refused login.',
  journalOpenItem: 'Open the item concerned',
  journalSeeEveryEntry: 'See every entry',
  journalExportPeriod: 'Export this period',
  journalExportNeedsDays: 'Choose the first and the last day of the period to export it.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
