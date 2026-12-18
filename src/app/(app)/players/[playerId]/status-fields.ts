import type { PlayerDetail, PlayerStatusChangeReason } from '@/lib/players';
import type { ActionState } from '@/lib/result';

/** The name of the field of the optional reason of a status change (JOU-15, CL-JOU-12). */
export const REASON_FIELD = 'reason';

/** The value of the reason field when the owner gives none, which none requires (CL-JOU-12). */
export const NO_REASON = '';

/** The reasons of a status change, in the order of the closed list of JOU-15 (H-JOU-06). */
export const STATUS_REASONS = [
  'prolonged_absence',
  'end_of_career',
  'left_nba',
  'insufficient_exposure',
  'other',
] as const satisfies readonly PlayerStatusChangeReason[];

/** A status change that the player page offers (JOU-27). */
export type StatusChangeKind = 'pause' | 'withdraw' | 'reactivate';

/**
 * What a status action answers its form (CL-IHM-18): the state of `@/lib/result`, the
 * player as he now stands when he changed elsewhere, and the version that the next
 * submission sends, the current one once the notice has shown it.
 */
export type StatusState = ActionState<PlayerDetail> & Readonly<{ version: number }>;
