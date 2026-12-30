/**
 * The fixed sentences of 06 Research-result import in English (glossary section 7), by
 * name, in commented groups, one per screen or task, each naming the requirements it
 * serves.
 */
export const importsSentences = {
  // The import actions: a form of the preview that cannot be read (IMP-03, IMP-22)
  importActionFormUnreadable:
    'Your choices could not be read: check the result again, then make them again.',

  // The recovery notice of a cut result, by where the cut fell, {lost} naming the lists
  // that it lost, and the label of the save button that accepts the recovery (IMP-05,
  // CL-IMP-18, coordinator decision of 20 November)
  recoveryDuringEvents:
    'The answer stops during event {n}. {k} complete {k|event|events} can be recovered: the covered period then ends on {date}, and {lost}. To get the rest instead, copy the correction message for the AI.',
  recoveryAfterEvents:
    'The answer stops after its events. Its {k} {k|event is|events are all} complete and can be recovered: the covered period stays as declared, and {lost}. To get the rest instead, copy the correction message for the AI.',
  recoveryAfterEventsNothingLost:
    'The answer stops after its events. Its {k} {k|event is|events are all} complete and can be recovered: the covered period stays as declared, and nothing is lost.',
  leadsAndLimitationsLost: 'the leads and limitations are lost',
  leadsLost: 'the leads are lost',
  limitationsLost: 'the limitations are lost',
  nothingElseLost: 'nothing else is lost',
  saveRecoveredEvents: 'Save {k} recovered {k|event|events}',
  saveRecoveredResult: 'Save the recovered result',

  // The save of an import preview: its label, why it is unavailable, the boxes that it asks
  // for, and the dialog of the events once withdrawn and of a replacement (IHM-29, IMP-07 to
  // IMP-09, IMP-24, IMP-29, CL-IMP-28, CL-IMP-32)
  saveGateSave: 'Save',
  saveGateAccepted: 'Save accepted events',
  saveGateRefused:
    'The whole result is refused, so nothing can be saved: do what its error message says first.',
  saveGateAwaitingTypes:
    '{n} {n|event awaits its type|events await their type}: choose {n|it|each} first.',
  saveGateAwaitingAnswers:
    '{n} {n|event awaits|events await} your answer on a possible duplicate: give {n|it|each} first.',
  saveGateUnconfirmed: 'Check each box above to confirm, then save.',
  saveGatePartialImport:
    '{n} refused {n|event|events} will be missing from the backtest until {n|it is|they are} corrected and imported again',
  saveGateCanceledRequest: 'This request was canceled on {date}: import anyway?',
  saveGateNotNamed: 'This result does not clearly name this request and its player.',
  saveGateFormerIdentifier:
    'This result carries the identifier of a player whose data were deleted.',
  saveGateAttach: 'Attach this result to request {reference}',
  saveGateTitle: 'Save this import?',
  saveGateAdds: 'This save adds {n} {n|event|events}.',
  saveGateWithdrawals:
    '{n} of the events to record {n|matches|match} an event you withdrew. Recording {n|it takes that withdrawal|them takes those withdrawals} back.',
  saveGateBack: 'Back to the preview',
  saveGateReplaceContinue: 'Continue to the replacement',
  saveGateReplaceTitle: 'Replace the recorded events?',
  saveGateReplace:
    'This replacement deletes {n} historical {n|event|events}. None was corrected by hand. This cannot be undone.',
  saveGateReplaceCorrected:
    'This replacement deletes {n} historical {n|event|events}. {k} {k|was|were} corrected by hand: {k|its|their} corrections are lost. This cannot be undone.',
  saveGateReplaceConfirm: 'Replace and save',

  // The paste area of the import screen: its labels, what it says of the clipboard, the file
  // and the text received, and the confirmation of discarding the draft (IMP-02, IHM-28,
  // IHM-42, IHM-58, CL-IMP-27)
  pasteAreaLabel: 'Pasted text',
  pasteButton: 'Paste',
  chooseTextFile: 'Choose a text file',
  clipboardRefused:
    'Your phone did not allow reading the clipboard. Press and hold in the field, then choose Paste.',
  fileTooLarge: 'This file is {size} MB, over the {limit} MB limit: choose a smaller text file.',
  fileUnreadable: 'This file could not be read as text: choose another file or paste the text.',
  charactersReceived: '{k} {k|character|characters} received',
  endOfText: 'End of the text',
  checkButton: 'Check',
  clearButton: 'Clear',
  checkNeedsText: 'Paste the result first.',
  checkFailedTitle: 'The text could not be checked',
  discardDraftButton: 'Discard draft',
  discardDraftTitle: 'Discard this draft?',
  discardDraftDescription:
    'The pasted text is deleted from this device and from the app. This cannot be undone.',
  keepDraft: 'Keep the draft',
  discardDraftContinue: 'Continue discarding',
  discardDraftSecondTitle: 'Discard the draft for good?',
  discardDraftSecondDescription:
    'Once discarded, the pasted text is gone: only pasting it again brings it back.',
  discardDraftForGood: 'Discard the draft for good',
  discardNeedsNetwork:
    'The draft can only be discarded while you are online. Connect, then try again.',
  discardFailedTitle: 'The draft was not discarded',
  loadingDraft: 'Loading the draft',

  // The owner's choices on a preview: the mode, the type of an event whose type was split,
  // the answers on duplicates, the event not recorded as sensitive data, and the spot check
  // of the sources with the mark of an inconsistent one (IMP-11, IMP-23, IMP-25, IMP-26,
  // IMP-28, IMP-37, TAX-30, CL-IMP-28)
  choiceMode: 'How do you want to import this result?',
  choiceSplitType: 'The type of this event was split: which new type does it take?',
  choiceSplitIgnore: 'Ignore this event',
  choiceSplitAgain: 'Choose again',
  choiceDuplicate: 'Do these two events report the same fact?',
  choiceDistinctHint: 'Adds this event all the same, beside the saved one.',
  choiceDecline: "Don't record — sensitive data",
  choiceSpotCheckHint:
    'Optional: open these sources and say whether each is consistent with its event. You can save without it.',
  choiceOpenSource: 'Open source {k} of event {n}',
  choiceSourceUnreadable: 'This address cannot be opened: {url}',
  choiceSourceVerdict: 'Event {n}, source {k}',
  choiceCorrectFirst:
    'A source is inconsistent with its event: correct the result before you save it.',
  choiceInconsistentSource: 'Inconsistent source',

  // The historical block of the event page: its title and labels, the words of the {field}
  // of a text warning, the source that a warning concerns, the marks of its sources, and the deletion with its reason, its
  // precision, the reminder about the game that followed, its two questions and its
  // refusals (IMP-17, IMP-19, IMP-23, IMP-31, IMP-33, CA-IMP-20, CL-IMP-02)
  importDetails: 'Import details',
  unverifiedNote: 'Not verified',
  originImport: 'Origin import',
  importNumber: 'Import no. {n}',
  sourceImports: 'Imports that added sources',
  importWarnings: 'Import warnings',
  otherEvent: 'another event',
  warningFieldDescription: 'description',
  warningFieldUnverifiedNote: 'unverified note',
  warningFieldContextDetail: 'context detail',
  warningFieldOutlet: 'outlet',
  warningFieldTitle: 'title',
  warningOnSource: '{warning} (source {n} as pasted)',
  linkCheck: 'Link check',
  spotCheck: 'Spot check',
  sourceMark: 'Source {n}: {mark}',
  deleteEvent: 'Delete',
  deletionReason: 'Reason',
  deletionReminder: 'An event is never deleted because of the game that followed it.',
  deletionDetail: 'Precision',
  deletionDetailHint: 'Required for the reason Other: say in a few words why.',
  deleteEventTitle: 'Delete this event?',
  deleteEventDescription:
    "The event leaves the counts, and the player's profiles of its type are calculated again. Its case goes with it when it holds no other event. The import history keeps a trace of the deletion.",
  deleteEventContinue: 'Continue deleting',
  keepEvent: 'Keep the event',
  deleteEventSecondTitle: 'Delete this event for good?',
  deleteEventSecondDescription:
    'A deleted event cannot be brought back: only a new import can add it again.',
  deleteEventForGood: 'Delete the event for good',
  eventNotDeleted: 'The event was not deleted',
  eventDeleted: 'The event is deleted.',
  deletionReasonMissing: 'Choose a reason for the deletion from the list.',
  deletionDetailMissing: 'Write a short precision: the reason Other requires one.',
  deletionDetailTooLong:
    'The precision has {length} characters, more than the maximum of {max}: shorten it.',
  deletionDetailQuotationMark: 'The precision contains a quotation mark ({character}): remove it.',
  eventNotHistorical:
    'Only an event that an import brought can be deleted here: open the event page again to see what it offers.',
  eventGone:
    "This event no longer exists: it was deleted or withdrawn elsewhere. Open the player's page to see his events.",
  deletionUnavailable: 'The event cannot be deleted right now: try again in a few minutes.',

  // The events of the import preview: the title, the reminders of what only reading can
  // check, {title} and count of a block, the heading of an event, alone or in a pair with
  // the event it resembles, the types it may take, its context detail, which is never
  // kept, and its flag (IMP-14, IMP-17, IMP-19, IMP-22, IMP-25, IMP-26, DSN-24, CL-IMP-28)
  previewEventsTitle: 'Events of the result',
  previewEventReadingRules:
    'Only reading can check the descriptions: each names nobody but the player, gives no private, health or legal detail, and holds no quotation and no judgment. If one does not comply, have the AI correct it before you save.',
  previewEventPressOnly:
    'Only published press articles are admitted as sources, which the app cannot always check.',
  previewEventChecksLimit:
    'These checks do not show that an article exists or says what the result claims.',
  previewEventBlock: '{title}: {n} {n|event|events}',
  previewEventNumber: 'Event {n}',
  previewEventInResult: 'Event {n} in this result',
  previewEventSaved: 'Already saved',
  previewEventTypeToChoose: 'Awaiting your choice: {types}',
  previewEventContextDetail: 'Context detail, not kept',
  previewEventFlagged: 'Matches an event you withdrew',

  // The event correction, /events/[eventId]/edit (IMP-32, CL-IMP-31, CL-IMP-37, ADR 0015,
  // CL-IHM-21): the fields of a historical event and of its sources, and the save; a refused
  // change, in the import's own words for what is wrong followed by the fix of the
  // correction (coordinator decision B-1 of 2 December); the field errors of events; and why
  // a correction cannot be saved at all
  correctionPublicDate: 'Public date',
  correctionDate: 'Date',
  correctionTime: 'Time',
  correctionTimeHint: 'Optional, written HH:MM. 00:00 is a time like any other.',
  correctionZone: 'Time zone',
  correctionZoneHint: 'For a time, a zone such as America/New_York. Leave empty for {zone}.',
  correctionSource: 'Source {n}',
  correctionAddSource: 'Add a source',
  correctionRemoveSource: 'Remove source {n}',
  correctionKeepOneSource: 'An event keeps at least one source.',
  correctionUnverifiedNote: 'Unverified note',
  correctionSave: 'Save the correction',
  correctionSaved: 'The correction is saved.',
  correctionNotSaved: 'The correction was not saved',
  correctionRefused: 'This change is refused: {problem} {fix}',
  correctionFixType: 'Choose a validated type, then save again.',
  correctionFixPublicDate: 'Correct the public date, then save again.',
  correctionFixDescription: 'Correct the description, then save again.',
  correctionFixSources:
    'Add a dated article of the public press, with its full address, then save again.',
  correctionFixSource: 'Correct or remove source {n}, then save again.',
  correctionTooManySources:
    'This change is refused: an event keeps at most {k} {k|source|sources}. Remove one, then save again.',
  correctionFieldsRefused: 'Correct the fields marked below, then save again.',
  correctionTypeNotValidated:
    'This type is not validated: choose a validated type, then save again.',
  correctionTextRequired: 'This text is empty: write it, then save again.',
  correctionTextTooLong:
    'This text has {k} {k|character|characters}, more than the maximum of {max}: shorten it, then save again.',
  correctionTextQuotationMark:
    'This text contains a quotation mark ({character}): summarize what was said instead, then save again.',
  correctionPlayerNotFollowed:
    'The player of this event is no longer followed: his events can no longer be corrected.',
  correctionContextOnly:
    'Only the context of this event can be corrected: change its return from injury or its game stakes.',
  correctionDetectedEvent:
    'This event was detected in the press: correct it with the detected events.',
  correctionUnavailable:
    'The app cannot save this correction right now: try again in a few minutes.',

  // The coverage, the leads and the limitations of the import preview: the retained coverage
  // and its gaps, the events to add by type and season, and what the AI declared, with what
  // each says when it is empty (IMP-22, IHM-56, CL-IMP-09, CL-IMP-36)
  previewCoverageCovered: 'Covered',
  previewCoverageGaps: 'Gaps',
  previewCoverageNothingCovered:
    'Nothing requested is covered: paste a result whose research covers a requested type and period.',
  previewCoverageNoGap: 'No gap: everything requested is covered.',
  previewCoverageDistribution: 'Events to add by type and season',
  previewCoverageSeasonToConfirm: 'season to confirm: {earlier} or {later}',
  previewCoverageSeasonsUnknown: 'No event to add, and its seasons are not known yet.',
  previewCoverageNothingToAdd:
    'There is nothing to add: paste a result with new events to see them by type and season.',
  previewCoverageLeadsAndLimitations: 'Leads and limitations',
  previewCoverageUnverifiedLeads: 'Unverified leads',
  previewCoverageTypeAsWritten: 'Type as written',
  previewCoveragePeriod: 'Approximate period',
  previewCoverageLeadReason: 'Reason',
  previewCoverageNoLead: 'No unverified lead: the AI declared none that can be shown.',
  previewCoverageLimitations: 'Limitations',
  previewCoverageNoLimitation: 'No limitation: the AI declared none that can be shown.',

  // The import screen: the name of the part that shows the preview of the result just checked
  // (IHM-29)
  importScreenPreview: 'Result of the check',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
