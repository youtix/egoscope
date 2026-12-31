// The sets of glossary section 4.1 that the sections of an alert sheet show (09 Alert
// sheet), in the shape of `VALUE_LABELS`, which takes them whole: each set by the
// glossary's type name, with the UI label of each value in the order of its table. They sit
// in a file of their own so that value-labels.ts stays within its size.

/** The sets of glossary section 4.1 of the alert sheets, by type name: code value, UI label. */
export const ALERT_VALUE_LABELS = {
  CaveatKind: [
    ['small_sample', 'Small sample'],
    ['effect_direction', 'Direction of the effect'],
    ['known_context', 'Known context'],
    ['several_events', 'Several events'],
    ['confidence_near_threshold', 'Detection confidence near the threshold'],
    ['dating_to_verify', 'Dating to verify'],
    ['incomplete_or_earlier_version', 'Incomplete profile or earlier sheet version'],
    ['late_sheet', 'Late sheet'],
    ['type_not_covered', 'Type not covered'],
    ['confounder_not_separable', 'Criterion switched off for this type'],
  ],
  KnownContextReason: [
    ['high_stakes', 'High-stakes game'],
    ['injury_return_flagged', 'Return from injury flagged'],
    ['opponent_strength', 'Opponent strength'],
  ],
  ProfileStatusNotice: [
    ['recalculation_in_progress', 'Recalculation in progress'],
    ['no_measured_case_yet', 'No measured case for this type yet'],
  ],
  ExpectedGameUnknownReason: [
    ['offseason', 'Offseason'],
    ['schedule_not_published', 'Schedule not published'],
    ['stats_source_unavailable', 'Stats source unavailable'],
    ['player_without_team', 'Player without a team'],
  ],
  ExpectedGameChangeReason: [
    ['postponed', 'Postponed'],
    ['brought_forward', 'Brought forward'],
    ['canceled', 'Canceled'],
    ['player_did_not_play', 'Player did not play'],
    ['reference_date_moved', 'Reference date moved'],
  ],
  ProfileSnapshotState: [['pending', 'Profile being computed']],
  AlertSheetTiming: [
    ['produced_before_tip_off', 'Produced before tip-off'],
    ['late', 'Late'],
  ],
  ExpectedGameState: [
    ['current', 'Expected game'],
    ['unknown', 'Expected game unknown'],
  ],
  AlertSheetCancellationReason: [
    ['all_events_dismissed', 'All events dismissed'],
    ['attachment_corrected', 'Attachment corrected'],
    ['event_no_longer_applies', 'Event no longer applies'],
  ],
  AlertSheetUpdateKind: [
    ['event_added', 'Event added'],
    ['source_added', 'Source added'],
    ['event_dismissed', 'Event dismissed'],
    ['event_reinstated', 'Event reinstated'],
    ['expected_game_changed', 'Expected game changed'],
    ['late_mark_changed', 'Late mark changed'],
    ['context_corrected', 'Context corrected'],
    ['attachment_corrected', 'Attachment corrected'],
    ['profile_values_entered', 'Profile values entered'],
    ['profile_changed_since_issue', 'Profile changed since issue'],
    ['caveats_changed', 'Caveats changed'],
    ['status_changed', 'Status changed'],
    ['outcome_recorded', 'Outcome recorded'],
    ['outcome_value_changed', 'Outcome value changed'],
    ['event_no_longer_applies', 'Event no longer applies'],
  ],
} as const;
