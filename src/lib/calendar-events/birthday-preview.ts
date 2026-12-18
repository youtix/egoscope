// What a change of a followed player's birthday would derive and drop, read before the
// owner confirms it (CL-JOU-16, CL-TAX-19): the run that the change requests, planned
// on the stored data and written nowhere.
import 'server-only';

import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';
import { calendarInputs, establishedMappings } from '@/lib/games';
import { statusGates } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { unblocked } from './derive-apply';
import { derivedTypes, planType, PLAYER_FACTS, scheduleFrame } from './derive-plan';

import type { Creation, Drop } from './derive-plan';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Birthday } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * What a change of his birthday would do (CL-JOU-16, CL-TAX-19): the events and cases
 * that its run would add, and those it would drop.
 */
export type BirthdayChangePreview = Readonly<{
  eventsAdded: number;
  casesAdded: number;
  eventsDropped: number;
  casesDropped: number;
}>;

const NO_CHANGE: BirthdayChangePreview = {
  eventsAdded: 0,
  casesAdded: 0,
  eventsDropped: 0,
  casesDropped: 0,
};

type PlayerStatus = (typeof followedPlayers.$inferSelect)['status'];

/**
 * The validated birthday type and the seasons at `at`, or null when a change of the
 * birthday of `player` derives nothing: his status closes the calendar derivation, he has
 * no established statistics mapping, no birthday type is validated, or the source is not
 * configured.
 */
async function derivationOf(
  db: Database,
  player: Readonly<{ id: string; status: PlayerStatus }>,
  at: EpochMs,
) {
  const types = await derivedTypes(db, null);
  const type = types.find(({ mark }) => mark === 'birthday');
  const mappings = await establishedMappings(db);
  const frame = await scheduleFrame(db, at);
  const isDerived = statusGates(player.status).calendarDerivation && mappings.has(player.id);
  return isDerived && type !== undefined && frame !== null ? { type, frame } : null;
}

/** What `plan` adds and drops, its creations that a fingerprint blocks left out. */
async function countOf(
  db: Database,
  of: Readonly<{ playerId: string; typeId: string }>,
  plan: Readonly<{ creations: readonly Creation[]; drops: readonly Drop[] }>,
): Promise<BirthdayChangePreview> {
  const added = await unblocked(db, of, plan.creations);
  return {
    eventsAdded: added.length,
    casesAdded: added.length,
    eventsDropped: plan.drops.length,
    casesDropped: plan.drops.filter(({ caseId }) => caseId !== null).length,
  };
}

/**
 * What changing the birthday of `playerId` to `birthday`, null to clear it, would do
 * (CL-JOU-16, CL-TAX-19, CL-SEN-25, CL-DSN-06), read on `db` and written nowhere: the full
 * run of the validated birthday type that the change requests, at the instant of the
 * clock, under the new birthday. It counts the events it would create, which a live
 * withdrawal fingerprint on the game's day blocks, each in a case of its own, and the
 * events it would drop, with the cases they are alone in. Nothing changes for a player
 * whose status closes the calendar derivation, without an established statistics mapping,
 * while no birthday type is validated, or while the run would wait, for a season that the
 * stored spans cannot tell or a source that is not configured. A player who is not
 * followed is refused.
 */
export async function previewBirthdayChange(
  db: Database,
  playerId: string,
  birthday: Birthday | null,
): Promise<Result<BirthdayChangePreview, 'player_not_found'>> {
  const [row] = await db
    .select(PLAYER_FACTS)
    .from(followedPlayers)
    .where(eq(followedPlayers.id, playerId));
  if (row === undefined) {
    return err('player_not_found');
  }
  const at = now();
  const found = await derivationOf(db, { id: playerId, status: row.status }, at);
  if (found === null) {
    return ok(NO_CHANGE);
  }
  const inputs = await calendarInputs(db, playerId);
  const player = { id: playerId, displayName: row.displayName, birthday, inputs };
  const run = { kind: 'full', at, hasMappingChanged: false } as const;
  const plan = await planType(db, { ...found, player, run });
  const of = { playerId, typeId: found.type.id };
  return ok(plan.kind === 'wait' ? NO_CHANGE : await countOf(db, of, plan));
}
