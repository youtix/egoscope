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

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
