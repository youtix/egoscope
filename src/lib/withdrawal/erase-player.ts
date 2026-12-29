// The erasure of a player's data, in its caller's transaction (JOU-24, CL-JOU-06;
// sensitive-data.md section 2.2): the judgment of the player, then the steps of the
// erasure in their order, over the player erasers and the erasure of one event that its
// caller passes. `player-data.ts` passes those of this build, the tests their own.
import 'server-only';

import { asc, eq } from 'drizzle-orm';

import { events, followedPlayers, isUuid } from '@/lib/db';
import { recordDeletedPlayer, scrubPlayerFromCorrections } from '@/lib/events';
import { eraseDetailsAbout, record } from '@/lib/journal';
import { deleteRestoredRows, deleteRows, get } from '@/lib/players';
import { changedElsewhere, err, ok } from '@/lib/result';
import { erasePlayerJobs, requestFullRecalculation } from '@/lib/sensitivity';

import type { ScopeRefusal, ScopeVariant, UnreadSentMessage } from './erase-scope';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { DeleteRowsRefusal, PlayerDetail } from '@/lib/players';
import type { Result } from '@/lib/result';

/**
 * An entry of the player erasers list (module map section 1.10): a Lot 2 module's sub-step
 * of the erasure of player `playerId`, in the erasure's transaction `tx`, once that
 * player's events are erased and before their Lot 1 rows go (sensitive-data.md section
 * 2.2, step 2). `sentMessageIds` are the identifiers of the sent messages that the
 * deletion's committed Telegram step read, which only the notifications entry compares
 * with the messages left, refusing when one is not among them; null for a restore's
 * re-application, which runs no such step and gets no comparison (CL-TEL-09, CL-TRV-06).
 */
export type PlayerEraser = (
  tx: Transaction,
  playerId: string,
  sentMessageIds: readonly number[] | null,
) => Promise<Result<undefined, UnreadSentMessage>>;

/**
 * Why a player's data is erased: the owner's deletion, at the version that the screen
 * showed and with the identifiers of the sent messages that its Telegram step read
 * (JOU-24, CL-IHM-18, CL-TEL-09), or a restore's re-application of the ledger, which has
 * neither (CL-TRV-06).
 */
export type PlayerErasureVariant =
  | Readonly<{
      kind: 'player_deletion';
      expectedVersion: number;
      sentMessageIds: readonly number[];
    }>
  | Readonly<{ kind: 'restore_reapplication' }>;

/** The erasure of one event with a withdrawal's scope, as `eraseEventWithScope` does it. */
export type EventErasure = (
  tx: Transaction,
  eventId: number,
  variant: ScopeVariant,
) => Promise<Result<undefined, ScopeRefusal>>;

/** What the erasure of a player runs: its variant, the player erasers and the erasure of one event. */
export type PlayerErasureRun = Readonly<{
  variant: PlayerErasureVariant;
  playerErasers: readonly PlayerEraser[];
  eraseEvent: EventErasure;
}>;

/** Why the erasure of a player is refused: the deletion's own refusals, or an unread sent message. */
export type PlayerErasureRefusal = DeleteRowsRefusal | UnreadSentMessage;

const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };

/**
 * Judges `player` for the deletion of their data, in the order of CL-IHM-18: gone
 * (CL-IHM-19), then active or paused, with the invitation to withdraw them first, even
 * from a stale screen (JOU-24, CA-JOU-15), then a version that is not the one the screen
 * showed.
 */
export function judgeDeletion(
  player: PlayerDetail | null,
  expectedVersion: number,
): Result<undefined, DeleteRowsRefusal> {
  if (player === null) {
    return err(NO_LONGER_EXISTS);
  }
  if (player.status !== 'withdrawn') {
    return err({ kind: 'not_withdrawn', status: player.status, wayOut: 'withdraw_player' });
  }
  return player.rowVersion === expectedVersion ? ok(undefined) : err(changedElsewhere(player));
}

/**
 * The player `playerId`, read once their row is locked until `tx` ends, or null when they
 * are gone. The lock also keeps a reactivation, a fetch, a calendar derivation or a new
 * request from adding a row of that player meanwhile.
 */
async function lockedPlayer(tx: Transaction, playerId: string): Promise<PlayerDetail | null> {
  // A malformed identifier names no player, and would make Postgres throw.
  if (!isUuid(playerId)) {
    return null;
  }
  await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.id, playerId))
    .for('update');
  return get(tx, playerId);
}

/** Judges the locked `player` as `variant` asks: a restore refuses only a player gone (CL-TRV-06). */
function judge(
  player: PlayerDetail | null,
  variant: PlayerErasureVariant,
): Result<undefined, DeleteRowsRefusal> {
  if (variant.kind === 'player_deletion') {
    return judgeDeletion(player, variant.expectedVersion);
  }
  return player === null ? err(NO_LONGER_EXISTS) : ok(undefined);
}

/**
 * Locks every event row of the player in one statement, in ascending id, before any case
 * row (sensitive-data.md section 2.1, lock order), and gives their identifiers: an event
 * that a concurrent withdrawal erased meanwhile is not among them.
 */
async function lockedEventIds(tx: Transaction, playerId: string): Promise<readonly number[]> {
  const rows = await tx
    .select({ id: events.id })
    .from(events)
    .where(eq(events.playerId, playerId))
    .orderBy(asc(events.id))
    .for('update');
  return rows.map(({ id }) => id);
}

/**
 * Erases each of the locked events `eventIds`, whose erasure alone moves the counter
 * (CL-JOU-07), up to the first unread sent message. A locked row cannot be gone.
 */
async function eraseEvents(
  tx: Transaction,
  eventIds: readonly number[],
  { variant, eraseEvent }: PlayerErasureRun,
): Promise<Result<undefined, UnreadSentMessage>> {
  const scope: ScopeVariant =
    variant.kind === 'player_deletion'
      ? { kind: variant.kind, sentMessageIds: variant.sentMessageIds }
      : { kind: variant.kind };
  for (const eventId of eventIds) {
    const erased = await eraseEvent(tx, eventId, scope);
    if (!erased.ok) {
      if (erased.error.kind === 'no_longer_exists') {
        throw new Error(`The locked event ${String(eventId)} of a player to erase is gone.`);
      }
      return err(erased.error);
    }
  }
  return ok(undefined);
}

/** Runs the player erasers in their order, up to the first that refuses. */
async function runErasers(
  tx: Transaction,
  playerId: string,
  { variant, playerErasers }: PlayerErasureRun,
): Promise<Result<undefined, UnreadSentMessage>> {
  const sentMessageIds = variant.kind === 'player_deletion' ? variant.sentMessageIds : null;
  for (const eraser of playerErasers) {
    const erased = await eraser(tx, playerId, sentMessageIds);
    if (!erased.ok) {
      return erased;
    }
  }
  return ok(undefined);
}

/** Deletes the locked row of the player with its cascades: a refusal there is a bug. */
async function deletePlayerRow(
  tx: Transaction,
  playerId: string,
  variant: PlayerErasureVariant,
): Promise<void> {
  const deleted =
    variant.kind === 'player_deletion'
      ? await deleteRows(tx, playerId, variant.expectedVersion)
      : await deleteRestoredRows(tx, playerId);
  if (!deleted.ok) {
    throw new Error(`The locked row of a player to erase was refused: ${deleted.error.kind}.`);
  }
}

/**
 * The last steps, once nothing of Lot 2 refers to the player: the deleted-player entry,
 * the two scrubs and the row with its cascades, then the full recalculation and the
 * journal entry, last, so that neither is scrubbed. A restore's re-application writes
 * neither entry nor job (CL-JOU-24, CL-TRV-06).
 */
async function eraseIdentity(
  tx: Transaction,
  playerId: string,
  variant: PlayerErasureVariant,
): Promise<void> {
  if (variant.kind === 'player_deletion') {
    await recordDeletedPlayer(tx, playerId);
  }
  await scrubPlayerFromCorrections(tx, playerId);
  await erasePlayerJobs(tx, playerId);
  await deletePlayerRow(tx, playerId, variant);
  if (variant.kind === 'restore_reapplication') {
    return;
  }
  await requestFullRecalculation(tx, 'recalculation');
  await record(tx, { messageKey: 'player_data_deleted' });
}

/**
 * The internal form of `erasePlayer`, over the player erasers and the erasure of one event
 * that `run` gives (JOU-24, CA-JOU-16, CL-JOU-06, CL-JOU-24, CL-TRV-06; sensitive-data.md
 * section 2.2), in the caller's transaction `tx`, which the caller rolls back on a refusal.
 * It locks the player's row and judges them on it, locks all their event rows, removes
 * them from the journal, erases each event, runs the player erasers, records the
 * deleted-player entry, takes their identifier out of the corrections of other players'
 * events and out of the recalculation jobs, deletes their row with its cascades, then
 * records the full recalculation and the journal entry that names nobody. A restore's
 * re-application writes no deleted-player entry, no job and no journal entry.
 */
export async function erasePlayerWith(
  tx: Transaction,
  playerId: string,
  run: PlayerErasureRun,
): Promise<Result<undefined, PlayerErasureRefusal>> {
  const judged = judge(await lockedPlayer(tx, playerId), run.variant);
  if (!judged.ok) {
    return judged;
  }
  const eventIds = await lockedEventIds(tx, playerId);
  // Before the first event goes: the erasure of the last event of a case deletes the case,
  // by which the journal finds the entries whose technical details concern it.
  await eraseDetailsAbout(tx, { playerId });
  const eventsErased = await eraseEvents(tx, eventIds, run);
  if (!eventsErased.ok) {
    return eventsErased;
  }
  const rowsErased = await runErasers(tx, playerId, run);
  if (!rowsErased.ok) {
    return rowsErased;
  }
  await eraseIdentity(tx, playerId, run.variant);
  return ok(undefined);
}
