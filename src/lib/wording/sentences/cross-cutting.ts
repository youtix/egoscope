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

  // The status screen, its quotas and its storage: the limits not entered yet with the link
  // that enters them, the values the app does not enforce, the volume of the database and its
  // compute of the month, each against its limit, and what the app keeps while the volume
  // warns (TRV-07, TRV-46, CL-TRV-12)
  statusQuotas: 'Quotas',
  statusNoLimitEntered:
    'No limit is entered yet, so the app cannot show how much of each quota is used.',
  statusLimitsNotEntered: 'Limits not entered yet',
  statusEnterLimits: 'Enter the limits',
  statusReferenceValues: 'For reference, not enforced by the app',
  statusStorage: 'Storage',
  statusDatabaseVolume: 'Database volume',
  statusVolumeOfCapacity: '{used} MB of {capacity} MB ({share})',
  statusVolumeUsed: '{used} MB used; capacity not entered yet',
  statusNothingDeleted:
    'The app deletes none of your players, types, research results, events, cases, statistics or settings to free space.',
  statusDatabaseCompute: 'Database compute this month',
  statusComputeOfLimit: '{used} of {limit} hours, renews on {date}',
  statusComputeUsed: '{used} hours used; limit not entered yet',
  statusOwnEstimate:
    "This is the app's own estimate: the console of the database service has the exact figure.",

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

  // The parameters screen: the groups by owning spec file, the facts of each parameter, a
  // quota limit without a default, the mark of a parameter that influences calculations, a
  // value set on another screen, the controls of a list and of a time range, the save and
  // the restore of the default with the confirmation of their consequence by owning file,
  // and their outcomes (TRV-34, TRV-35, IHM-37, CL-IHM-12, CL-IHM-23, CL-TRV-12, CL-TRV-17)
  parametersFile01: '01 Followed players',
  parametersFile02: '02 Event taxonomy',
  parametersFile03: '03 News collection',
  parametersFile04: '04 Event detection',
  parametersFile05: '05 Backtest request and prompt',
  parametersFile06: '06 Research-result import',
  parametersFile07: '07 Game statistics',
  parametersFile08: '08 Sensitivity and verdict',
  parametersFile09: '09 Alert sheet',
  parametersFile10: '10 Tracking and validation',
  parametersFile11: '11 Telegram',
  parametersFile12: '12 Interface and access',
  parametersFile13: '13 Sensitive data',
  parametersFile14: '14 Cross-cutting',
  parametersUnit: 'Unit',
  parametersCurrentValue: 'Current value',
  parametersDefault: 'Default',
  parametersNoDefault: "No default: enter it from the service's checked terms",
  parametersAllowedValues: 'Allowed values',
  parametersOwningFile: 'Owning file',
  parametersRequirement: 'Defining requirement',
  parametersOrigin: 'Origin',
  parametersSource: 'Source of the default',
  parametersLastChange: 'Last change',
  parametersInfluencesCalculations: 'Influences calculations',
  parametersReadOnly: 'Read only here — change it in {section}',
  parametersListHint: '{allowed}; separate the items with commas or line breaks.',
  parametersRangeStart: 'Start of {parameter}',
  parametersRangeEnd: 'End of {parameter}',
  parametersSave: 'Save the value',
  parametersRestoreDefault: 'Restore default',
  parametersAlreadyDefault: 'The value in force is already the default.',
  parametersSaveTitle: 'Save the new value of {parameter}?',
  parametersRestoreTitle: 'Restore the default of {parameter}?',
  parametersRecalculatesProfiles: 'After this change, all profiles will be recalculated.',
  parametersRecalculatesValidationTable:
    'After this change, the validation table will be recalculated.',
  parametersSaveAndRecalculate: 'Save and recalculate',
  parametersRestoreAndRecalculate: 'Restore and recalculate',
  parametersKeepValue: 'Keep the current value',
  parametersValueNotSaved: 'The value was not saved',
  parametersDefaultNotRestored: 'The default was not restored',
  parametersValueSaved: 'Value saved: it applies from its next use.',
  parametersDefaultRestored: 'Default restored: it applies from its next use.',

  // The installation check: what fails in each service, its probable cause and what to do,
  // and the limits not entered yet, by the sheet that gives their values (TRV-47,
  // CL-TRV-04, CL-TRV-12)
  installationCheckDatabaseNotConfigured:
    'The database address is missing or refused: correct the deployment variables, then deploy again.',
  installationCheckDatabaseUnreachable:
    'The database did not answer: run the check again in a minute, then look at the Neon console if it fails again.',
  installationCheckNeedsDatabase:
    'This service was not checked, since the database does not answer: correct the database first.',
  installationCheckTooLong: 'The check of this service took too long: run it again later.',
  installationCheckStopped:
    'The check of this service stopped on an error: run it again, then read the server log if it stops again.',
  installationCheckRuntimeCache:
    'The runtime cache does not keep what the app writes: run the check again later.',
  installationCheckHostVariables:
    'The host does not give {variables}: turn on "Enable access to System Environment Variables" in the Vercel project settings, then deploy again.',
  installationCheckConfiguration:
    'These deployment variables are missing or refused: {variables}. Correct them in the Vercel project settings, then deploy again.',
  installationCheckStatsSourceSilent: 'The stats source did not answer: run the check again later.',
  installationCheckStatsSourceQuota:
    'The quota of the stats source is reached: run the check again after its reset.',
  installationCheckStatsSourceUnreadable:
    'The stats source could not be read: its address may have changed, so check it in the statistics-source sheet.',
  installationCheckBackupKey:
    'The key of the backups is missing: set BACKUP_ENCRYPTION_KEY to the key of your existing backups, or to a new one if you have none, then deploy again.',
  installationCheckBackupToken:
    'The token of the backup storage is missing, refused or expired: create a new one in GitHub for the backup repository alone, with read and write access to its contents, set it as BACKUP_GITHUB_TOKEN, check BACKUP_GITHUB_REPOSITORY, then deploy again.',
  installationCheckStorageUnreachable:
    'The backup storage did not answer: run the check again later, then check that the backup repository still exists.',
  installationCheckStorageNotPrivate:
    'The backup repository is not private, so no backup is written: make it private in GitHub.',
  installationCheckStorageUpload:
    'The backup storage did not take the test file, or its quota is reached: run the check again later.',
  installationCheckStorageNotReadBack:
    'The test file did not come back as it was written: run the check again, then look at the backup repository if it fails again.',
  installationCheckStorageNotDeleted:
    'The test file is still there after its deletion: turn off immutable releases in the backup repository, then delete the file there.',
  installationCheckTriggerNeverCalled:
    'The trigger service has never called: check that the Cloudflare Worker runs and holds the same CRON_SECRET as the deployment.',
  installationCheckTriggerSilent:
    'The trigger service last called on {date}: check that the Cloudflare Worker runs and holds the same CRON_SECRET as the deployment. Last calls: {calls}.',
  installationCheckTriggerUnknown:
    'The calls of the trigger service cannot be read while the runtime cache fails: correct the runtime cache first.',
  installationCheckLimitsNotEntered:
    'These limits have no value yet: {parameters}. Enter them in the parameters, with the values that the {sheet} gives.',

  // The status screen, its installation check: what the check does, the button that starts it,
  // the date of the last results and what they come to, and a check that could not start
  // (TRV-47, IHM-70)
  statusInstallationCheck: 'Installation check',
  statusInstallationCheckPurpose:
    'Calls each service once and says what to put right. It can take up to a minute.',
  statusCheckInstallation: 'Check installation',
  statusCheckedOn: 'Checked on {date}',
  statusCheckPassed: 'Every service passed the check.',
  statusCheckFailed: '{n} {n|service|services} failed the check: read what to do under each.',
  statusInstallationNotChecked: 'The installation was not checked',
  statusCheckUnavailable:
    'The app cannot check the installation right now: try again in a few minutes.',

  // The status screen, its scheduled tasks: the schedule of each task in clock times, by the
  // tasks it follows or by the work it finds due; its last run with its trigger and its
  // instants; the tasks whose pass its last run shares; its last success, which shows a
  // complete outage; an on-demand run that waits; and its next scheduled run, which can be
  // due already (TRV-26, TRV-32, TRV-33, CL-TRV-08)
  statusTasks: 'Scheduled tasks',
  statusSchedule: 'Schedule',
  statusEveryDayAt: 'Every day at {times}',
  statusEveryWeekdayAt: 'Every {day} at {time}',
  statusAfterTasks: 'After each successful run of: {tasks}',
  statusWhenWorkIsDue: 'When it has work to do',
  statusLastRun: 'Last run',
  statusRunning: 'Running',
  statusRunStarted: '{trigger}, started {start}',
  statusRunEnded: '{trigger}, started {start}, ended {end}',
  statusNoRun: 'No run on record',
  statusSharedPass: 'Shared with {tasks}',
  statusLastSuccess: 'Last success',
  statusNoSuccess: 'No success on record',
  statusRequestedRun: 'Requested run',
  statusRequestWaits: 'Waiting since {date}',
  statusNextRun: 'Next run',
  statusDueSince: 'Due since {date}',
  statusNoNextRun: 'None planned for now',

  // The refetch of the status screen: the request made, with the instant of its next read,
  // and its refusals; those that name no player are the ones of the player page's refetch
  // (STA-44, STA-40, IHM-70)
  statusRefetchRequested:
    'Refetch requested: the data will be read again from {date}, in the order of the other requests, as the quota allows.',
  statusRefetchChooseScope:
    'Choose what to refetch: one game, one season or the whole history of one player.',
  statusRefetchChooseGame: 'Choose one of the games of the list.',
  statusRefetchChooseSeason: 'Choose one of the seasons of the list.',
  statusRefetchChoosePlayer: 'Choose one of the players of the list.',
  statusRefetchNothingToRead:
    'Nothing to refetch yet: the stats source lists no season of this player. Try again after the next statistics update.',

  // The status screen, its refetch section: the title, the hint of the question, the two
  // scopes that the player page does not name, each list before a choice, a game in words,
  // and the section with nothing to offer (STA-44, CL-STA-33, IHM-56, IHM-70)
  statusRefetch: 'Refetch statistics',
  statusRefetchHint:
    'A refetch reads the data again from the stats source, consolidated games included, and uses its quota. An older game is refetched with its season, or from the page of its player.',
  statusRefetchOneGame: 'One recent game',
  statusRefetchOneHistory: 'The whole history of one player',
  statusRefetchNoGame: 'Choose a game',
  statusRefetchNoSeason: 'Choose a season',
  statusRefetchNoPlayer: 'Choose a player',
  statusRefetchGame: '{awayLocation} {awayName} at {homeLocation} {homeName}, {start}',
  statusRefetchNothing: 'Nothing to refetch yet',
  statusRefetchNothingReason:
    'Games, seasons and players show here once the stats source is read for a followed player.',

  // The status screen, its task trigger: the service's status, its last accepted call and
  // that of each caller, the runtime cache, and the wake plan's next wake-up or why the plan
  // cannot be used (TRV-32, TRV-46, module map section 4)
  statusServiceStatus: 'Service status',
  statusLastCall: 'Last accepted call',
  statusCallers: 'Last call of each caller',
  statusNoCall: 'No call on record',
  statusRuntimeCache: 'Runtime cache',
  statusNextWake: 'Next wake-up',
  statusNothingDue: 'None planned: no task is due',
  statusPlanMissing: 'No wake plan: the next call of the trigger checks the database.',
  statusPlanUnreadable:
    'The wake plan is damaged: the next call of the trigger checks the database.',
  statusPlanForeign:
    'The wake plan is that of another version of the app: the next call of the trigger checks the database.',
  statusPlanStale:
    'The wake plan is more than an hour old: the next call of the trigger checks the database.',
  statusPlanUnavailable: 'The wake plan cannot be read while the runtime cache fails.',

  // The status screen, a task run by hand: what it does, its form, whether the run starts or
  // waits for the one in progress, and its refusals (TRV-33, CA-TRV-08, IHM-70)
  statusRunTask: 'Run a task',
  statusRunTaskEffect:
    'A task that you run by hand does the same work at once, and its next scheduled run stays as planned.',
  statusRunTaskField: 'Task',
  statusRunTaskNoChoice: 'Choose a task',
  statusRunTaskNow: 'Run now',
  statusRunTaskRequested:
    '{task}: run requested. It starts now, or as soon as the work in progress ends. Open this screen again to see its result.',
  statusRunTaskWaits: '{task} is already running: your run starts when that one ends.',
  statusRunTaskChoose: 'Choose one of the tasks of the list.',
  statusRunTaskNotStarted: 'The task was not started',
  statusRunTaskUnavailable: 'The app cannot start a task right now: try again in a few minutes.',

  // The status screen, its services and its open incidents: the headings of the two sections,
  // the mark of an incident that the owner hid on Home, why the screen closes none, and the
  // list with no incident (TRV-45, TRV-46, CL-TRV-11, IHM-56)
  statusServices: 'Services',
  statusIncidents: 'Open incidents',
  statusIncidentsClose: 'An incident closes by itself once its cause is gone.',
  statusIncidentHidden: 'Hidden on Home',
  statusNoIncident: 'No open incident',
  statusNoIncidentReason:
    'The app opens an incident by itself when it meets a problem, such as a failed backup: you have nothing to do.',

  // The status screen, its pending work: the backtest requests to do, the progress of the
  // installation's statistics, and the daily update while it waits for its source or after a
  // late day, each with a form for when no refresh was seen yet; "tomorrow" is said only of
  // the day after the owner's day (TRV-46, STA-41, CL-TRV-23)
  statusPendingWork: 'Pending work',
  statusPendingRequests: '{n} {n|request|requests} to do',
  statusPendingFetch: 'Statistics fetch',
  statusPendingNoSource:
    'The stats source is not set up, so no statistics are read: set up its access first.',
  statusUpdateWaiting:
    "Statistics: waiting for the source's daily refresh (last refresh {refresh}, {n} {n|probe|probes}); next probe about {next}; cut-off at {cutoff}",
  statusUpdateWaitingUnseen:
    "Statistics: waiting for the source's daily refresh (no refresh seen yet, {n} {n|probe|probes}); next probe about {next}; cut-off at {cutoff}",
  statusUpdateLate:
    "Last night's games not yet published by the source (last refresh {refresh}); next attempt tomorrow at {start}",
  statusUpdateLateUnseen:
    "Last night's games not yet published by the source (no refresh seen yet); next attempt tomorrow at {start}",
  statusUpdateLateDated:
    'The last statistics update found its games not yet published by the source (last refresh {refresh}); next attempt due {next}',
  statusUpdateLateDatedUnseen:
    'The last statistics update found its games not yet published by the source (no refresh seen yet); next attempt due {next}',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
