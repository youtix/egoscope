/**
 * The fixed sentences of 12 Interface and access in English (glossary section 7) that only
 * the settings screens read, by name, in commented groups, one per screen or task, each
 * naming the requirements it serves. They are read under the keys of interface.ts
 * (`interface.<name>`), whose cap of lines they would pass.
 */
export const interfaceSettingsSentences = {
  // The display settings, /settings/display (IHM-14, IHM-44, TRV-27, CL-IHM-05): the time
  // zone, each zone of its list by its name and identifier, the button that opens the
  // announcement and why it is unavailable; the announcement, its line for each local-time
  // schedule in the new zone, each task named by its label of glossary section 9.1, and, in
  // Lot 2, the reminder of CA-TRV-40 (CL-TRV-09); the saves, their refusals and the last
  // change; the research tool address (no tool named, Q-02); and Home's offer to adopt the
  // device's zone, with its two actions
  timeZone: 'Time zone',
  zoneOption: '{name}, zone {zone}',
  changeTimeZone: 'Change the time zone',
  zoneUnchanged: 'Choose another zone to change it.',
  timeZoneChangeTitle: 'Change the time zone to {zone}?',
  timeZoneChangeDescription: 'The scheduled tasks move with the zone and keep their clock times:',
  statisticsUpdateSchedule:
    'Schedule and statistics update from {start}, with its cut-off at {cutoff} {zone}',
  purgeSchedule: 'Data purge at {time} {zone}',
  backupSchedule: 'Backup {day} at {time} {zone}',
  collectionSchedule: 'News collection at {times} {zone}',
  detectionSchedule: 'Event detection after each news collection',
  collectionTimesReminder:
    'The collection times set the share of tracked cases recorded before tip-off.',
  saveTimeZone: 'Save the new time zone',
  keepTimeZone: 'Keep the current time zone',
  timeZoneNotSaved: 'The time zone was not saved',
  timeZoneSaved: 'Time zone saved',
  chooseListedZone: 'Choose a time zone from the list.',
  zoneLastChanged: 'Time zone last changed',
  neverChanged: 'Never changed',
  settingNotSaved: 'The app cannot save this setting right now: try again in a few minutes.',
  researchToolAddress: 'Research tool address',
  researchToolAddressHint:
    'Optional: the https address of the research tool you use, which a backtest request opens. Leave the field empty to have none.',
  saveResearchToolAddress: 'Save the address',
  researchToolAddressNotSaved: 'The research tool address was not saved',
  researchToolAddressSaved: 'Research tool address saved',
  timeZoneOffer: 'This device is set to {zone}, and the app shows times in {setting}.',
  switchToZone: 'Switch to {zone}',
  keepZone: 'Keep {zone}',

  // The settings hub, /settings (IHM-37, CL-IHM-09): one sentence and one link for each
  // section, Notifications in Lot 2 only, and Help, which the hub links to; and the account
  // settings, /settings/account (IHM-08, IHM-09, TRV-60, TRV-63, CL-IHM-10, CL-TRV-15): the
  // password change with its minimum length and the logout of the other devices, its
  // outcome, the procedure for a forgotten password, the two logouts, the warning before a
  // logout that would erase a draft not yet sent, the warning when the device could not look for
  // drafts, the logouts unavailable until the device has read its drafts, and a logout the
  // server cannot make
  accountSummary: 'Change your password, or log out of this device or of all devices.',
  openAccount: 'Open the account settings',
  displaySummary: 'Choose the time zone of every date and time, and your research tool address.',
  openDisplay: 'Open the display settings',
  parametersSummary: 'Read and adjust each parameter of the app, with its default value.',
  openParameters: 'Open the parameters',
  notificationsSummary: 'Link your Telegram chat and choose the messages it receives.',
  openNotifications: 'Open the notification settings',
  helpSummary:
    'Install the app, read the glossary, reopen the getting-started guide, or find the documentation and the version.',
  openHelp: 'Open Help',
  currentPassword: 'Current password',
  passwordChangeHint:
    'Use at least {k} {k|character|characters}. Saving a new password logs out every other device.',
  passwordChanged: 'Password saved: every other device is logged out.',
  forgottenPassword: 'Forgotten password',
  forgottenPasswordProcedure:
    'If you forget your password, put a new initial password in INITIAL_PASSWORD, in the deployment configuration, and redeploy the app, as the installation guide describes. Then log in with that initial password and choose a new one. There is no recovery by email.',
  logout: 'Logout',
  logOutHint:
    'Logging out erases what this device keeps for you, its copies of screens and its drafts. Logging out of all devices also ends your session on every other device, which erases its data at its next contact.',
  logOut: 'Log out',
  logOutEverywhere: 'Log out of all devices',
  logOutTitle: 'Log out of this device?',
  logOutEverywhereTitle: 'Log out of all devices?',
  unsentDraftWarning:
    'This device holds a draft that has not reached the server yet: logging out erases it. Drafts already on the server stay retrievable from their request.',
  eraseDraftAndLogOut: 'Erase the draft and log out',
  uncheckedDraftsWarning:
    'This device could not look for drafts that have not reached the server yet: logging out erases any it holds. Drafts already on the server stay retrievable from their request.',
  eraseAnyDraftAndLogOut: 'Erase any draft and log out',
  stayLoggedIn: 'Stay logged in',
  readingDrafts:
    'Unavailable for a moment: the app is looking on this device for drafts that have not reached the server yet.',
  stillLoggedIn: 'You are still logged in',
  logOutNotDone: 'The app cannot log you out right now: try again in a few minutes.',

  // The Telegram link of the notification settings, /settings/notifications (TEL-28, TEL-30,
  // TEL-32): its title; the sentence of each state; the last successful send, or that none is
  // on record, which stays true after an unlinking empties it, and the failed messages; the
  // unlinking, its confirmation and its outcome; and what the app cannot read or do
  telegramLink: 'Telegram link',
  telegramNotLinked:
    'Telegram not linked: the app sends no message, and the rest of the app works as usual.',
  telegramCodeValidUntil: 'The link code is valid until {date}.',
  telegramSendsToChat: 'The app sends its messages to the linked chat.',
  telegramOtherCodeWaits:
    'A link code is waiting: if another chat confirms it before {date}, it takes the place of this one.',
  telegramNothingSent: 'Nothing is sent: link a chat again to receive the messages.',
  telegramLastSend: 'Last successful send',
  telegramNoSend: 'None on record',
  telegramFailedMessages: 'Failed messages',
  unlinkTelegram: 'Unlink',
  unlinkTelegramTitle: 'Unlink Telegram?',
  unlinkTelegramDescription:
    'All sending stops, the messages not sent yet are discarded, and a link code that waits is cancelled. You can link a chat again.',
  unlinkTelegramConfirm: 'Unlink Telegram',
  keepTelegramLink: 'Keep the link',
  telegramUnlinked: 'Telegram unlinked: the app sends no message any more.',
  telegramAlreadyUnlinked: 'Telegram was already unlinked.',
  telegramNotUnlinked: 'Telegram was not unlinked',
  telegramUnlinkNotDone: 'The app cannot unlink Telegram right now: try again in a few minutes.',
  telegramLinkNotRead:
    'The app cannot read the Telegram link right now: try again in a few minutes.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
