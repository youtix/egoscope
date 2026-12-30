/**
 * The fixed sentences of 02 Event taxonomy in English (glossary section 7) that only the
 * screen of the events to review reads, by name, in commented groups, one per screen or
 * task, each naming the requirements it serves. They are read under the keys of
 * taxonomy.ts (`taxonomy.<name>`), whose cap of lines they would pass. The link to the type
 * sheet is not here: the screen reads `taxonomy.validationOpenTypeSheet`. Neither are the
 * title and the button of the second question of an erasure: the screen reads those of the
 * withdrawal, `sensitiveData.withdrawalSecondTitle` and `sensitiveData.withdrawalForGood`.
 */
export const taxonomyTypeReviewEventsSentences = {
  // The events to review, /types/[typeId]/review-events (TAX-25, TAX-26, TAX-29, CL-TAX-07,
  // CL-TAX-09, CL-TAX-20, CL-TAX-22, IHM-56): what the list is for, by the mark of its
  // events; each event's link to its page; the choices of an event to requalify and of an
  // event to distribute, their fields and buttons; the confirmation of an erasure, which is
  // permanent and counted on the type sheet; the refusals of a choice; an event that another
  // device settled or marked otherwise meanwhile (CL-IHM-18); and the empty list
  reviewIntroRequalify:
    'The sheet of this type changed: judge each of these events against its version in force, and keep it, give it another validated type or erase it.',
  reviewIntroDistribute:
    'This type was split: give each of its events one of the new types, or erase it if it fits none.',
  reviewOpenEvent: 'Read the event',
  reviewChoiceLegend: 'Does this event fit the version in force?',
  reviewTargetType: 'Validated type',
  reviewNewType: 'New type',
  reviewChooseType: 'Choose a type',
  reviewNoOtherType:
    'No other validated research type can take this event: it conforms, or it is erased.',
  reviewSaveChoice: 'Save the choice',
  reviewDistribute: 'Give the event this type',
  reviewNoSplitType:
    'None of the types that this type was split into is validated any more: reactivate one of them from its type sheet to give it the event.',
  reviewFitsNone: 'Fits none of the new types',
  reviewEraseHint:
    'The event is erased as a withdrawal erases it, with its case unless another event shares it, and counted on the type sheet.',
  reviewErase: 'Erase the event',
  reviewEraseTitle: 'Erase this event?',
  reviewEraseDescription:
    'The event is erased for good, with its case unless another event shares it, and the erasure is counted on the type sheet of this version.',
  reviewEraseContinue: 'Continue erasing',
  reviewEraseSecondDescription:
    'An erased event cannot be brought back. The other events of the player stay as they are.',
  reviewNotSaved: 'The choice was not saved',
  reviewChoiceSaved: 'The choice is saved.',
  reviewChoiceMissing: 'Choose whether the event conforms or goes to another validated type.',
  reviewTargetMissing: 'Choose the type that the event goes to.',
  reviewOwnType: 'Choose a validated type other than the type of the event.',
  reviewCalendarDerivedType:
    'A calendar-derived type takes no event by hand: choose a research type.',
  reviewNotAmongSplitTypes: 'Choose one of the types that this type was split into.',
  reviewTypeNotValidated: 'This type is no longer validated: choose another one.',
  reviewEventGone: 'This event no longer exists: it was erased meanwhile, so it needs no choice.',
  reviewAlreadySettled: 'This event is already settled: read it to see the type it now has.',
  reviewSettledElsewhere: 'This event is settled: it needs no choice any more.',
  reviewMovedElsewhere:
    'This event now waits for another choice: open the list of the type it now has to make it.',
  reviewOpenList: 'Open its list of events to review',
  reviewUnavailable: 'The choice cannot be saved right now: try again in a few minutes.',
  reviewListUnavailable:
    'The events to review cannot be read right now: try again in a few minutes.',
  reviewEmptyTitle: 'No events to review',
  reviewEmptyReason:
    'No change of this type left an event to requalify or to distribute: the type sheet shows its versions and their counts.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
