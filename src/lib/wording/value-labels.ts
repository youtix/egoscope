// The labels of the values of the sets of glossary section 4.1 that are not state sets
// (the sets that `states.ts` reads are the ones named `…Status`), by the glossary's type
// name, with the UI label of each value in the order of its table. A value whose UI label
// the glossary leaves out ("—", or a note in parentheses) is never shown, so it has none
// here. A set that a screen first shows joins the file of its area
// (`<area>-value-labels.ts`), in the pull request of that screen, and `VALUE_LABELS` takes
// each area file whole. The sets written in this file are those that came before the area
// files, and a later task may move them. An area that has no file yet gets one in the same
// way, with its import and its spread. The table does not hold all the sets of section 4.1
// at once. The journal area file also holds the names of the scheduled tasks (`TaskKey`,
// section 9.1) and of the incident kinds (`IncidentKind`, section 9.2).
import { ALERT_VALUE_LABELS } from './alert-value-labels';
import { BACKTEST_VALUE_LABELS } from './backtest-value-labels';
import { DETECTION_VALUE_LABELS } from './detection-value-labels';
import { IMPORT_VALUE_LABELS } from './import-value-labels';
import { JOURNAL_VALUE_LABELS } from './journal-value-labels';
import { NOTIFICATION_VALUE_LABELS } from './notification-value-labels';
import { PLAYER_VALUE_LABELS } from './player-value-labels';
import { labelReader } from './states';
import { TAXONOMY_VALUE_LABELS } from './taxonomy-value-labels';
import { TRACKING_VALUE_LABELS } from './tracking-value-labels';

import type { FillArgs } from './template';

/** Each set of glossary sections 4.1, 9.1 and 9.2 that the application shows, by its type name, and its values: code value, UI label. */
export const VALUE_LABELS = {
  // --- Event taxonomy ------------------------------------------------------------
  EventTypeOrigin: [
    ['scoping', 'Scoping'],
    ['exploration', 'Exploration'],
    ['detection', 'Detection'],
  ],

  // --- Events ------------------------------------------------------------------------
  EventOrigin: [
    ['detected', 'Detected'],
    ['historical', 'Historical'],
    ['calendar', 'Derived from the calendar'],
  ],
  DatePrecision: [
    ['exact', 'Exact'],
    ['approximate', 'Approximate'],
    ['none', 'No date'],
  ],
  DerivationDropReason: [
    ['date_changed', "the game's date changed"],
    ['opponent_changed', 'the opponent changed'],
    ['game_canceled', 'the game was canceled'],
    ['player_left_team', 'the player is no longer with that team'],
    ['birthday_corrected', "the player's birthday was corrected"],
    ['team_history_corrected', "the player's team history was corrected"],
    ['mapping_changed', "the player's statistics mapping changed"],
  ],
  InjuryReturn: [
    ['yes', 'Yes'],
    ['no', 'No'],
    ['unknown', 'Unknown'],
  ],
  GameStakes: [
    ['high', 'High'],
    ['normal', 'Normal'],
    ['unknown', 'Unknown'],
  ],
  ContextIndicationOrigin: [
    ['research', 'Research'],
    ['classification', 'Classification'],
    ['user', 'You'],
    ['calculation', 'Calculated'],
  ],
  ReferenceInstantOrigin: [
    ['known_instant', 'Known time'],
    ['date_only', 'Date only'],
    ['known_in_advance', 'Known in advance'],
    ['uncertain_precedence_shift', 'Uncertain precedence'],
  ],

  EventCorrectionField: [
    ['player', 'Player'],
    ['event_type', 'Type'],
    ['reference_date', 'Reference date'],
    ['description', 'Description'],
    ['sources', 'Sources'],
    ['injury_return', 'Return from injury'],
    ['game_stakes', 'Game stakes'],
    ['research_confidence', 'Research confidence'],
    ['unverified_note', 'Not verified'],
    ['article_detached', 'Article detached'],
    ['event_merged_in', 'Event merged in'],
    ['player_added', 'Player added'],
    ['rescued', 'Rescued'],
  ],

  // --- Cases -------------------------------------------------------------------------
  CaseOrigin: [
    ['historical', 'Historical'],
    ['tracked', 'Tracked'],
  ],
  CaseStatusReason: [
    ['game_not_played_yet', 'Game not played yet'],
    ['statistics_pending', 'Statistics pending'],
    ['mapping_not_established', 'Stats-source mapping not established'],
    ['baseline_building', 'Baseline being built'],
    ['precedence_to_verify', 'Precedence to verify'],
    ['dating_to_verify', 'Dating to verify'],
    ['no_game_within_window', 'No game played within the window'],
    ['box_score_incomplete', 'Box score incomplete'],
    ['box_score_suspect', 'Box score suspect'],
    ['box_score_unavailable', 'Box score unavailable'],
    ['insufficient_baseline', 'Insufficient baseline'],
    ['season_not_covered', 'Season not covered by the source'],
    ['precedence_not_established', 'Precedence not established'],
    ['derived_game_missed', 'Did not play the derived game'],
  ],
  DoubtfulCaseCriterion: [
    ['playing_time_too_low', 'Playing time too low'],
    ['injury_return', 'Return from injury'],
    ['unusual_stakes', 'Unusual stakes'],
    ['opponent_strength', 'Opponent strength'],
    ['co_occurring', 'Co-occurring'],
    ['manual', 'Excluded by you'],
  ],
  CriterionCondition: [
    ['flagged', 'Flagged'],
    ['calculated', 'Calculated'],
  ],
  ReviewFlag: [
    ['first_game_with_new_team', 'First game with a new team'],
    ['ejection', 'Ejected during the game'],
    ['manual_decision_to_review', 'Manual decision to review: the measured game changed'],
  ],
  ManualDecisionKind: [
    ['exclude', 'Exclude'],
    ['reinstate', 'Reinstate'],
  ],
  ManualExclusionReason: [
    ['playing_time', 'Playing time'],
    ['injury_return', 'Return from injury'],
    ['unusual_stakes', 'Unusual stakes'],
    ['opponent_strength', 'Opponent strength'],
    ['other_confounding_factor', 'Other confounding factor'],
  ],
  ManualReinstatementReason: [
    ['incorrect_context_indication', 'Incorrect context indication'],
    ['criterion_unsuited_to_case', 'Criterion unsuited to this case'],
  ],
  TallyExitReason: [
    ['dismissed', 'Dismissed'],
    ['merged', 'Merged with another event'],
    ['deleted', 'Deleted'],
    ['replaced_at_import', 'Replaced at import'],
    ['erased', 'Erased by requalification'],
    ['no_longer_derived', 'No longer derived from the calendar'],
  ],

  // --- Operations --------------------------------------------------------------------
  ServiceRole: [
    ['hosting', 'Hosting'],
    ['database', 'Database'],
    ['stats_source', 'Stats source'],
    ['language_model', 'Language model'],
    ['news_feeds', 'News feeds'],
    ['notifications', 'Notifications'],
    ['trigger_service', 'Task trigger'],
    ['backup_storage', 'Backup storage'],
  ],

  // --- Games and statistics ----------------------------------------------------------
  NoNextGameReason: [
    ['offseason', 'Offseason'],
    ['team_eliminated', 'Team eliminated'],
    ['player_without_team', 'Player without a team'],
    ['schedule_not_published', 'Schedule not published'],
  ],
  GameVenue: [
    ['home', 'Home'],
    ['away', 'Away'],
  ],
  GamePhase: [
    ['regular_season', 'Regular season'],
    ['play_in', 'Play-in'],
    ['playoffs', 'Playoffs'],
  ],
  BaselinePhase: [
    ['regular_season', 'Regular season'],
    ['postseason', 'Postseason'],
  ],

  // --- Sensitivity, verdicts and profiles --------------------------------------------
  VerdictChangeCause: [
    ['new_cases', 'New cases'],
    ['stats_correction', 'Statistics correction'],
    ['baseline_updated', 'Baseline updated'],
    ['manual_decision', 'Manual decision'],
    ['event_dismissed', 'Event dismissed'],
    ['parameter_change', 'Parameter change'],
    ['recalculation', 'Recalculation'],
    ['event_corrected_or_removed', 'Event corrected or removed'],
    ['event_reinstated', 'Event reinstated'],
    ['taxonomy_changed', 'Taxonomy changed'],
  ],
  ConfidenceStepDownReason: [
    ['high_dispersion', 'Cases disagree'],
    ['high_doubtful_share', 'Many doubtful cases'],
    ['fragile_verdict', 'Fragile verdict'],
    ['dominant_player', 'One player brings most cases'],
  ],
  CoverageWarningKind: [
    ['type_not_covered', 'Type not covered by the backtest'],
    ['incomplete_profile', 'Incomplete profile'],
  ],

  // --- Automatic tracking and validation ------------------------------------------
  RecordingTiming: [
    ['recorded_in_time', 'Recorded in time'],
    ['recorded_after_tip_off', 'Recorded after tip-off'],
  ],
  ForecastState: [
    ['frozen', 'Frozen forecast'],
    ['late', 'Late forecast'],
    ['none', 'No forecast'],
  ],
  ForecastSource: [
    ['player_profile', 'Player profile'],
    ['general_trend', 'General trend'],
    ['none', 'None'],
  ],
  CaseCategory: [
    ['confirmed', 'Confirmed'],
    ['refuted', 'Refuted'],
    ['neutral', 'Neutral'],
    ['no_forecast', 'No forecast'],
  ],
  TrackedGameResultKind: [
    ['indicative', 'Indicative'],
    ['final', 'Final'],
  ],
  PostTipOffDecisionKind: [
    ['event_dismissed', 'Event dismissed'],
    ['event_reinstated', 'Event reinstated'],
    ['case_excluded', 'Case excluded'],
    ['case_reinstated', 'Case reinstated'],
    ['context_corrected', 'Context corrected'],
    ['reference_date_corrected', 'Reference date corrected'],
    ['player_corrected', 'Player corrected'],
    ['type_corrected', 'Type corrected'],
    ['dating_mark_lifted', 'Dating mark lifted'],
  ],
  PostTipOffDecisionEffect: [
    ['exit', 'Left the counts'],
    ['entry', 'Entered the counts'],
    ['measured_game_change', 'Measured game changed'],
  ],

  // --- Area files (<area>-value-labels.ts), in the order of their names ---------------
  ...ALERT_VALUE_LABELS,
  ...BACKTEST_VALUE_LABELS,
  ...DETECTION_VALUE_LABELS,
  ...IMPORT_VALUE_LABELS,
  ...JOURNAL_VALUE_LABELS,
  ...NOTIFICATION_VALUE_LABELS,
  ...PLAYER_VALUE_LABELS,
  ...TAXONOMY_VALUE_LABELS,
  ...TRACKING_VALUE_LABELS,
} as const;

/** A set of glossary sections 4.1, 9.1 and 9.2 that the application shows, by its type name: `'EventTypeOrigin'`. */
export type ValueSet = keyof typeof VALUE_LABELS;

type Entry<S extends ValueSet> = (typeof VALUE_LABELS)[S][number];

/** A value of `S` that the application shows, by its stored code value: `'scoping'`. */
export type SetValue<S extends ValueSet> = Entry<S>[0];

type ValueText<S extends ValueSet, V extends SetValue<S>> = Extract<
  Entry<S>,
  readonly [V, string]
>[1];

const readLabel = labelReader(VALUE_LABELS, 'value');

/**
 * The one English label of a value of a set that is not a state set (VUE-08, TAX-15,
 * TRV-26): "Scoping" for the origin `scoping` of an event type, "Data purge" for the
 * scheduled task `purge`. A label with a placeholder takes its value already written, as
 * `label` does.
 */
export function valueLabel<S extends ValueSet, V extends SetValue<S>>(
  set: S,
  value: V,
  ...values: FillArgs<ValueText<S, V>>
): string {
  return readLabel(set, value, values);
}
