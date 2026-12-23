// The run of the calendar derivation requests (CL-TAX-19, ADR 0015, module map section
// 1.9): each request taken under a lease, its players derived one transaction each with a
// cursor that a resumed run starts after, and the request deleted once all are done.
import 'server-only';

import { asc, eq, inArray, is, isNull, lte, or, TransactionRollbackError } from 'drizzle-orm';

import { calendarDerivationRequests, followedPlayers } from '@/lib/db';
import { calendarInputs, establishedMappings, nextGame } from '@/lib/games';
import { logger } from '@/lib/log';
import { recordDerivationRun, statusGates } from '@/lib/players';
import { ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

import { writePlayer } from './derive-apply';
import { birthdayOf, derivedTypes, planType, PLAYER_FACTS, scheduleFrame } from './derive-plan';

import type { RefusedCreation, TypeWrites } from './derive-apply';
import type { DerivedType, PlanRun, ScheduleFrame } from './derive-plan';
import type { CalendarDerivationRequestRow, DerivationReactions } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Err, Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/**
 * What a run of the derivation works with (module map section 1.9): the database, the
 * instant by which it must stop, and its task run, which its journal entries name.
 */
export type DerivationContext = Readonly<{ db: Database; deadline: EpochMs; taskRunId: number }>;

/**
 * Where a run of the derivation stopped (CL-TAX-19): `more` when its deadline came while a
 * request is left, the one it held still leased with its cursor; `done` when no request is
 * due. It counts the player and type pairs that waited, for a season that the stored spans
 * cannot tell, a former team's name or a next game that cannot be read, or a template text
 * that the wording rules refused, and the texts refused.
 */
export type DerivationProgress = Readonly<{
  kind: 'more' | 'done';
  waits: number;
  refusedTexts: number;
}>;

/** A refused template text as the log names it: the player, the type and the codes, never the text. */
type RefusalNote = Readonly<{ playerId: string; eventTypeId: string; codes: readonly string[] }>;

/** What one player's transaction met: the pairs that waited and the refused texts. */
type PlayerOutcome = Readonly<{ waits: number; refused: readonly RefusedCreation[] }>;

/** What a call has met so far: each player's outcome, in the order derived. */
type Tally = Readonly<{ playerId: string; outcome: PlayerOutcome }>[];

/** What the derivation of one request's players works with. */
type RequestJob<E> = Readonly<{
  ctx: DerivationContext;
  reactions: DerivationReactions<E>;
  request: CalendarDerivationRequestRow;
  frame: ScheduleFrame | null;
}>;

/** A player whose status keeps the calendar derivation, his row locked, at the run's instant. */
type OpenPlayer = Readonly<{
  id: string;
  displayName: string;
  birthdayMonth: number | null;
  birthdayDay: number | null;
  lastDerivedAt: Date | null;
  at: EpochMs;
}>;

// How long a run holds the request it took: the longest a function of the host may run,
// after which a run that died leaves the request to the next one (TRV-30).
const DERIVATION_LEASE_MS = 300_000;

const NOTHING: PlayerOutcome = { waits: 0, refused: [] };

/** The condition that a request is due at `at`: no run holds it, or its lease lapsed. */
function dueAt(at: EpochMs) {
  return or(
    isNull(calendarDerivationRequests.leaseExpiresAt),
    lte(calendarDerivationRequests.leaseExpiresAt, new Date(at)),
  );
}

/**
 * Takes the earliest request due at `at`, skipping one that a concurrent take has locked,
 * and leases it until `at` plus the lease, in one statement; null when none is due.
 */
async function take(db: Database, at: EpochMs): Promise<CalendarDerivationRequestRow | null> {
  const earliestDue = db
    .select({ id: calendarDerivationRequests.id })
    .from(calendarDerivationRequests)
    .where(dueAt(at))
    .orderBy(asc(calendarDerivationRequests.id))
    .limit(1)
    .for('update', { skipLocked: true });
  const [leased] = await db
    .update(calendarDerivationRequests)
    .set({ leaseExpiresAt: new Date(at + DERIVATION_LEASE_MS) })
    .where(inArray(calendarDerivationRequests.id, earliestDue))
    .returning();
  return leased ?? null;
}

/** Whether a request is due at `at`. */
async function isAnyDue(db: Database, at: EpochMs): Promise<boolean> {
  const [request] = await db
    .select({ id: calendarDerivationRequests.id })
    .from(calendarDerivationRequests)
    .where(dueAt(at))
    .limit(1);
  return request !== undefined;
}

/** Orders two player ids by their code units, the order in which the cursor compares them. */
function byCodeUnits(left: string, right: string): number {
  return Number(left > right) - Number(left < right);
}

/**
 * The players of `request` left to derive, in the ascending order of their ids, which the
 * cursor follows, after its cursor: the one it names or every player, each with an
 * established statistics mapping (CL-TAX-19, STA-43).
 */
async function playersOf(db: Database, request: CalendarDerivationRequestRow) {
  const mappings = await establishedMappings(db);
  const cursor = request.progressCursor;
  return [...mappings.keys()]
    .filter(
      (id) =>
        (request.playerId === null || id === request.playerId) && (cursor === null || id > cursor),
    )
    .toSorted(byCodeUnits);
}

/** The run of `player` as the plan reads it, or null when his next game cannot be read. */
async function runOf(
  tx: Transaction,
  request: CalendarDerivationRequestRow,
  player: OpenPlayer,
): Promise<PlanRun | null> {
  const { at } = player;
  const hasMappingChanged = request.cause === 'mapping_changed';
  if (request.kind === 'full') {
    return { kind: 'full', at, hasMappingChanged };
  }
  const next = await nextGame(tx, player.id, at);
  if (!next.ok) {
    return null;
  }
  const { lastDerivedAt } = player;
  return {
    kind: 'regular',
    at,
    hasMappingChanged,
    previousRunAt: lastDerivedAt === null ? null : toEpochMs(lastDerivedAt.getTime()),
    nextGameId: next.value.kind === 'game' ? next.value.gameId : null,
  };
}

/**
 * The writes of each of `job.types` whose plan for `player` is ready, none while his run
 * or the seasons cannot be read.
 */
async function writesOf<E>(
  tx: Transaction,
  job: RequestJob<E> & Readonly<{ types: readonly DerivedType[] }>,
  player: OpenPlayer,
): Promise<Readonly<{ run: PlanRun | null; writes: readonly TypeWrites[] }>> {
  const { frame } = job;
  const run = await runOf(tx, job.request, player);
  const planned = {
    id: player.id,
    displayName: player.displayName,
    birthday: birthdayOf(player),
    inputs: await calendarInputs(tx, player.id),
  };
  const writes: TypeWrites[] = [];
  for (const type of job.types) {
    const query = run === null || frame === null ? null : { player: planned, type, run, frame };
    const plan = query === null ? null : await planType(tx, query);
    if (plan?.kind === 'ready') {
      writes.push({ typeId: type.id, versionNumber: type.versionNumber, ...plan });
    }
  }
  return { run, writes };
}

/**
 * Derives an open player in `tx`: the request's types read as they stand now, their rows
 * locked for share after his, so that a type withdrawn or changed since an earlier player
 * neither creates nor drops anything nor stamps an old version (CL-TAX-20, CL-TAX-22);
 * each type's plan written, a type waiting when its plan does or refuses a text, and, for
 * a regular run of every type in which no type waited, the instant of the run noted
 * (CL-JOU-05).
 */
async function deriveOpen<E>(
  tx: Transaction,
  job: RequestJob<E>,
  player: OpenPlayer,
): Promise<Result<PlayerOutcome, E>> {
  const { request } = job;
  const types = await derivedTypes(tx, request.eventTypeId);
  const { run, writes } = await writesOf(tx, { ...job, types }, player);
  const playerWrites = {
    playerId: player.id,
    cause: request.cause,
    followsOwnerChange: request.followsOwnerChange,
    taskRunId: job.ctx.taskRunId,
    types: writes,
  };
  const written = await writePlayer(tx, playerWrites, job.reactions);
  if (!written.ok) {
    return written;
  }
  const refusedTypes = new Set(written.value.map(({ typeId }) => typeId));
  const waits = types.length - writes.length + refusedTypes.size;
  if (waits === 0 && request.eventTypeId === null && run?.kind === 'regular') {
    const recorded = await recordDerivationRun(tx, player.id, player.at);
    if (!recorded.ok) {
      throw new Error('A player whose locked row keeps the calendar derivation refused his run.');
    }
  }
  return ok({ waits, refused: written.value });
}

/**
 * Derives `playerId` in `tx` (CL-TAX-19, CL-JOU-05): his row locked first, so that a
 * withdrawal waits for the run it would stop; nothing for a player whose status closes
 * the calendar derivation. Then the request's cursor moves to him.
 */
async function derivePlayer<E>(
  tx: Transaction,
  job: RequestJob<E>,
  playerId: string,
): Promise<Result<PlayerOutcome, E>> {
  const at = now();
  const [row] = await tx
    .select(PLAYER_FACTS)
    .from(followedPlayers)
    .where(eq(followedPlayers.id, playerId))
    .for('update');
  const isOpen = row !== undefined && statusGates(row.status).calendarDerivation;
  const outcome = isOpen ? await deriveOpen(tx, job, { ...row, id: playerId, at }) : ok(NOTHING);
  // A failure rolls this move back with the rest of his transaction.
  await tx
    .update(calendarDerivationRequests)
    .set({ progressCursor: playerId })
    .where(eq(calendarDerivationRequests.id, job.request.id));
  return outcome;
}

/** Runs `work` in a transaction of `db`, rolled back when it fails. */
async function inTransaction<T, E>(
  db: Database,
  work: (tx: Transaction) => Promise<Result<T, E>>,
): Promise<Result<T, E>> {
  let failure: Err<E> | undefined;
  try {
    return await db.transaction(async (tx) => {
      const result = await work(tx);
      if (!result.ok) {
        failure = result;
        tx.rollback();
      }
      return result;
    });
  } catch (error) {
    // The driver signals the rollback asked above with this error, and the failure is the answer.
    // The error can come from another copy of drizzle-orm, so `is` knows it by its kind.
    if (failure !== undefined && is(error, TransactionRollbackError)) {
      return failure;
    }
    throw error;
  }
}

/**
 * Derives the players of `job.request` left after its cursor, one transaction each, until
 * the deadline or the end of the lease taken at `takenAt`, whichever comes first, so that
 * no other run takes the request while this one still works on it: true when every one is
 * done, the request then deleted in a last transaction of its own.
 */
async function runRequest<E>(
  base: Pick<RequestJob<E>, 'ctx' | 'reactions'>,
  taken: Readonly<{ request: CalendarDerivationRequestRow; takenAt: EpochMs }>,
  tally: Tally,
): Promise<Result<boolean, E>> {
  const { db, deadline } = base.ctx;
  const { request } = taken;
  const until = Math.min(deadline, taken.takenAt + DERIVATION_LEASE_MS);
  const job = { ...base, request, frame: await scheduleFrame(db, now()) };
  const players = await playersOf(db, request);
  for (const playerId of players) {
    if (now() >= until) {
      return ok(false);
    }
    const outcome = await inTransaction(db, async (tx) => derivePlayer(tx, job, playerId));
    if (!outcome.ok) {
      return outcome;
    }
    tally.push({ playerId, outcome: outcome.value });
  }
  await db.delete(calendarDerivationRequests).where(eq(calendarDerivationRequests.id, request.id));
  return ok(true);
}

/**
 * Runs the due requests one after another until none is left or the deadline comes, each
 * player's outcome added to `tally`: how the call stopped, or the reactions' error.
 */
async function runDue<E>(
  base: Pick<RequestJob<E>, 'ctx' | 'reactions'>,
  tally: Tally,
): Promise<Result<DerivationProgress['kind'], E>> {
  const { db, deadline } = base.ctx;
  let at = now();
  while (at < deadline) {
    const request = await take(db, at);
    if (request === null) {
      return ok('done');
    }
    const finished = await runRequest(base, { request, takenAt: at }, tally);
    if (!finished.ok) {
      return finished;
    }
    if (!finished.value) {
      return ok('more');
    }
    at = now();
  }
  return ok((await isAnyDue(db, at)) ? 'more' : 'done');
}

/** The refused texts of a call, by player, type and code, never their text (TRV-44). */
function refusalsOf(tally: Tally): readonly RefusalNote[] {
  return tally.flatMap(({ playerId, outcome }) =>
    outcome.refused.map(({ typeId, refusal }) => ({
      playerId,
      eventTypeId: typeId,
      codes: refusal.breaches.map(({ kind }) => kind),
    })),
  );
}

/** Logs the refused texts of a call once, when there are any. */
function logRefusals(tally: Tally): void {
  const refusals = refusalsOf(tally);
  if (refusals.length > 0) {
    logger.warn('The calendar derivation could not write the description of some events.', {
      refusals,
    });
  }
}

/** The progress of a call that stopped as `kind`. */
function progressOf(kind: DerivationProgress['kind'], tally: Tally): DerivationProgress {
  let waits = 0;
  for (const { outcome } of tally) {
    waits += outcome.waits;
  }
  return { kind, waits, refusedTexts: refusalsOf(tally).length };
}

/**
 * Runs the due calendar derivation requests until none is left or `ctx.deadline` comes
 * (CL-TAX-19, CL-SUI-14, CL-SEN-25, CL-TEL-21, CL-JOU-05, ADR 0015, module map sections
 * 1.9 and 1.10). It takes the earliest request due, one no run holds or whose lease
 * lapsed, under a lease of 300 seconds, and derives its players in ascending id, one
 * transaction each, his row locked first, from the one after its cursor, until its
 * deadline or the end of the lease; a player whose status closes the calendar derivation
 * gets nothing. For each calendar-derived type of the request validated when his
 * transaction reads it, the qualifying games of his stored games, seasons and membership
 * give the events to create, which a live withdrawal fingerprint on the game's day blocks,
 * and those to drop: an event whose game no longer qualifies, by any run when its game
 * has not started and by a full run only when it has, with its case, after `reactions`,
 * which receive each drop and whose failure is the answer, the player's transaction rolled
 * back. A full run also gives his kept events the type's sheet version in force. Each
 * transaction requests one recalculation job per cause, and journals each event created
 * and dropped. A type waits, creating and dropping nothing, while the stored spans cannot
 * tell the season of a game it needs; a refused template text skips only its game; and a
 * regular run that covers every type notes the run's instant only when no type waited.
 * Refused texts are logged once per call, by player and code, never their text.
 */
export async function processDerivations<E>(
  ctx: DerivationContext,
  reactions: DerivationReactions<E>,
): Promise<Result<DerivationProgress, E>> {
  const tally: Tally = [];
  const stopped = await runDue({ ctx, reactions }, tally);
  logRefusals(tally);
  return stopped.ok ? ok(progressOf(stopped.value, tally)) : stopped;
}
