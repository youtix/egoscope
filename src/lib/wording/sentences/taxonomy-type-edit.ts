/**
 * The fixed sentences of 02 Event taxonomy in English (glossary section 7) that only the
 * edit screen of a type, /types/[typeId]/edit, reads, by name, in commented groups, one per
 * screen or task, each naming the requirements it serves. They are read under the keys of
 * taxonomy.ts (`taxonomy.<name>`), whose cap of lines they would pass. The link to the type's
 * sheet is not here: the screen reads `taxonomy.validationOpenTypeSheet`.
 */
export const taxonomyTypeEditSentences = {
  // The edit screen of a type (TAX-01, TAX-20, TAX-21, TAX-22, TAX-24, TAX-25, CL-TAX-20,
  // CL-IHM-18, IHM-15): the lead above the form, whose two terms open their definitions;
  // why a rejected or withdrawn type offers no edit; the buttons, the steps and the fields of
  // the qualification; the refusals that no field explains; and what each accepted save
  // says, the counts written by `formatCount`
  editLeadProposal: 'A proposal changes freely: saving it creates no version.',
  editLeadValidated:
    'Saving a change asks you to qualify it: only a substantive change creates a new version.',
  editLeadDatingRule:
    'Once the type is validated, a change to it, to the definition, to a criterion or to the coverage threshold is preset as substantive.',
  noEditTitle: 'This type cannot be edited',
  noEditRejected: 'A rejected proposal keeps its sheet: reopen it to edit it again.',
  noEditWithdrawn: 'A withdrawn type keeps its sheet: reactivate it to modify it again.',
  saveProposal: 'Save the proposal',
  proposalNotSaved: 'The proposal was not saved',
  qualifyChange: 'Qualify the change',
  saveChange: 'Save the change',
  changeNotSaved: 'The change was not saved',
  presetFormal:
    'Preset as formal: the definition, the criteria, the dating rule and the coverage threshold are unchanged.',
  presetSubstantive:
    'Preset as substantive: the definition, a criterion, the dating rule or the coverage threshold changed.',
  presetChanged:
    'The sheet changed since the kind of change was preset, so nothing was saved: check the new preset, then save again.',
  changeScope: 'Scope of the change',
  changeScopeHint: 'Needed for a substantive change only.',
  changeScopeRequired:
    'Choose whether the substantive change broadens the type, narrows it or both.',
  changeReason: 'Reason for the change',
  changeReasonRequired: 'Enter the reason for the change.',
  typeGone: 'This type no longer exists, so nothing was saved: go back to the list of types.',
  typeStatusChanged:
    'This type is now {status}, so nothing was saved: reload the screen to see it as it stands.',
  editUnavailable: 'Nothing was saved because the server cannot be reached: try again later.',
  proposalSaved: 'Proposal saved. It still has no version.',
  formalChangeSaved: 'Formal change saved, without a new version.',
  substantiveChangeSaved: 'Substantive change saved as version {version}.',
  supplementsProposed:
    '{count} supplementary {count|request|requests} proposed for the players whose backtest does not cover the broadened type.',
  eventsToRequalify: '{count} {count|event|events} to requalify under the new version.',
  reviewEvents: 'Review the events to requalify',
  derivationRunsAgain:
    'The derivation from the calendar runs again, giving every event of the type the new version.',

  // The switched-off criterion of a validated type (TAX-01, IHM-37, CL-TAX-17, CL-IHM-12,
  // CL-IHM-18): the second form of the edit screen, its confirmation, which also says what
  // becomes of the sheet typed above, and what an accepted save says
  switchCriterionTitle: 'Switch off a doubtful-case criterion',
  switchCriterionHint:
    'A criterion switched off excludes no case of this type, whose profiles then carry a permanent warning.',
  saveCriterion: 'Save the criterion',
  switchCriterionConfirmTitle: 'Change the criterion switched off?',
  switchCriterionLosesSheet: 'What you typed in the sheet above and did not save will be lost.',
  criterionSaved: 'Criterion saved.',
  criterionInForce: 'This value is already in force, so nothing changed.',

  // The supplements after a broadening (TAX-24, BKT-05, CL-BKT-25): the introduction of the
  // list, true of a backtest that lacks the type and of one that covers it only under an
  // earlier version of its sheet, and the success of an acceptance
  broadeningSupplementsIntro:
    'The imported backtest of these players does not cover this type as its sheet now defines it: each line says how to research it.',
  supplementCreated: 'Supplement accepted: the supplementary request is ready to do.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
