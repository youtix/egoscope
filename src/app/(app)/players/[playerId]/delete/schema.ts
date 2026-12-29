// What the view that deletes a player's data and its Server Action share: what the action
// answers (JOU-24). Types alone, so that the client component reads nothing of the server.
import type { PlayerDetail, PlayerStatus } from '@/lib/players';
import type { ActionState } from '@/lib/result';
import type { DeletionOutcome } from '@/lib/withdrawal';

/** The player as they now stand, which the notice of a change made elsewhere shows (CL-IHM-18). */
type CurrentPlayer = Pick<PlayerDetail, 'displayName' | 'status' | 'rowVersion'>;

/**
 * What the screen shows after an attempt to delete a player's data (JOU-24): nothing yet; why
 * the app cannot delete now; the version that a stale submission did not know (CL-IHM-18); a
 * player who no longer exists (CL-IHM-19); a player to withdraw first (CA-JOU-15); or the
 * result, shown from memory and stored nowhere (CL-TEL-09).
 */
export type PlayerDeletionState =
  | Extract<ActionState<CurrentPlayer>, { status: 'idle' | 'failed' | 'changed_elsewhere' }>
  | Readonly<{ status: 'gone' }>
  | Readonly<{ status: 'not_withdrawn'; playerStatus: PlayerStatus }>
  | Readonly<{
      status: 'deleted';
      /** What the Telegram step gave, which Lot 2 shows (CL-TEL-09). */
      outcome: DeletionOutcome;
    }>;
