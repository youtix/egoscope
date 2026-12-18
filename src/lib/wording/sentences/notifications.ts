/**
 * The fixed sentences of 11 Telegram notifications in English (glossary section 7), by
 * name, in commented groups, one per screen or task, each naming the requirements it
 * serves.
 */
export const notificationsSentences = {
  // The closing line of every alert message (TEL-05, TEL-11)
  closingLine: 'A measure of the past, not a forecast.',

  // The texts of the message catalogue (TEL-04 to TEL-16, TEL-21, CL-TEL-02 to CL-TEL-21):
  // first lines, then the lines of each kind, then the links
  requestTitle: 'Egoscope · Backtest to do — {player}',
  urgentRequestTitle: 'Egoscope · Urgent backtest to do — {player}',
  deadlineChangedTitle: 'Egoscope · Backtest to do — {player}, deadline changed',
  urgentDeadlineChangedTitle: 'Egoscope · Urgent backtest to do — {player}, deadline changed',
  reminderTitle: "Egoscope · Reminder — {player}'s backtest still to do",
  urgentReminderTitle: "Egoscope · Urgent reminder — {player}'s backtest still to do",
  alertTitle: 'Egoscope · Alert — {player}',
  urgentAlertTitle: 'Egoscope · Urgent alert — {player}',
  updateTitle: "Egoscope · Update — {player}'s alert",
  urgentUpdateTitle: "Egoscope · Urgent update — {player}'s alert",
  resultsTitle: 'Egoscope · Results of {n} tracked {n|game|games}',
  newTypeTitle: 'Egoscope · New type proposed',
  incidentTitle: 'Egoscope · Incident — {nature}',
  incidentResolvedTitle: 'Egoscope · Incident resolved — {nature}',
  digestTitle: 'Egoscope · Digest — {task}, {at}',
  quietHoursTitle: 'Egoscope · During quiet hours ({from} – {to})',
  catchUpTitle: 'Egoscope · Catch-up',
  linkedTitle: 'Egoscope · Telegram linked',
  testTitle: 'Egoscope · Test message',
  capTitle: 'Egoscope · Daily cap reached',
  unlinkedTitle: 'Egoscope · Telegram not linked',
  urgentReason: 'The game starts before your quiet hours end.',

  eventLine: 'Event: {event}',
  newEventLine: 'New event: {event}',
  reportedAt: '{type}, reported by {outlet} on {published}',
  reportedUndated: '{type}, reported by {outlet}, date unknown',
  fromCalendar: '{type}, from the calendar, for the game of {game}',
  sensitiveEvent: 'sensitive event',
  gameAgainst: '{start}, against {opponent}',

  playerWithoutBacktest: '{player} ({team}) has no backtest yet.',
  noBacktestYetFor: '{player} has no backtest yet.',
  withoutTeam: 'without team',
  deadline: 'Deadline: expected game {game}, in {remaining}.',
  deadlineGame: 'Deadline: expected game {game}.',
  deadlineUnknown: 'Deadline: expected game unknown.',
  previousDeadline: 'Previous deadline: {at}.',
  previousDeadlineUnknown: 'Previous deadline: expected game unknown.',
  typeNotInRequest: 'Updating the request would include this type.',
  promptReady: 'The research prompt is ready.',
  gameStarted: 'the game has started; the request is still useful for the profile',
  reminderGame: 'Game in {lead}: {game}.',
  reminderConsequence:
    'Without an import before tip-off, this game gets no alert sheet; the event is still tracked.',

  profileFor: 'Profile for {type}: mean gap {gap}, range from {low} to {high}.',
  profileBelowThreshold: 'Profile for {type}: {label}',
  verdictLine: 'Verdict: {verdict}.',
  confidenceLine: 'Profile confidence: {confidence}.',
  trendLine:
    'General trend of the type, does not describe this player: mean gap {gap} over {k} valid {k|case|cases} of {p} {p|player|players}, range from {low} to {high}.',
  expectedGameLine: 'Expected game: {game}.',
  expectedGameUnknown: 'Expected game unknown',
  caveatsLine: 'Caveats: {caveats}.',
  smallSample: 'Small sample',
  effectDirection: 'Direction of the effect',
  knownContext: 'Known context',
  severalEvents: 'Several events',
  confidenceNearThreshold: 'Detection confidence near the threshold',
  datingToVerify: 'Dating to verify',
  incompleteOrEarlierVersion: 'Incomplete profile or earlier sheet version',
  lateSheet: 'Late sheet',
  typeNotCovered: 'Type not covered',
  confounderNotSeparable: 'Criterion switched off for this type',
  typeNotCoveredByBacktest: 'Type not covered by the backtest',
  supplementaryRequest: 'Supplementary request to do',

  gamePostponed: 'The game of {game} is postponed.',
  gameBroughtForward: 'The game of {game} is brought forward.',
  gameCanceled: 'The game of {game} is canceled.',
  playerDidNotPlay: '{player} did not play the game of {game}.',
  eventNoLongerApplies: 'This event no longer applies: {reason}.',
  sheetStatusLine: 'Sheet status: {status}.',

  resultFor: 'Result for {player}, game of {game}: {value}.',
  resultWithoutGame: 'Result for {player}: {value}.',
  provisional: 'provisional',
  indicative: 'indicative',
  recordedAfterTipOff: 'recorded after tip-off, does not count as a test',
  lateForecast: 'late forecast',
  categoryLine: 'Category: {category}.',
  confirmed: 'Confirmed',
  refuted: 'Refuted',
  neutral: 'Neutral',
  noForecast: 'No forecast',
  oneCaseAlone: 'One case alone proves nothing.',
  resultProfile: 'Profile: {gap} over {k} valid {k|case|cases}, range {low} to {high}, {verdict}',
  newVerdict: 'new verdict: {verdict}',
  verdictUnchanged: 'verdict unchanged',
  noBacktestYetCase:
    'no backtest yet: this case already counts in his profile, which rests only on his tracked cases',

  proposedName: 'Proposed name: {name}',
  proposedDefinition: 'Definition: {definition}',
  textNotKept: 'text not kept',
  proposedBy: 'Proposed by the detection of {at}, from {n} {n|article|articles}.',
  usedOnceValidated: 'A proposed type is used only once you validate it.',

  pressSourceDown: 'Press source down',
  collectionImpossible: 'Collection impossible',
  pressSourceSilent: 'Silent press source',
  quotaReachedFor: 'Quota reached — {service}',
  statsSourceUnavailable: 'Stats source unavailable',
  statsSourceFormatChanged: 'Stats source format changed',
  taskNotRun: 'Task not run',
  backupFailed: 'Backup failed',
  loginsRefused: 'Logins refused',
  exportReminder: 'Export reminder',
  incidentSince: 'Since {at}.',
  incidentAffected: 'Affected: {subjects}.',
  waitingArticles: 'Waiting articles: {n}.',
  nearestPlayer: 'Nearest player: {player}, next game {game}.',
  noNearestPlayer: 'No concerned player has a known next game.',
  plannedResume: 'Planned resume: {at}.',
  causeLimitReached: 'Cause: quota reached.',
  causeRefusedBeforeLimit:
    "Cause: refused before the declared limit: check the service's terms and update the limit.",
  causeNotAnswering: 'Cause: service not answering.',
  interruption: 'Interrupted from {start} to {end} ({duration}).',
  lastExport: 'Last full export: {at}.',
  noExportYet: 'No full export yet.',

  notReceived: 'Not received between {start} and {end}:',
  afterTipOffFact: '{fact} (after tip-off)',
  andMore: 'and {n} more',
  everythingInApp: 'Everything is in the app',
  linkedChat: 'Egoscope is linked to this chat.',
  linkedExplanation:
    'You will receive here the notifications turned on in settings. Nothing is done from Telegram: each message links to the app.',
  testSent: 'This is a test: notifications reach this chat. Sent {at}.',
  capReached:
    '{n} {n|message|messages} sent today. Nothing more will be sent before 00:00 {zone} tomorrow; everything stays in the app.',
  noLongerLinked: 'This chat is no longer linked to Egoscope',

  openRequest: 'Open the request',
  seeSheet: 'See sheet no. {n}',
  seeResult: 'See the result',
  validateOrReject: 'Validate or reject',
  seeSources: 'See the sources',
  seeJournal: 'See the journal',
  openExport: 'Open the export',
  openSettings: 'Open the notification settings',

  // The bounds of the messages: an approximate date as a bound (COL-21, COL-22), the profile
  // confidence in mid-sentence (glossary section 8.4), the facts left out (CL-TEL-14).
  reportedNoLaterThan: '{type}, reported by {outlet} no later than {published}',
  confidenceLow: 'low',
  confidenceMedium: 'medium',
  confidenceHigh: 'high',
  andMoreOnSheet: 'and {n} more on the sheet',
  incidentAffectedAndMore: 'Affected: {subjects}, and {n} more.',

  // What the app does while an incident lasts, and what the owner can do where he can act:
  // the last items of an incident message and its reminders (TEL-15)
  incidentMeanwhilePressSourceDown: 'The app tries this source again at each collection run.',
  incidentMeanwhileCollectionImpossible:
    'The app tries every source again at the next collection run.',
  incidentMeanwhilePressSourceSilent: 'The app keeps reading this source at each collection run.',
  incidentMeanwhileQuotaReached: 'The app waits for the quota to renew, then resumes on its own.',
  incidentMeanwhileStatsSourceUnavailable:
    'The app keeps trying the source and resumes the updates once it answers.',
  incidentMeanwhileStatsSourceSchemaChanged:
    'The app keeps reading the other statistics files and skips this one until it can read its new format.',
  incidentMeanwhileTaskNotRun:
    'The app has started the task without waiting for its next scheduled time.',
  incidentMeanwhileBackupFailed: 'The app tries again at the next scheduled backup.',
  incidentMeanwhileLoginsRefused:
    'The app refuses every login, even with the right password, until the block ends.',
  incidentOwnerPressSourceDown:
    'Check the address of its feed on the sources screen, or deactivate the source.',
  incidentOwnerPressSourceSilent: 'Check that the address of its feed is still the right one.',
  incidentOwnerBackupFailed:
    'Check the access to the backup storage and that its space is private.',
  incidentOwnerLoginsRefused:
    'If these login attempts were not yours, change your password once you can sign in.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
