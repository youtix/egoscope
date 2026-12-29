// What the decision form of the case detail and the Server Action that reads it share
// (SEN-17, IHM-25): a plain module, so that the client component and the action import the
// same names.
import type {
  CaseDetail,
  ManualExclusionReason,
  ManualReinstatementReason,
} from '@/lib/sensitivity';

/** The reason chosen in the closed list of the decision (SEN-17). */
export const REASON_FIELD = 'reason';

/** The comment, which one reason of each decision requires (SEN-17). */
export const COMMENT_FIELD = 'comment';

/** A decision that a case can take (SEN-17). */
export type DecisionKind = NonNullable<CaseDetail['possibleDecision']>;

/** The decisions of SEN-17. */
export const DECISION_KINDS = ['exclude', 'reinstate'] as const satisfies readonly DecisionKind[];

/** The reasons to exclude a measured case, in the order of the closed list of SEN-17. */
export const EXCLUSION_REASONS = [
  'playing_time',
  'injury_return',
  'unusual_stakes',
  'opponent_strength',
  'other_confounding_factor',
] as const satisfies readonly ManualExclusionReason[];

/** The reasons to reinstate an excluded case, in the order of the closed list of SEN-17. */
export const REINSTATEMENT_REASONS = [
  'incorrect_context_indication',
  'criterion_unsuited_to_case',
] as const satisfies readonly ManualReinstatementReason[];
