/**
 * The fixed sentences of 02 Event taxonomy in English (glossary section 7) that only the
 * merge screen, /types/merge, reads, by name, in commented groups, one per screen or task,
 * each naming the requirements it serves. They are read under the keys of taxonomy.ts
 * (`taxonomy.<name>`), whose cap of lines they would pass.
 */
export const taxonomyTypesMergeSentences = {
  // The merge: the choice (TAX-27, CL-TAX-20, IHM-56): the types to merge and the surviving
  // type, the button that sends them, the empty state of fewer than two types to offer, the
  // title of the summary and each reason why a choice is refused, and the chosen types, the
  // surviving type first, with the link that changes the choice
  mergeTypesLegend: 'Types to merge',
  mergeTypesHint:
    'Choose two validated types or more. A type derived from the calendar takes part in no merge, so none is offered.',
  mergeSurvivorLegend: 'Surviving type',
  mergeSurvivorHint:
    'Choose it among the types to merge: it keeps its identifier, and the others are merged into it.',
  mergeChooseTypes: 'Choose these types',
  mergeNoCandidatesTitle: 'No types to merge',
  mergeNoCandidatesReason:
    'A merge needs two validated types or more that are not derived from the calendar. Validate a type on the Types screen to merge it.',
  mergeChoiceRefused: 'These types were not chosen',
  mergeTooFewTypes: 'Choose two types or more to merge.',
  mergeNoSurvivor: 'Choose the surviving type among the types to merge.',
  mergeSurvivorNotChosen:
    'The surviving type is not among the types to merge: tick it too, or choose another surviving type.',
  mergeTypeGone: 'One of the chosen types no longer exists: choose the types again.',
  mergeTypeNotValidated:
    '{type} is not a validated type, so it cannot be merged: choose another type.',
  mergeTypeCalendarDerived:
    '{type} is derived from the calendar and takes part in no merge: choose another type.',
  mergeCheckUnavailable: 'The app cannot check this choice right now: try again in a few minutes.',
  mergeChosenTypes: 'Chosen types',
  mergeAbsorbedTypes: 'Absorbed types',
  mergeChangeChoice: 'Change the choice',

  // The merge: the save and its result (TAX-27, TAX-25, TAX-26, CL-TAX-08, CL-IHM-18): what the
  // merged sheet and its dating rule are, the two questions and one left without an answer,
  // the button, the title of the summary, the refusals that the choice does not have, and
  // the result: each absorbed type, the new version and the events to review
  mergeSheetIntro:
    'Write the sheet of the merged type: it starts from the sheet of the surviving type and becomes its next version.',
  mergeDatingIntro: 'Write one rule that dates the events of every chosen type.',
  mergeCoversUnion:
    'Does the merged sheet cover at least everything that the sheets of the chosen types cover?',
  mergeCoversMore: 'Does the merged sheet also cover facts that none of these sheets covers?',
  mergeAnswerMissing: 'Answer yes or no: {question}',
  mergeSave: 'Merge these types',
  mergeRefused: 'These types were not merged',
  mergeSurvivorAbsorbed: 'The surviving type cannot be merged into itself: choose the types again.',
  mergeTypeTwice: '{type} is chosen twice: choose the types again.',
  mergeUnavailable: 'The app cannot merge these types right now: try again in a few minutes.',
  mergeDone: 'The types are merged.',
  mergeTypeMerged: '{type} is merged into {survivor}.',
  mergeNewVersion: 'The sheet of {type} is now at version {version}.',
  mergeEventsToReview: '{type} now has {n} {n|event|events} to review.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
