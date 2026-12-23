import { and, asc, eq, inArray } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { boxScores, caseHistoryEntries, cases, createTestDatabase, events, games } from '@/lib/db';
import { setDetectedStatus } from '@/lib/events';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { createCaseOfDetectedEvent } from './detected-case';
import { processRecalculationJobs } from './full-recalculation';
import { requestRecalculation } from './recalculate';
import { recalculatedCasesOf } from './recalculated-cases';

import type { RecalculationCause } from './recalculate';
import type { RecalculatedCase, RecalculatedCasesQuery } from './recalculated-cases';
import type { CaseRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

// The read and the jobs read the source's first season through the shared fake of the statistics source.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// 1 July 2025 at noon UTC, after the season of the games: the clock of every test.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// A budget an hour past the clock, so that one call drains a job.
const LATER = toEpochMs(T + 3_600_000);
const HOUR_MS = 3_600_000;
const SEASON = '2024-25';
const P01 = leaguePlayerId('p01');
const CONTRACT = 'contract-signing';
const OF_CONTRACT = { eventTypeId: CONTRACT, sheetEventTypeId: CONTRACT } as const;
// Few runs, since each builds and recalculates a database of its own.
const PROPERTY_RUNS = 4;

/** One of his games: its identifier and its scheduled start. */
type Game = Readonly<{ id: number; tipOff: EpochMs }>;

/** The columns of an event to write otherwise. */
type Columns = Partial<typeof events.$inferInsert>;

// A dismissal, without the version that `dismissAt` reads.
const DISMISS = { kind: 'dismiss', dismissal: { reason: 'not_an_event' } } as const;

/** Runs `run` with the clock at `at`, then puts the clock back. */
async function during<R>(at: number, run: () => Promise<R>): Promise<R> {
  const restore = installFakeClock(fixedClock(toEpochMs(at)));
  try {
    return await run();
  } finally {
    restore();
  }
}

/** Writes the media storm, the season and p01 with his lines. */
async function seed(db: Database): Promise<Database> {
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  await insertPlayer(db);
  await insertBoxScores(db, { playerId: P01, source: 'p01', season: SEASON });
  return db;
}

/** A database of the test's own at the clock T, seeded. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return seed(created.db);
}

/** His games of the season, each with its scheduled start, in order. */
async function gamesOf(db: Database): Promise<readonly Game[]> {
  const rows = await db
    .select({ id: games.id, tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, P01), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt));
  return rows.map(({ id, tipOff }) => ({ id, tipOff: toEpochMs(tipOff.getTime()) }));
}

/** His first two games. */
async function twoGames(db: Database): Promise<readonly [Game, Game]> {
  const [first, second] = await gamesOf(db);
  if (first === undefined || second === undefined) {
    throw new Error('p01 plays two games of the season');
  }
  return [first, second];
}

/** Writes a detected media storm of p01, recorded and dated at `at`; `overrides` replaces any column. */
async function detected(db: Database, at: number, overrides: Columns = {}) {
  const { playerId = P01, ...columns } = overrides;
  const dated = { referenceAt: new Date(at), createdAt: new Date(at) };
  return insertDetectedEvent(db, { playerId, overrides: { ...dated, ...columns } });
}

/** Writes a detected event at `at` with its own case, as the routing does: its id and its case's. */
async function routed(db: Database, at: number, overrides: Columns = {}) {
  const event = await detected(db, at, overrides);
  const caseId = await db.transaction(async (tx) => createCaseOfDetectedEvent(tx, event.id));
  return { eventId: event.id, caseId };
}

/** The owner's dismissal of the event at the instant `at`, on the version stored. */
async function dismissAt(db: Database, eventId: number, at: number) {
  await during(at, async () => {
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    const expectedVersion = row?.rowVersion ?? 0;
    const saved = await db.transaction(async (tx) =>
      setDetectedStatus(tx, eventId, { ...DISMISS, expectedVersion }),
    );
    if (!saved.ok) {
      throw new Error(`The change of event ${String(eventId)} was refused`);
    }
  });
}

/** Records a job of p01 with `cause` and runs every job (CL-SEN-16). */
async function recalculate(db: Database, cause: RecalculationCause = 'new_cases') {
  const scope = { kind: 'event_or_case_change', playerIds: [P01] } as const;
  await db.transaction(async (tx) => requestRecalculation(tx, scope, cause));
  return processRecalculationJobs({ db, budget: { endsAt: LATER } }, []);
}

/** The read of p01's cases in a transaction of its own. */
async function read(
  db: Database,
  query: Omit<RecalculatedCasesQuery, 'playerId'> & Readonly<{ playerId?: string }>,
) {
  return db.transaction(async (tx) => recalculatedCasesOf(tx, { playerId: P01, ...query }));
}

/** The fields of an expected case as a test writes them: its stored case, events and instant. */
type Fields = Readonly<{
  caseId: number | null;
  eventIds: readonly number[];
  referenceInstantAt: number | null;
}>;

/** The fields of an expected case, typed as the answer types them. */
function caseFieldsOf({ caseId, eventIds, referenceInstantAt }: Fields) {
  const [first, ...rest] = eventIds;
  if (first === undefined) {
    throw new Error('An expected case has an event');
  }
  return {
    caseId,
    eventIds: [first, ...rest] as const,
    referenceInstantAt: referenceInstantAt === null ? null : toEpochMs(referenceInstantAt),
  };
}

/** The answer for a counted media storm measured on `game`, an established game. */
const measuredOn = (game: Game, fields: Fields): RecalculatedCase => ({
  ...caseFieldsOf(fields),
  origin: 'tracked',
  counting: 'counted',
  status: 'measured',
  statusReason: null,
  measuredGame: { gameId: game.id, scheduledStartAt: game.tipOff },
  isMeasuredGameEstablished: true,
});

/** The answer for a kept media storm whose stored case awaits a game not played yet. */
const keptAwaiting = (fields: Fields): RecalculatedCase => ({
  ...caseFieldsOf(fields),
  origin: 'tracked',
  counting: 'kept',
  status: 'awaiting_game',
  statusReason: 'game_not_played_yet',
  measuredGame: null,
  isMeasuredGameEstablished: false,
});

/** The answer of the read: each event with its case, in the order given. */
const answered = (entries: readonly (readonly [number, RecalculatedCase | null])[]) =>
  ok(new Map(entries));

/** The rows that a read must leave as they are. */
async function rowsOf(tx: Transaction) {
  return {
    cases: await tx.select().from(cases).orderBy(asc(cases.id)),
    history: await tx.select().from(caseHistoryEntries).orderBy(asc(caseHistoryEntries.id)),
    events: await tx.select().from(events).orderBy(asc(events.id)),
  };
}

/** Logs every statement that `tx` sends into `statements`. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

/**
 * Two media storms before his first game, in one case once recalculated, the first one's;
 * the read then runs in a transaction that moves the second onto his second game.
 */
async function regroupingWorld() {
  const db = await database();
  const [first, second] = await twoGames(db);
  const earlier = await routed(db, first.tipOff - 3 * HOUR_MS);
  const later = await routed(db, first.tipOff - 2 * HOUR_MS);
  await recalculate(db);
  const moved = toEpochMs(second.tipOff - 2 * HOUR_MS);
  const moveLater = async (tx: Transaction) =>
    tx
      .update(events)
      .set({ referenceAt: new Date(moved) })
      .where(eq(events.id, later.eventId));
  return { db, first, second, earlier, later, moved, moveLater };
}

describe(
  'what the next recalculation writes for kept cases',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[CL-DET-15] [SEN-48] keeps the stored case as it is for a dismissal one millisecond before the start of the game the walk looks at, and measures it apart for one at that start', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      const reference = toEpochMs(game.tipOff - 2 * HOUR_MS);
      const at = (dismissedAt: number) => new Map([[eventId, toEpochMs(dismissedAt)]]);

      const justBefore = await read(db, {
        eventIds: [eventId],
        assumedDismissals: at(game.tipOff - 1),
      });
      const atStart = await read(db, { eventIds: [eventId], assumedDismissals: at(game.tipOff) });

      const kept = keptAwaiting({ caseId, eventIds: [eventId], referenceInstantAt: reference });
      const apart = measuredOn(game, {
        caseId,
        eventIds: [eventId],
        referenceInstantAt: reference,
      });
      const measuredApart = { ...apart, counting: 'measured_apart' } as const;
      expect(justBefore).toStrictEqual(answered([[eventId, kept]]));
      expect(atStart).toStrictEqual(answered([[eventId, measuredApart]]));
    });

    it('[CL-DET-15] gives no case for a kept case whose earliest-recorded event has none, since the write gives it none', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const event = await detected(db, game.tipOff - 2 * HOUR_MS);
      const dismissal = new Map([[event.id, toEpochMs(game.tipOff - HOUR_MS)]]);

      const answers = await read(db, { eventIds: [event.id], assumedDismissals: dismissal });

      expect(answers).toStrictEqual(answered([[event.id, null]]));
    });

    it('[CL-VUE-03] [CL-DET-15] gives a kept case of two events the stored case of its earliest-recorded event, by creation instant before id', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const stored = toEpochMs(game.tipOff - 2 * HOUR_MS);
      // Stored first, recorded last.
      const later = await routed(db, game.tipOff - HOUR_MS, { createdAt: new Date(stored) });
      const earlier = await routed(db, stored, { createdAt: new Date(stored - 1) });
      const dismissedAt = toEpochMs(game.tipOff - 1);
      const dismissals = new Map([
        [later.eventId, dismissedAt],
        [earlier.eventId, dismissedAt],
      ]);

      const answers = await read(db, { eventIds: [later.eventId], assumedDismissals: dismissals });

      const fields = {
        caseId: earlier.caseId,
        eventIds: [earlier.eventId, later.eventId],
        referenceInstantAt: stored,
      };
      const kept = keptAwaiting(fields);
      expect(answers).toStrictEqual(answered([[later.eventId, kept]]));
    });

    it('[CL-DET-15] [CL-VUE-03] gives a kept case its stored row, a reference instant of a type known in advance included, and counts it again once assumed reinstated', async () => {
      const db = await database();
      await insertEventType(db, { id: CONTRACT, name: 'Contract signing', knownInAdvance: true });
      const [game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS, OF_CONTRACT);
      await recalculate(db);
      await dismissAt(db, eventId, game.tipOff - HOUR_MS);
      await recalculate(db, 'event_dismissed');

      const stored = await read(db, { eventIds: [eventId] });
      const reinstated = await read(db, {
        eventIds: [eventId],
        assumedDismissals: new Map([[eventId, null]]),
      });

      const counted = measuredOn(game, { caseId, eventIds: [eventId], referenceInstantAt: null });
      const kept = { ...counted, counting: 'kept' } as const;
      expect(stored).toStrictEqual(answered([[eventId, kept]]));
      expect(reinstated).toStrictEqual(answered([[eventId, counted]]));
    });

    it('[CL-VUE-03] [CL-DET-15] gives a kept case the values that the write gives its stored row when a case of the write keeps that row', async () => {
      const { db, first, second, earlier, later, moved, moveLater } = await regroupingWorld();
      const dismissal = new Map([[earlier.eventId, toEpochMs(first.tipOff - HOUR_MS)]]);

      const answers = await db.transaction(async (tx) => {
        await moveLater(tx);
        const eventIds = [earlier.eventId, later.eventId];
        return recalculatedCasesOf(tx, { playerId: P01, eventIds, assumedDismissals: dismissal });
      });

      const fields = { caseId: earlier.caseId, referenceInstantAt: moved };
      const ofLater = measuredOn(second, { ...fields, eventIds: [later.eventId] });
      const ofEarlier = measuredOn(second, { ...fields, eventIds: [earlier.eventId] });
      const kept = { ...ofEarlier, counting: 'kept' } as const;
      expect(answers).toStrictEqual(
        answered([
          [earlier.eventId, kept],
          [later.eventId, ofLater],
        ]),
      );
    });

    it('[CL-SEN-16] writes nothing and locks nothing: every statement of the read is a select', async () => {
      const { db, first, earlier, later, moveLater } = await regroupingWorld();
      const dismissal = new Map([[earlier.eventId, toEpochMs(first.tipOff - HOUR_MS)]]);
      const statements: string[] = [];

      const seen = await db.transaction(async (tx) => {
        await moveLater(tx);
        const before = await rowsOf(tx);
        recordStatements(tx, statements);
        const eventIds = [earlier.eventId, later.eventId];
        await recalculatedCasesOf(tx, { playerId: P01, eventIds, assumedDismissals: dismissal });
        const sent = [...statements];
        return { before, sent, after: await rowsOf(tx) };
      });

      const written = seen.sent.filter((statement) => !statement.startsWith('select '));
      const locking = seen.sent.filter((statement) => /for (?:update|share)/i.test(statement));
      expect(seen.sent.length).toBeGreaterThan(0);
      expect(written).toStrictEqual([]);
      expect(locking).toStrictEqual([]);
      expect(seen.after).toStrictEqual(seen.before);
    });
  },
);

/** An event of a run: before his first game or between his first two, and its dismissal. */
const runEvent = fc.record({
  slot: fc.constantFrom('before_first', 'between'),
  dismissal: fc.constantFrom('none', 'before_first_start', 'at_first_start'),
});

/** The events of a run, at most three, and whether a job attaches their cases before the read. */
const scenario = fc.record({
  runEvents: fc.array(runEvent, { minLength: 1, maxLength: 3 }),
  isRecalculatedFirst: fc.boolean(),
});

/** The value that an arbitrary draws. */
type Drawn<A> = A extends fc.Arbitrary<infer V> ? V : never;

/** A written event of a run and the instant of its dismissal, null when it is not dismissed. */
type RunEvent = Readonly<{ eventId: number; dismissedAt: EpochMs | null }>;

/**
 * Writes the events of a run, each with its own case and recorded before his first game,
 * so that every dismissal follows it.
 */
async function writeRun(
  db: Database,
  runEvents: readonly Drawn<typeof runEvent>[],
  [first, second]: readonly [Game, Game],
): Promise<readonly RunEvent[]> {
  const written: RunEvent[] = [];
  const createdAt = new Date(first.tipOff - 4 * HOUR_MS);
  for (const [index, { slot, dismissal }] of runEvents.entries()) {
    const tipOff = slot === 'before_first' ? first.tipOff : second.tipOff;
    const { eventId } = await routed(db, tipOff - (index + 1) * HOUR_MS, { createdAt });
    const offset = dismissal === 'before_first_start' ? -1 : 0;
    const dismissedAt = dismissal === 'none' ? null : toEpochMs(first.tipOff + offset);
    written.push({ eventId, dismissedAt });
  }
  return written;
}

/** What the property compares: a stored case, its measured game's start, and a kept case's whole row. */
type Compared = Readonly<{
  caseId: number | 'new';
  status: string;
  statusReason: string | null;
  measuredGameId: number | null;
  origin: string;
  referenceInstantAt: number | null;
  scheduledStartAt: number | null;
  keptRow: unknown;
}>;

/** What the answer says the run writes; a kept case's row is the one before the run. */
function expectedOf(answer: RecalculatedCase, before: readonly CaseRow[]): Compared {
  const { caseId, status, statusReason, origin, referenceInstantAt, measuredGame } = answer;
  return {
    caseId: caseId ?? 'new',
    status,
    statusReason,
    measuredGameId: measuredGame?.gameId ?? null,
    origin,
    referenceInstantAt,
    scheduledStartAt: measuredGame?.scheduledStartAt ?? null,
    keptRow: answer.counting === 'kept' ? before.find(({ id }) => id === caseId) : null,
  };
}

/**
 * The stored case of `eventId` after the run, or, for a kept case, that of its
 * earliest-recorded event, by creation instant then id.
 */
async function storedCaseIdOf(db: Database, eventId: number, answer: RecalculatedCase) {
  const ofCase = answer.counting === 'kept' ? answer.eventIds : [eventId];
  const [earliest] = await db
    .select({ caseId: events.caseId })
    .from(events)
    .where(inArray(events.id, [...ofCase]))
    .orderBy(asc(events.createdAt), asc(events.id));
  return earliest?.caseId ?? 0;
}

/** What the run wrote in the stored case of `eventId`; a case that did not exist before is new. */
async function actualOf(
  db: Database,
  eventId: number,
  of: Readonly<{ answer: RecalculatedCase; before: readonly CaseRow[] }>,
): Promise<Compared> {
  const caseId = await storedCaseIdOf(db, eventId, of.answer);
  const [stored] = await db
    .select({ row: cases, scheduledStartAt: games.scheduledStartAt })
    .from(cases)
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .where(eq(cases.id, caseId));
  if (stored === undefined) {
    throw new Error(`Event ${String(eventId)} has no case after the run`);
  }
  const { row, scheduledStartAt } = stored;
  return {
    caseId: of.before.some(({ id }) => id === row.id) ? row.id : 'new',
    status: row.status,
    statusReason: row.statusReason,
    measuredGameId: row.measuredGameId,
    origin: row.origin,
    referenceInstantAt: row.referenceInstantAt?.getTime() ?? null,
    scheduledStartAt: scheduledStartAt?.getTime() ?? null,
    keptRow: of.answer.counting === 'kept' ? row : null,
  };
}

/** The answer for `eventId`, which every event of a run has. */
function answerOf(answers: Awaited<ReturnType<typeof read>>, eventId: number): RecalculatedCase {
  const answer = answers.ok ? answers.value.get(eventId) : null;
  if (answer === undefined || answer === null) {
    throw new Error(`No answer for event ${String(eventId)}`);
  }
  return answer;
}

/**
 * One run of the property, on a database of its own: the read, then the dismissals and the
 * job; gives what the job wrote and what the read answered, event by event.
 */
async function runOf({ runEvents, isRecalculatedFirst }: Drawn<typeof scenario>) {
  const created = await createTestDatabase();
  try {
    const db = await seed(created.db);
    const written = await writeRun(db, runEvents, await twoGames(db));
    if (isRecalculatedFirst) {
      await recalculate(db);
    }
    const eventIds = written.map(({ eventId }) => eventId);
    const assumed = written.flatMap(({ eventId, dismissedAt }) =>
      dismissedAt === null ? [] : [[eventId, dismissedAt] as const],
    );
    const answers = await read(db, { eventIds, assumedDismissals: new Map(assumed) });
    const before = await db.select().from(cases).orderBy(asc(cases.id));
    for (const [eventId, at] of assumed) {
      await dismissAt(db, eventId, at);
    }
    await recalculate(db, 'event_dismissed');

    const actual: Compared[] = [];
    for (const eventId of eventIds) {
      actual.push(await actualOf(db, eventId, { answer: answerOf(answers, eventId), before }));
    }
    const expected = eventIds.map((eventId) => expectedOf(answerOf(answers, eventId), before));
    return { actual, expected };
  } finally {
    await created.close();
  }
}

describe('the read and the recalculation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-48] [CL-DET-15] [CL-SEN-16] [CL-VUE-03] answers for each event what the recalculation then writes in its stored case', async () => {
    onTestFinished(installFakeClock(fixedClock(T)));

    await fc.assert(
      fc.asyncProperty(scenario, async (drawn) => {
        const { actual, expected } = await runOf(drawn);
        expect(actual).toStrictEqual(expected);
      }),
      { numRuns: PROPERTY_RUNS },
    );
  });
});
