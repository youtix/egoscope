// The whole list of the operations that the audit of the journal runs (DSN-11, TRV-41): those
// of `journal-audit.ts`, then a research result saved, the daily statistics update and the
// deletion of a player's data, each the application's own over the fakes of the outside services.
import { and, asc, desc, eq, gte } from 'drizzle-orm';

import { backtestRequests, followedPlayers, games, seasons, taskRuns, teams } from '@/lib/db';
import { check, save } from '@/lib/imports';
import { get, withdraw } from '@/lib/players';
import { fakeStatsSource } from '@/lib/stats-source';
import { now, startOfLocalDay, toEpochMs, toIsoDate } from '@/lib/time';
import { deletePlayerData } from '@/lib/withdrawal';
import saved from '@data/fixtures/events/journal-audit/saved-result.json';

import { AUDIT_OPERATIONS, isPassRun } from './journal-audit';

import type { AuditWorld } from './journal-audit';
import type { Database, Transaction } from '@/lib/db';

/** The request of the world, as a result that answers it names it, and its player. */
async function requestOf({ db, requestId }: AuditWorld) {
  const [request] = await db
    .select({
      reference: backtestRequests.reference,
      playerId: followedPlayers.id,
      playerName: followedPlayers.displayName,
    })
    .from(backtestRequests)
    .innerJoin(followedPlayers, eq(followedPlayers.id, backtestRequests.playerId))
    .where(eq(backtestRequests.id, requestId));
  if (request === undefined) {
    throw new Error('The world of the audit has lost its request.');
  }
  return request;
}

// The key of the format 1.0 that names the request that a result answers.
const REQUEST_REFERENCE = 'request_reference';
const NO_DECISION = { mode: undefined, splitChoices: [], answers: [], declined: [], verdicts: [] };
// The preview of the fixture asks for none.
const NO_CONFIRMATION = {
  canceledRequest: false,
  attachment: false,
  replacement: null,
  refusedEvents: null,
  flaggedEvents: null,
};

/** Checks the result of the fixture, then saves what the check showed, and says whether it was saved. */
async function isResultSaved(world: AuditWorld): Promise<boolean> {
  const { db, requestId } = world;
  const { reference, playerId, playerName } = await requestOf(world);
  const player = { id: playerId, name: playerName };
  const text = JSON.stringify({ ...saved.result, [REQUEST_REFERENCE]: reference, player });
  const pasted = { requestId, text, decisions: NO_DECISION };
  const checked = await check(db, pasted);
  if (!checked.ok) {
    return false;
  }
  const { digest: shownDigest } = checked.value;
  const input = { ...pasted, shownDigest, confirmations: NO_CONFIRMATION };
  const { ok } = await db.transaction(async (tx) => save(tx, input));
  return ok;
}

const HOUR_MS = 3_600_000;
const UPDATE_HOUR = 15;
const TIP_OFF_HOUR = 19.5;
// Wednesday 25 November 2026 at 15:00 in Paris, when the update is due the day after the
// audit starts; the source refreshed an hour before, after the game of the night (CL-TRV-23).
const UPDATE_DUE_AT = toEpochMs(
  startOfLocalDay(toIsoDate('2026-11-25'), 'Europe/Paris') + UPDATE_HOUR * HOUR_MS,
);
const REFRESHED_AT = toEpochMs(UPDATE_DUE_AT - HOUR_MS);
// The game of the night, which the update waits for: Tuesday 24 November at 19:30 in New York.
const NIGHT_GAME_DAY = toIsoDate('2026-11-24');
const NIGHT_TIP_OFF_AT = toEpochMs(
  startOfLocalDay(NIGHT_GAME_DAY, 'America/New_York') + TIP_OFF_HOUR * HOUR_MS,
);
const NIGHT_SEASON = { season: '2026-27', statsSource: 'sportsdataverse_espn' } as const;
// More passes than the update needs: the clock stands still, so one pass drains its queue.
const MAX_PASSES = 3;

/**
 * Writes a game of the night before the update, as the schedule announced it: without one, the
 * update would not wait for the source at all (CL-TRV-23).
 */
async function writeNightGame(db: Database): Promise<void> {
  const [home, away] = await db
    .select({ id: teams.id })
    .from(teams)
    .orderBy(asc(teams.id))
    .limit(2);
  if (home === undefined || away === undefined) {
    throw new Error('The world of the audit has lost its teams.');
  }
  const writtenAt = new Date(now());
  await db.insert(seasons).values(NIGHT_SEASON).onConflictDoNothing();
  await db.insert(games).values({
    ...NIGHT_SEASON,
    sourceGameRef: 'audit-night-game',
    phase: 'regular_season',
    status: 'scheduled',
    scheduledStartAt: new Date(NIGHT_TIP_OFF_AT),
    gameDayOn: NIGHT_GAME_DAY,
    homeTeamId: home.id,
    awayTeamId: away.id,
    lastFetchedAt: writtenAt,
    scheduleChangedAt: writtenAt,
  });
}

/** Whether the last run of the statistics update started since it was due, and succeeded. */
async function isUpdateSucceeded(db: Database): Promise<boolean> {
  const startedSince = gte(taskRuns.startedAt, new Date(UPDATE_DUE_AT));
  const [run] = await db
    .select({ result: taskRuns.result })
    .from(taskRuns)
    .where(and(eq(taskRuns.taskKey, 'statistics-update'), startedSince))
    .orderBy(desc(taskRuns.id))
    .limit(1);
  return run?.result === 'succeeded';
}

/** Moves the clock to the daily statistics update, whose source has refreshed since the game of the night, and runs it. */
async function isStatisticsUpdated(world: AuditWorld): Promise<boolean> {
  await writeNightGame(world.db);
  fakeStatsSource().refresh(REFRESHED_AT);
  world.clock.advance(UPDATE_DUE_AT - now());
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    if (!(await isPassRun(world))) {
      return false;
    }
    if (await isUpdateSucceeded(world.db)) {
      return true;
    }
  }
  return false;
}

/** The version of the player `playerId` as their page shows it (CL-IHM-18). */
async function shownVersion(db: Database | Transaction, playerId: string): Promise<number> {
  const player = await get(db, playerId);
  return player?.rowVersion ?? 0;
}

/** Withdraws the player of the world, then deletes their data, as the owner must in this order (JOU-24). */
async function isPlayerDeleted(world: AuditWorld): Promise<boolean> {
  const { db } = world;
  const { playerId } = await requestOf(world);
  const withdrawn = await db.transaction(async (tx) =>
    withdraw(tx, playerId, { expectedVersion: await shownVersion(tx, playerId) }),
  );
  if (!withdrawn.ok) {
    return false;
  }
  const { ok } = await deletePlayerData(db, playerId, await shownVersion(db, playerId));
  return ok;
}

/**
 * Every operation of the audit, by name and in this order (DSN-11, TRV-41). The deletion of the
 * player's data comes last, so that the entries of the others already refer to the player and
 * to what is theirs (CL-TRV-10).
 */
export const WHOLE_AUDIT: typeof AUDIT_OPERATIONS = {
  ...AUDIT_OPERATIONS,
  'a research result saved': isResultSaved,
  'the daily statistics update': isStatisticsUpdated,
  "the deletion of a player's data": isPlayerDeleted,
};
