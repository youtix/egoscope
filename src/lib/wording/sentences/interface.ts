/**
 * The fixed sentences of 12 Interface and access in English (glossary section 7), by
 * name, in commented groups, one per screen or task, each naming the requirements it
 * serves.
 */
export const interfaceSentences = {
  // The short notice of the profile and validation screens, which links to Method and
  // limits (IHM-50)
  shortNotice: 'A measure of the past, an unproven hypothesis, no betting recommendation',

  // Home at first launch (IHM-53)
  firstLaunchPresentation:
    'Egoscope measures how followed players played after public events. It does not predict games or give betting advice.',

  // Empty states, each with the action that fills it: no player (IHM-54); no validated
  // type, the explanation of the inactive "Request a backtest" (IHM-55, CA-IHM-13), and the
  // title of the Types screen without one, whose action reviews the proposal {type} (IHM-55,
  // IHM-56); a player without a backtest, a type without a case of the backtest of {date},
  // nothing to do, and in Lot 2 no alert and no press source (IHM-56)
  addPlayer: 'Add a player',
  noValidatedType: 'no validated type',
  noValidatedTypeTitle: 'No validated type yet',
  reviewProposal: 'Review the proposal "{type}"',
  noBacktestYet: 'no backtest yet',
  requestBacktest: 'Request a backtest',
  noEventOfType: 'no event of this type found by the backtest of {date}',
  nothingToDo: 'Nothing to do right now',
  noAlertYet: 'an alert is produced when a profiled player has a new event',
  noPressSource: 'detection cannot work',

  // The figures of ui/figures: the split of the valid cases by origin, "7 valid cases:
  // 5 historical, 2 tracked", which names only the origins that hold cases (IHM-46,
  // CL-IHM-24); the active filter of a profile list and its total, '3 "probable"
  // profiles of 41' (IHM-49); the link of the short notice (IHM-50, IHM-69)
  bothOrigins: '{k} valid {k|case|cases}: {historical} historical, {tracked} tracked',
  historicalOnly: '{k} valid {k|case|cases}: {k} historical',
  trackedOnly: '{k} valid {k|case|cases}: {k} tracked',
  filterSummary: '{k} "{filter}" {k|profile|profiles} of {total}',
  methodAndLimits: 'Method and limits',

  // The consequence that the to-do list gives each open incident, in plain words (IHM-20,
  // TRV-42)
  incidentConsequencePressSourceDown: 'Articles from this source are no longer collected.',
  incidentConsequenceCollectionImpossible: 'No article is collected until a source answers again.',
  incidentConsequencePressSourceSilent: 'Events that only this source reports may be missed.',
  incidentConsequenceFeedTooShort: 'Articles published between two collection runs may be missed.',
  incidentConsequenceQuotaReached: 'The service stops working until this is resolved.',
  incidentConsequenceQuotaWarning: 'The service may stop working before its quota renews.',
  incidentConsequenceDatabaseVolumeWarning:
    'The database may soon be full and stop accepting new data.',
  incidentConsequenceStatsSourceUnavailable: 'Statistics are no longer updated.',
  incidentConsequenceStatsSourceSchemaChanged:
    'The statistics file that changed is not read, so its figures are not updated.',
  incidentConsequenceTaskNotRun: 'The task did not run, so its work is late.',
  incidentConsequenceBackupFailed: 'Your data has no recent backup.',
  incidentConsequenceLoginsRefused: 'You cannot sign in until logins are allowed again.',
  incidentConsequenceTelegramLinkBroken: 'Telegram messages are not delivered.',
  incidentConsequenceExportReminder: 'Your data has no recent full export.',

  // The navigation shell (IHM-16, CL-IHM-25): the entries of the navigation bar and of the
  // More menu, named after the code values of the glossary's NavigationEntry and
  // MoreMenuEntry sets (the menu's Method and limits is methodAndLimits above), and what
  // screen readers say of the count on the Home entry (IHM-61)
  home: 'Home',
  players: 'Players',
  alerts: 'Alerts',
  types: 'Types',
  more: 'More',
  backtestRequests: 'Backtest requests',
  profiles: 'Profiles',
  settings: 'Settings',
  appStatus: 'App status',
  activityJournal: 'Activity journal',
  help: 'Help',
  detectedEvents: 'Detected events',
  validationTable: 'Validation table',
  collectionAndDetection: 'Collection and detection',
  todoCount: '{n} to do',

  // The titles of the other screens of module map section 3.3, which each screen's task
  // keeps or replaces by the name of the object it shows (IHM-17); the screen of an
  // identifier that matches no object (CL-IHM-19); the error screen, which says what the
  // owner can do (edge case « Erreur du serveur »); what screen readers say while a screen
  // loads (IHM-60)
  playerPage: 'Player page',
  editIdentity: 'Edit identity',
  deletePlayerData: 'Delete player data',
  profileDetail: 'Profile detail',
  caseDetail: 'Case detail',
  eventPage: 'Event page',
  correctEvent: 'Correct an event',
  withdrawEvent: 'Withdraw and erase this event',
  request: 'Request',
  importScreen: 'Import',
  typeSheet: 'Type sheet',
  editTypeSheet: 'Edit the type sheet',
  validation: 'Validation',
  split: 'Split',
  eventsToReview: 'Events to review',
  generalTrend: 'General trend',
  merge: 'Merge',
  exploreNewTypes: 'Explore new types',
  account: 'Account',
  display: 'Display',
  parameters: 'Parameters',
  notifications: 'Notifications',
  alertSheet: 'Alert sheet',
  pressSources: 'Press sources',
  addPressSource: 'Add a press source',
  editPressSource: 'Edit a press source',
  collectionJournal: 'Collection journal',
  runDetail: 'Run detail',
  classificationQueue: 'Classification queue',
  notRelevantArticles: 'Not-relevant articles',
  detectionJournal: 'Detection journal',
  modelInstructions: 'Model instructions',
  article: 'Article',
  itemNoLongerExists: 'This item no longer exists',
  goToHome: 'Go to Home',
  addressLeadsNowhere: 'This address leads to no screen',
  somethingWentWrong: 'Something went wrong',
  screenNotShown:
    'The app could not show this screen. Try again, and if it fails again, try later.',
  tryAgain: 'Try again',
  loadingScreen: 'Loading the screen',

  // The login screen (IHM-06, IHM-07, TRV-61): what screen readers say while it checks
  // the device's session, its title, which its button repeats, its one field, the lockout
  // with its end time (glossary section 3.13), why nothing can be sent meanwhile, and the
  // refusals; how the device's session ended, named after the code values of the
  // glossary's SessionEndReason set (IHM-08, CL-TRV-05); and the description of the
  // device that a session keeps (IHM-06)
  checkingSession: "Checking this device's session",
  logIn: 'Log in',
  password: 'Password',
  showPassword: 'Show the password',
  loginLockedUntil: 'Login locked until {time}',
  loginsRefusedMeanwhile:
    'Logins are refused after repeated wrong passwords, until the time shown above.',
  notLoggedIn: 'You are not logged in',
  typePassword: 'Type your password.',
  wrongPassword: 'This password is wrong: type it again.',
  passwordNotChecked: 'The app cannot check your password right now: try again in a few minutes.',
  endedExpired: 'Session expired',
  endedLoggedOut: 'Logged out',
  endedPasswordChanged: 'Password changed',
  endedReset: 'Password reset',
  endedRestored: 'Data restored',
  deviceDescription: '{browser} on {system}',
  unknownDevice: 'Unknown device',

  // The "Choose your password" screen, the only one open while the initial password is in
  // use (TRV-57, TRV-60, IHM-06, CL-TRV-15): its title, what it does, its field, its
  // button and its refusals
  choosePassword: 'Choose your password',
  choosePasswordPurpose:
    'Replace the initial password with one of at least {k} {k|character|characters}. Every other device is then logged out.',
  newPassword: 'New password',
  savePassword: 'Save the password',
  passwordNotSaved: 'Your password was not saved',
  passwordTooShort: 'This password is too short: use at least {k} {k|character|characters}.',
  passwordNotStored: 'The app cannot save your password right now: try again in a few minutes.',

  // The Players screen: its search by name, the button that applies the status filter and
  // the search, the move between its pages (IHM-18); the empty state without any player,
  // which recalls the selection criteria of JOU-01 (IHM-54), and the one of a status or a
  // search that no player matches (IHM-56)
  searchByName: 'Search by name',
  showPlayers: 'Show the players',
  playerPages: 'Pages of the players',
  pageNumber: 'Page {n}',
  previousPage: 'Previous page',
  nextPage: 'Next page',
  noPlayerFollowed: 'No player followed yet',
  noPlayerReason:
    'You follow no player yet, so there is nothing to measure. Choose NBA players with talent and large, regular playing time, whom the English and French press cover widely.',
  noPlayerToShow: 'No player to show',
  noPlayerMatches:
    'No player has this status or matches this search. Choose another status or change the search.',

  // The filter form of a screen and its period, said the same on every screen: the link back
  // to the unfiltered view, the title of the summary of refused values (IHM-18), the legend,
  // the two dates and the hint of a period, whose days are the owner's days in the zone
  // that `formatZoneName` names (IHM-49, TRV-71, TRV-72, CL-IHM-04), and the three refusals
  // of a date
  clearFilters: 'Clear the filters',
  filtersNotApplied: 'These filters were not applied',
  periodLegend: 'Period',
  periodFirstDay: 'First day',
  periodLastDay: 'Last day',
  periodDays: 'Days in {zone}',
  dateUnreadable: 'This date cannot be read: choose a day in the field.',
  dateNonexistent: 'This day does not exist: choose another day.',
  periodEndsBeforeStart:
    'The last day is before the first day: choose the first day or a later one.',

  // The event page and the player's events (IHM-67, IHM-22, CL-IHM-21, CL-VUE-15,
  // CL-DSN-15): the labels of an event's facts and of its derived game, after glossary
  // section 3.3 (the values of the stored sets are `valueLabel`'s; the reference date, the
  // sources, the two context indications and the basis of a derivation are the case
  // sheet's sentences of the sensitivity group); how a sheet version names another type's
  // sheet (CL-TAX-08), an indication its origin, a correction its values and a value it
  // kept that no longer reads; the actions; why a block shows nothing, and what fills the
  // player's empty list
  versionOfSheet: '{version}, sheet of {type}',
  eventOrigin: 'Origin',
  beforeTipOff: '{date}, before tip-off',
  precision: 'Precision',
  description: 'Description',
  sourceLink: 'Link',
  sourceOutlet: 'Outlet',
  sourceTitle: 'Title',
  sourcePublished: 'Published',
  derivedGame: 'Derived game',
  opponent: 'Opponent',
  teamName: '{location} {name}',
  homeOrAway: 'Home or away',
  derivationBasis: 'Basis of the derivation',
  indicationWithOrigin: '{value} (origin: {origin})',
  notInCaseYet: 'Not in a case yet',
  correctionHistory: 'Correction history',
  neverCorrected: 'Never corrected',
  unknownValue: 'Unknown',
  correctionEntry: '{date} — {field}',
  correctionWithValues: '{date} — {field}, from {before} to {after}',
  datedValue: '{date} ({precision})',
  correctTheEvent: 'Correct the event',
  correctTheContext: 'Correct the context',
  eventNotRead: 'The app cannot read this event right now: try again in a few minutes.',
  playerEvents: 'Events',
  noEventYet: 'No event yet',
  noEventReason:
    'His events appear once a backtest result is imported for him or his schedule gives a calendar-derived one.',
  eventsNotRead: 'The app cannot read his events right now: try again in a few minutes.',

  // The device pieces of every screen (IHM-03, IHM-57, IHM-58), F-offline: the offline
  // banner over a screen with its copy's date or without a copy, the reason of an action
  // that needs the server, and the banner of a new version with its reload
  offlineCopyFrom: 'Offline — data from {date} at {time}',
  offlineWithoutCopy: 'Offline — this screen is not available offline.',
  unavailableOffline: 'Unavailable offline: connect to the internet to do this.',
  newVersionAvailable: 'New version available',
  reloadApp: 'Reload the app',
  reloadWaitsForDraft: 'The app reloads once your draft is saved.',

  // an object changed elsewhere while the owner edits it (CL-IHM-18): the three texts that every
  // editing screen passes to ChangedElsewhereNotice
  changedElsewhereTitle: 'Changed elsewhere',
  changedElsewhereMessage:
    'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
  currentVersionTitle: 'Current version',

  // The getting-started guide of Home (IHM-53, CA-IHM-13, CL-IHM-18, CL-IHM-28): its title, the
  // six steps of Lot 1, the two states of a step, why a step is not available yet, and
  // "Hide the guide" with the texts of its refusals
  gettingStarted: 'Getting started',
  guideInstall: 'Install the app on your phone (optional)',
  guideValidateType: 'Validate at least one event type',
  guideAddPlayer: 'Add at least one player',
  guideRequestBacktest: 'Request a backtest and copy the prompt',
  guideSaveResult: 'Paste and save the result',
  guideViewProfile: 'Look at the first profile',
  guideStepDone: 'Done',
  guideStepToDo: 'To do',
  guideNoPlayer: 'no followed player yet',
  guideNoRequest: 'no request yet: request a backtest and copy the prompt first',
  guidePromptNotCopied: 'the prompt of your request is not copied yet: copy it first',
  guideNoProfile: 'no profile yet: paste and save the result first',
  guideProfilePending: 'no profile yet: it appears once your saved result has been calculated',
  hideGuide: 'Hide the guide',
  guideNotHidden: 'The guide was not hidden',
  guideNotHiddenMessage: 'The app cannot hide the guide right now: try again in a few minutes.',
  guideNowHidden: 'The guide is hidden on every device.',
  guideStillShown: 'The guide is shown on every device.',

  // the words that FormField shows beside the label of a required field (IHM-61, IHM-62)
  requiredMark: '(required)',

  // The to-do list of Home (IHM-20, CL-IHM-20, CL-IHM-36, JOU-04, JOU-10, JOU-22): the mark of
  // a request whose deadline is near; when an incident started, the action that hides it and
  // the count of the hidden ones; what a proposed supplement asks and what accepting it does;
  // the reminder of the indicative minimum; the candidates of a mapping to establish; when a
  // type was proposed; an event or a case to review; the action that declines a pause
  // suggestion; why an action of the list did nothing; and a pause no longer suggested
  deadlineSoon: 'Deadline soon',
  todoIncidentSince: 'Since {date}',
  hide: 'Hide',
  hiddenIncidents: 'Hidden incidents: {n}',
  supplementForType: 'A type his backtest does not cover: {type}',
  supplementForImport: 'Types that an import left uncovered',
  uncoveredFrom: '{type}, uncovered from {date}',
  acceptCreatesSupplement: 'Accepting it creates a supplementary request.',
  acceptUpdatesRequest: 'Accepting it updates the request {reference}.',
  belowIndicativeMinimum:
    'You follow {n} active {n|player|players}, fewer than the indicative minimum of {min}. Up to {max} can be active.',
  noCandidateYet: 'No candidate found yet',
  candidateSeason: 'season {season}',
  candidateSeasons: 'seasons {first} to {last}',
  alreadyFollowedAs: 'already followed as {name}',
  typeProposedOn: 'Proposed on {date}',
  eventToReview: '{mark}: an event of {player} ({type})',
  caseToReview: '{flag}: a case of {player} ({type})',
  caseGameDay: 'Game of {date}',
  notNow: 'Not now',
  incidentNotHiddenTitle: 'The incident was not hidden',
  incidentNotHidden: 'The app cannot hide this incident right now: try again in a few minutes.',
  suggestionNotDeclinedTitle: 'Your answer was not recorded',
  suggestionNotDeclined: 'The app cannot record your answer right now: try again in a few minutes.',
  suggestionNoLongerApplies:
    'This player was paused or withdrawn meanwhile, so the suggestion no longer applies: reload Home to see what is left to do.',
  suggestionPlayerGone: 'This player no longer exists: reload Home to see what is left to do.',
  pauseNoLongerSuggested: 'Pausing {player} is no longer suggested',

  // Help (IHM-02, IHM-15, IHM-53, TRV-79, CL-IHM-09): installing the app per browser, what the
  // installed app brings, the guide that Help reopens, the version and the documentation link
  helpInstallTitle: 'Install the app',
  helpInstallBrings:
    'Once installed, Egoscope has its own icon on your home screen, opens in full screen without the browser bar and starts on Home.',
  helpYourBrowser: '{browser} (your browser)',
  helpNoInstallation:
    'If your browser is not listed or offers no installation, keep using Egoscope in a browser tab: you only miss the icon and the full screen.',
  helpBrowserIosSafari: 'iPhone and iPad, Safari',
  helpBrowserIosOther: 'iPhone and iPad, Chrome, Firefox and Microsoft Edge',
  helpBrowserAndroidChrome: 'Android, Chrome',
  helpBrowserSamsungInternet: 'Android, Samsung Internet',
  helpBrowserDesktopChrome: 'Computer, Chrome',
  helpBrowserDesktopEdge: 'Computer, Microsoft Edge',
  helpStepIosSafariShare: 'Tap the Share button in the Safari bar.',
  helpStepIosSafariAdd: 'Scroll down and tap "Add to Home Screen".',
  helpStepIosSafariConfirm: 'Tap "Add".',
  helpStepIosOtherShare: 'Tap the Share button next to the address bar.',
  helpStepIosOtherAdd:
    'Tap "Add to Home Screen", under "More" if you do not see it, then tap "Add".',
  helpStepAndroidMenu: 'Tap the menu button, the three dots at the top right.',
  helpStepAndroidInstall: 'Tap "Install app", or "Add to Home screen" if you do not see it.',
  helpStepSamsungMenu: 'Tap the menu button, the three lines at the bottom right.',
  helpStepSamsungAdd: 'Tap "Add page to", then "Home screen".',
  helpStepSamsungConfirm: 'Confirm with "Add".',
  helpStepChromeInstall:
    'Click the install icon at the right end of the address bar, or open the menu and choose "Install Egoscope".',
  helpStepEdgeInstall:
    'Click the app icon at the right end of the address bar, or open the menu and choose "Apps", then "Install this site as an app".',
  helpStepConfirmInstall: 'Confirm with "Install".',
  helpGuideExplains:
    'The guide hides on every device when you hide it on Home. You can reopen it here.',
  helpReopenGuide: 'Reopen the guide',
  helpGuideAlreadyShown: 'The guide already shows on Home.',
  helpGuideReopened: 'The guide shows again on Home.',
  helpGuideNotReopened: 'The guide was not reopened',
  helpGuideNotReopenedMessage:
    'The app cannot reopen the guide right now: try again in a few minutes.',
  helpDocumentationTitle: 'Documentation and method',
  helpDocumentation: 'Documentation (opens outside the app)',
  helpDocumentationOffline: 'The documentation link needs a connection.',
  helpAboutTitle: 'About Egoscope',
  helpVersion: 'Version',
  helpVersionUnknown: 'Your host gives no version for this deployment.',
  helpDataSource: 'Data source',
  helpGlossaryTitle: 'Glossary',

  // The last updates of Home (IHM-19, CL-TRV-23): the source's refresh that the last statistics
  // update fetched, or that none was made, and the button that reads Home again
  lastStatisticsUpdate: 'Last statistics update',
  sourceDataOf: 'Source data of {date}',
  neverUpdated: 'Never',
  refreshHome: 'Refresh Home',

  // The Lot 2 parts of Home: the Telegram banners and their link (IHM-19, TEL-25, TEL-36,
  // TEL-37), the last detection run (IHM-19) and the two steps of the guide (IHM-53)
  bannerTelegramBroken:
    'The Telegram link is broken: no message is sent until you link Telegram again.',
  linkTelegramAgain: 'Link Telegram again',
  bannerTelegramFailed: '{count} Telegram {count|message|messages} could not be sent.',
  bannerNotificationsPaused: 'Notifications are paused: nothing is sent to Telegram.',
  lastDetection: 'Last detection',
  neverDetected: 'Never',
  guideLinkTelegram: 'Link Telegram',
  guideCheckPressSources: 'Check the press sources',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
