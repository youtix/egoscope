import { and, asc, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { boxScores, caseHistoryEntries, cases, createTestDatabase, events, games } from '@/lib/db';
import { setDetectedStatus } from '@/lib/events';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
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
// An imported event's source, dated before every game of the season, so that it precedes the measured one.
const PUBLISHED = { publicationDateOn: '2024-10-01' } as const;
// Few runs, since each builds and recalculates a database of its own; the first ones are the `EXAMPLES`.
const PROPERTY_RUNS = 25;

/** One of his games: its identifier and its scheduled start. */
type Game = Readonly<{ id: number; tipOff: EpochMs }>;

/** The columns of an event to write otherwise. */
type Columns = Partial<typeof events.$inferInsert>;

// A dismissal, without the version that `dismissAt` reads.
const DISMISS = { kind: 'dismiss', dismissal: { reason: 'not_an_event' } } as const;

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
  const dated = { referenceAt: new Date(at), createdAt: new Date(at) };
  return insertDetectedEvent(db, { playerId: P01, overrides: { ...dated, ...overrides } });
}

/** Writes a detected event at `at` with its own case, as the routing does: its id and its case's. */
async function routed(db: Database, at: number, overrides: Columns = {}) {
  const event = await detected(db, at, overrides);
  const caseId = await db.transaction(async (tx) => createCaseOfDetectedEvent(tx, event.id));
  return { eventId: event.id, caseId };
}

/** The owner's dismissal of the event at the instant `at`, on the version stored. */
async function dismissAt(db: Database, eventId: number, at: EpochMs) {
  const restore = installFakeClock(fixedClock(at));
  try {
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    const expectedVersion = row?.rowVersion ?? 0;
    const saved = await db.transaction(async (tx) =>
      setDetectedStatus(tx, eventId, { ...DISMISS, expectedVersion }),
    );
    if (!saved.ok) {
      throw new Error(`The change of event ${String(eventId)} was refused`);
    }
  } finally {
    restore();
  }
}

/** Records a job of p01 with `cause` and runs every job (CL-SEN-16). */
async function recalculate(db: Database, cause: RecalculationCause = 'new_cases') {
  const scope = { kind: 'event_or_case_change', playerIds: [P01] } as const;
  await db.transaction(async (tx) => requestRecalculation(tx, scope, cause));
  return processRecalculationJobs({ db, budget: { endsAt: LATER } }, []);
}

/** The read of p01's cases in a transaction of its own. */
async function read(db: Database, query: Omit<RecalculatedCasesQuery, 'playerId'>) {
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

    it('[CL-VUE-03] [CL-DET-15] gives a kept case of two events the stored case of its earliest-recorded event, by creation instant then id, whatever their reference instants', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const recorded = game.tipOff - 5 * HOUR_MS;
      // The lowest id and the earliest reference instant, but recorded last.
      const last = await routed(db, game.tipOff - 3 * HOUR_MS, {
        createdAt: new Date(recorded + 1),
      });
      const createdAt = new Date(recorded);
      const earliest = await routed(db, game.tipOff - HOUR_MS, { createdAt });
      const tied = await routed(db, game.tipOff - 2 * HOUR_MS, { createdAt });
      const eventIds = [last.eventId, tied.eventId, earliest.eventId];
      const dismissedAt = toEpochMs(game.tipOff - 1);
      const assumedDismissals = new Map(eventIds.map((eventId) => [eventId, dismissedAt]));

      const answers = await read(db, { eventIds: [last.eventId], assumedDismissals });

      const { caseId } = earliest;
      const kept = keptAwaiting({ caseId, eventIds, referenceInstantAt: game.tipOff - HOUR_MS });
      expect(answers).toStrictEqual(answered([[last.eventId, kept]]));
    });

    it('[CL-DET-15] reads the stored rows of kept cases in one statement, and sends none when the dismissed case is measured apart', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const { eventId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      const statementsAt = async (dismissedAt: number) => {
        const statements: string[] = [];
        const assumedDismissals = new Map([[eventId, toEpochMs(dismissedAt)]]);
        await db.transaction(async (tx) => {
          recordStatements(tx, statements);
          await recalculatedCasesOf(tx, { playerId: P01, eventIds: [eventId], assumedDismissals });
        });
        return statements.filter((statement) => statement.includes('left join "cases"')).length;
      };

      const ofKept = await statementsAt(game.tipOff - 1);
      const ofApart = await statementsAt(game.tipOff);

      expect({ ofKept, ofApart }).toStrictEqual({ ofKept: 1, ofApart: 0 });
    });

    it('[CL-DET-15] [CL-VUE-03] gives a kept case its stored row, a reference instant of a type known in advance included, and counts it again once assumed reinstated', async () => {
      const db = await database();
      await insertEventType(db, { id: CONTRACT, name: 'Contract signing', knownInAdvance: true });
      const [game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS, OF_CONTRACT);
      await recalculate(db);
      await dismissAt(db, eventId, toEpochMs(game.tipOff - HOUR_MS));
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
      const locking = seen.sent.filter((statement) =>
        /\bfor (?:no key update|update|key share|share)\b/i.test(statement),
      );
      expect(seen.sent.length).toBeGreaterThan(0);
      expect(written).toStrictEqual([]);
      expect(locking).toStrictEqual([]);
      expect(seen.after).toStrictEqual(seen.before);
    });
  },
);

/**
 * An event of a run: detected or imported; whether a detected one has its own case before
 * any job, as the routing gives it; before his first game or between his first two; how long
 * before his first game it is recorded; whether its date is moved onto the other game before
 * the read; and the dismissal of a detected one.
 */
const runEvent = fc.record({
  origin: fc.constantFrom('detected', 'historical'),
  isRouted: fc.boolean(),
  slot: fc.constantFrom('before_first', 'between'),
  recordedHoursBefore: fc.integer({ min: 4, max: 6 }),
  isMoved: fc.boolean(),
  dismissal: fc.constantFrom('none', 'before_first_start', 'at_first_start'),
});

/** The events of a run, at most three, and whether a job writes their cases before the moves and the read. */
const scenario = fc.record({
  runEvents: fc.array(runEvent, { minLength: 1, maxLength: 3 }),
  isRecalculatedFirst: fc.boolean(),
});

/** The value that an arbitrary draws. */
type Drawn<A> = A extends fc.Arbitrary<infer V> ? V : never;

/** A detected event of a run with its own case, recorded first, neither moved nor dismissed; `drawn` replaces any value. */
const example = (drawn: Partial<Drawn<typeof runEvent>> = {}): Drawn<typeof runEvent> => ({
  origin: 'detected',
  isRouted: true,
  slot: 'before_first',
  recordedHoursBefore: 6,
  isMoved: false,
  dismissal: 'none',
  ...drawn,
});

const IMPORTED = example({ origin: 'historical' });
// An event that joins the case of one recorded before it, then leaves it for the other game.
const LEAVING = { isRouted: false, recordedHoursBefore: 5, isMoved: true } as const;
// An event that joins, from the other game, the case of one recorded no earlier.
const JOINING = example({ slot: 'between', isMoved: true });
const BEFORE_START = { dismissal: 'before_first_start' } as const;

/** The runs that every execution holds: each kind of answer, whatever the seed draws. */
const EXAMPLES: [Drawn<typeof scenario>][] = [
  // A new tracked case left by a historical one, then a new historical case left by a tracked one.
  [{ runEvents: [IMPORTED, example(LEAVING)], isRecalculatedFirst: true }],
  [{ runEvents: [example(), { ...IMPORTED, ...LEAVING }], isRecalculatedFirst: true }],
  // A historical case that keeps its origin when a detected event recorded first joins it.
  [{ runEvents: [JOINING, IMPORTED], isRecalculatedFirst: true }],
  // A kept case: its row rewritten by the case that keeps it, its row as it was, and none.
  [{ runEvents: [IMPORTED, example({ ...LEAVING, ...BEFORE_START })], isRecalculatedFirst: true }],
  [{ runEvents: [example(BEFORE_START)], isRecalculatedFirst: true }],
  [{ runEvents: [example({ ...BEFORE_START, isRouted: false })], isRecalculatedFirst: false }],
  // A case measured apart.
  [{ runEvents: [example({ dismissal: 'at_first_start' })], isRecalculatedFirst: false }],
];

/** A written event of a run: the game its case is on at the read, and its dismissal's instant, null for none. */
type RunEvent = Readonly<{
  eventId: number;
  gameId: number;
  recordedHoursBefore: number;
  dismissedAt: EpochMs | null;
  move: (() => Promise<unknown>) | null;
}>;

/** Writes the `index`th event of a run, with its own case when it is routed. */
async function writeRunEvent(
  db: Database,
  drawn: Drawn<typeof runEvent>,
  at: Readonly<{ index: number; games: readonly [Game, Game]; originImportId: number }>,
): Promise<RunEvent> {
  const [first, second] = at.games;
  const { origin, slot, recordedHoursBefore, isMoved, dismissal } = drawn;
  const [from, other] = slot === 'before_first' ? [first, second] : [second, first];
  const dateOn = (game: Game) => ({
    referenceAt: new Date(game.tipOff - (at.index + 1) * HOUR_MS),
  });
  const columns = {
    ...dateOn(from),
    createdAt: new Date(first.tipOff - recordedHoursBefore * HOUR_MS),
  };
  const isDetected = origin === 'detected';
  const { id } = isDetected
    ? await insertDetectedEvent(db, { playerId: P01, overrides: columns })
    : await insertHistoricalEvent(db, {
        playerId: P01,
        originImportId: at.originImportId,
        overrides: { ...columns, referenceOffsetMinutes: 0, referenceDatePrecision: 'exact' },
      });
  if (!isDetected) {
    await insertEventSource(db, { playerEventId: id, overrides: PUBLISHED });
  } else if (drawn.isRouted) {
    await db.transaction(async (tx) => createCaseOfDetectedEvent(tx, id));
  }
  const offset = dismissal === 'before_first_start' ? -1 : 0;
  return {
    eventId: id,
    gameId: isMoved ? other.id : from.id,
    recordedHoursBefore,
    dismissedAt: isDetected && dismissal !== 'none' ? toEpochMs(first.tipOff + offset) : null,
    move: isMoved
      ? async () => db.update(events).set(dateOn(other)).where(eq(events.id, id))
      : null,
  };
}

/** The answer of the read for each event of a run. */
type Answers = ReadonlyMap<number, RecalculatedCase | null>;

/** Whether the run leaves the row of the kept case `answer` as it was: no evaluated case keeps it. */
const isRowLeft = (answer: RecalculatedCase, answers: Answers): boolean =>
  answer.counting === 'kept' &&
  [...answers.values()].every(
    (other) => other?.caseId !== answer.caseId || other.counting === 'kept',
  );

/** What the answer says the run writes, null for no case; the row of a case left as it was is the one before the run. */
function expectedOf(
  answer: RecalculatedCase | null,
  of: Readonly<{ answers: Answers; before: readonly CaseRow[] }>,
) {
  if (answer === null) {
    return null;
  }
  const { caseId, status, statusReason, origin, referenceInstantAt, measuredGame } = answer;
  return {
    caseId: caseId ?? 'new',
    status,
    statusReason,
    measuredGameId: measuredGame?.gameId ?? null,
    origin,
    referenceInstantAt,
    scheduledStartAt: measuredGame?.scheduledStartAt ?? null,
    keptRow: isRowLeft(answer, of.answers) ? of.before.find(({ id }) => id === caseId) : null,
  };
}

/**
 * What the run left in the stored case of the event `eventId`, null when it has none; a case
 * that did not exist before is new.
 */
async function actualOf(
  db: Database,
  eventId: number,
  of: Readonly<{ isRowCompared: boolean; before: readonly CaseRow[] }>,
) {
  const [stored] = await db
    .select({ row: cases, scheduledStartAt: games.scheduledStartAt })
    .from(events)
    .innerJoin(cases, eq(cases.id, events.caseId))
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .where(eq(events.id, eventId));
  if (stored === undefined) {
    return null;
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
    keptRow: of.isRowCompared ? row : null,
  };
}

/** The earliest-recorded event of those on the game of `event`, by creation instant then id: his cases have one type. */
function earliestWith(event: RunEvent, written: readonly RunEvent[]): number {
  const [earliest = event] = written
    .filter(({ gameId }) => gameId === event.gameId)
    .toSorted((one, other) => other.recordedHoursBefore - one.recordedHoursBefore);
  return earliest.eventId;
}

/** Writes the events of a run and their cases, a job's when it runs first, then moves those that move. */
async function writeRun(db: Database, { runEvents, isRecalculatedFirst }: Drawn<typeof scenario>) {
  const request = await insertRequest(db, { playerId: P01 });
  const { id: originImportId } = await insertImport(db, { request });
  const ofGames = await twoGames(db);
  const written: RunEvent[] = [];
  for (const [index, drawn] of runEvents.entries()) {
    written.push(await writeRunEvent(db, drawn, { index, games: ofGames, originImportId }));
  }
  if (isRecalculatedFirst) {
    await recalculate(db);
  }
  for (const { move } of written) {
    await move?.();
  }
  return written;
}

/**
 * One run of the property, on a database of its own: the read, then the dismissals and the
 * job; gives, event by event, what the read answered and what the job left in its case, or,
 * for a kept case and for no case, in that of the earliest-recorded event of its game.
 */
async function runOf(drawn: Drawn<typeof scenario>) {
  const created = await createTestDatabase();
  try {
    const db = await seed(created.db);
    const written = await writeRun(db, drawn);
    const assumed = written.flatMap(({ eventId, dismissedAt }) =>
      dismissedAt === null ? [] : [[eventId, dismissedAt] as const],
    );
    const eventIds = written.map(({ eventId }) => eventId);
    const seen = await read(db, { eventIds, assumedDismissals: new Map(assumed) });
    const answers: Answers = seen.ok ? seen.value : new Map();
    const before = await db.select().from(cases).orderBy(asc(cases.id));
    for (const [eventId, at] of assumed) {
      await dismissAt(db, eventId, at);
    }
    await recalculate(db, 'event_dismissed');

    const actual: Awaited<ReturnType<typeof actualOf>>[] = [];
    const expected: ReturnType<typeof expectedOf>[] = [];
    for (const event of written) {
      const answer = answers.get(event.eventId) ?? null;
      const isWritten = answer !== null && answer.counting !== 'kept';
      const eventId = isWritten ? event.eventId : earliestWith(event, written);
      const isRowCompared = answer !== null && isRowLeft(answer, answers);
      actual.push(await actualOf(db, eventId, { isRowCompared, before }));
      expected.push(expectedOf(answer, { answers, before }));
    }
    return { actual, expected };
  } finally {
    await created.close();
  }
}

describe('the read and the recalculation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-48] [CL-DET-15] [CL-SEN-16] [CL-VUE-03] answers for each event what the recalculation then writes in its stored case, a new one included, whatever its origin', async () => {
    onTestFinished(installFakeClock(fixedClock(T)));

    await fc.assert(
      fc.asyncProperty(scenario, async (drawn) => {
        const { actual, expected } = await runOf(drawn);
        expect(actual).toStrictEqual(expected);
      }),
      { numRuns: PROPERTY_RUNS, examples: EXAMPLES },
    );
  });
});
