// The sets of glossary section 4.1 that the screens of news collection and event detection
// show (03 News collection, 04 Event detection), in the shape of `VALUE_LABELS`, which takes
// them whole: each set by the glossary's type name, with the UI label of each value in the
// order of its table. They sit in a file of their own so that value-labels.ts stays within
// its size.

/** The sets of glossary section 4.1 of news collection and event detection, by type name: code value, UI label. */
export const DETECTION_VALUE_LABELS = {
  // --- The detection journal (DET-43, DET-56, CL-DET-07, CL-DET-24) ---------------------
  DismissalReason: [
    ['not_an_event', 'Not an event'],
    ['no_validated_type_fits', 'Fits no validated type'],
    ['old_fact', 'Old fact'],
    ['non_public_or_unverifiable', 'Non-public or unverifiable information'],
    ['duplicate_of_historical_event', 'Duplicate of a historical event'],
    ['other', 'Other'],
  ],
  ClassificationOrigin: [
    ['model', 'Model'],
    ['user', 'You'],
  ],
  // --- The collection journal (COL-48, COL-49, CA-COL-25, CL-COL-07) ---------------------
  CollectionRunOrigin: [
    ['scheduled', 'Scheduled'],
    ['on_demand', 'On demand'],
  ],
  SourceReadOutcome: [
    ['success', 'Succeeded'],
    ['failure', 'Failed'],
  ],
  SourceReadFailureReason: [
    ['unreachable', 'The feed could not be reached'],
    ['error_response', 'The feed answered with an error'],
    ['requires_identification', 'The feed asks for an identification'],
    ['unreadable', "The feed's content could not be read"],
    ['not_a_feed', 'The address no longer leads to a news feed'],
  ],
  // --- The fate of an article (DET-54, DET-49, CL-DET-12) -------------------------------
  NotRelevantReason: [
    ['no_followed_player', 'No followed player'],
    ['no_fact', 'No fact'],
    ['below_threshold', 'Below threshold'],
    ['old_fact', 'Old fact'],
    ['already_reported_by_backtest', 'Already reported by a backtest'],
    ['type_rejected_or_withdrawn', 'Type rejected or withdrawn'],
    ['proposal_rejected', 'Proposal rejected'],
    ['detached_by_user', 'Detached by you'],
    ['below_coverage_threshold', 'Below the coverage threshold'],
  ],
  PartRecognition: [
    ['prefilter', 'Found by the prefilter'],
    ['owner', 'Added by you'],
  ],
  FactOutcome: [
    ['attached', 'Attached'],
    ['linked_to_proposal', 'Linked to a proposal'],
    ['not_relevant', 'Not relevant'],
    ['superseded', 'Superseded'],
  ],
} as const;
