/**
 * The fixed sentences of 06 Research-result import in English (glossary section 7) that only
 * the preview and the summary of the import screen, /backtests/[requestId]/import, read, by
 * name, in commented groups, one per screen or task, each naming the requirements it serves.
 * They are read under the keys of imports.ts (`imports.<name>`), whose cap of lines they
 * would pass.
 */
export const importsPreviewSentences = {
  // The import summary: its title, the correction message that the tab no longer holds, what
  // this import covers of each type, the request to do that the supplement would update, and
  // the statistics that a quota holds back, that no source gives or whose seasons are not
  // known yet (IMP-10, IMP-21, IMP-35, BKT-07, STA-41, IHM-30, CL-IMP-04, CL-BKT-26)
  importSummaryTitle: 'Summary',
  importSummaryMessageNotKept:
    'The app keeps no copy of the correction message: paste the result and check it again to get it.',
  importSummaryCovered: 'Covered by this import from {start} to {end}',
  importSummaryNotCovered: 'Not covered by this import',
  importSummaryUpdateRequest:
    'The player already has a request to do: update it to take in this supplement.',
  importSummaryResumption:
    'The quota of the stats source holds the career fetch back: it resumes on {at}.',
  importSummaryNoStatsSource:
    'The stats source is not set up, so no statistics are fetched: set up its access first.',
  importSummaryNoSeasonKnown:
    'No season of this player is known yet: open this summary again after the next statistics update.',

  // The preview: the advice to correct first, the correction message with its button and its
  // confirmation, a result refused whole with the requests to open instead, the summary with
  // its tally, a result without any event, and the warnings on the whole result (IMP-07,
  // IMP-20 to IMP-22, IMP-24, IMP-29, IHM-29, IHM-43, CL-IMP-32, 06 edge cases)
  correctFirst:
    '{k} {k|event is|events are} refused: correct {k|it|them} first. Copy the correction message, send it to the AI, then paste its corrected result.',
  correctionMessage: 'Correction message',
  copyCorrectionMessage: 'Copy the correction message',
  correctionMessageCopied:
    'Correction message copied: paste it into your conversation with the AI.',
  resultRefused: 'This result cannot be imported',
  openRequest: 'Open request {reference}',
  noRequestToOpen: 'This player has no backtest request to open.',
  previewTitle: 'Preview',
  resultPlayer: 'Player named in the result',
  importMode: 'Mode',
  formatVersion: 'Format version',
  eventsToAdd: 'To add',
  eventsWithWarning: '{k}, of which {m} with a warning',
  sourcesAttached: 'Sources added to existing events',
  awaitingTypeChoice: 'Awaiting a choice of type',
  eventsDeleted: 'Existing events deleted',
  eventsCorrectedByHand: '{k}, of which {m} corrected by hand',
  noNewEvent: 'no new event',
  emptyResult:
    'This result holds no event. An empty history over several seasons is unusual for a much-covered player: check that the research covered the whole period.',
  resultWarnings: '{k} {k|warning|warnings} on the whole result',

  // preview form: the update that a changed choice puts in the place of the save, with why;
  // the titles of a refused update and of a refused save; and a preview that a save found out
  // of date, whose result is now refused whole, with the number of its blocking errors
  // (IMP-09, IHM-29, IHM-58, CL-IHM-18)
  previewFormUpdate: 'Update the preview',
  previewFormChanged: 'A choice has changed: update the preview to see what a save would do.',
  previewFormNotUpdated: 'The preview was not updated',
  previewFormNotSaved: 'The result was not saved',
  previewFormNowRefused:
    'This changed on another device or in a scheduled task, and the whole result is now refused: nothing of it can be saved.',
  previewFormBlockingErrors: '{k} blocking {k|error|errors}, listed below',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
