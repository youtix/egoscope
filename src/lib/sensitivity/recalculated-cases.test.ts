import { and, asc, eq, inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  cases,
  createTestDatabase,
  events,
  followedPlayers,
  games,
  seasons,
} from '@/lib/db';
import { setDetectedStatus } from '@/lib/events';
import { err, ok } from '@/lib/result';
import { statsSource } from '@/lib/stats-source';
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
import { excludeCase } from './manual-decisions';
import { requestRecalculation } from './recalculate';
import { recalculatedCasesOf } from './recalculated-cases';

import type { RecalculatedCase, RecalculatedCasesQuery } from './recalculated-cases';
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
// An imported event's source, dated before every game of the season, so that it precedes the measured one.
const PUBLISHED = { publicationDateOn: '2024-10-01' } as const;
// An identifier that names no event of any test.
const NO_EVENT = 999_999;

/** One of his games: its identifier and its scheduled start. */
type Game = Readonly<{ id: number; tipOff: EpochMs }>;

/** The columns of an event to write otherwise. */
type Columns = Partial<typeof events.$inferInsert>;

/** A change of an event's status, without the version that `changeAt` reads. */
type Change =
  | Readonly<{ kind: 'dismiss'; dismissal: Readonly<{ reason: 'not_an_event' }> }>
  | Readonly<{ kind: 'reinstate' }>;

const DISMISS: Change = { kind: 'dismiss', dismissal: { reason: 'not_an_event' } };
const REINSTATE: Change = { kind: 'reinstate' };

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

/** The instant two hours before the scheduled start of `game`. */
const twoHoursBefore = (game: Game): number => game.tipOff - 2 * HOUR_MS;

/** Takes the lines of the started `game` away, so that his participation in it is unknown. */
async function unpublish(db: Database, game: Game) {
  await db.delete(boxScores).where(eq(boxScores.gameId, game.id));
  await db
    .update(games)
    .set({ homeLinesPublished: false, awayLinesPublished: false })
    .where(eq(games.id, game.id));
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

/** The owner's change of the event's status at the clock T, on the version stored. */
async function change(db: Database, eventId: number, made: Change) {
  const [row] = await db.select().from(events).where(eq(events.id, eventId));
  const expectedVersion = row?.rowVersion ?? 0;
  const saved = await db.transaction(async (tx) =>
    setDetectedStatus(tx, eventId, { ...made, expectedVersion }),
  );
  if (!saved.ok) {
    throw new Error(`The change of event ${String(eventId)} was refused`);
  }
}

/** Records a job of p01's new cases and runs every job (CL-SEN-16). */
async function recalculate(db: Database) {
  const scope = { kind: 'event_or_case_change', playerIds: [P01] } as const;
  await db.transaction(async (tx) => requestRecalculation(tx, scope, 'new_cases'));
  return processRecalculationJobs({ db, budget: { endsAt: LATER } }, []);
}

/** Writes a media storm of p01 that an import brought, recorded and dated to the minute at `at`. */
async function historical(db: Database, at: number) {
  const request = await insertRequest(db, { playerId: P01 });
  const { id: originImportId } = await insertImport(db, { request });
  const event = await insertHistoricalEvent(db, {
    playerId: P01,
    originImportId,
    overrides: {
      referenceAt: new Date(at),
      referenceOffsetMinutes: 0,
      referenceDatePrecision: 'exact',
      createdAt: new Date(at),
    },
  });
  await insertEventSource(db, { playerEventId: event.id, overrides: PUBLISHED });
  return event;
}

/**
 * Two media storms before his first game, in one case once recalculated, that of the first
 * recorded, `holder`; the second, `leaving`, is then moved onto his second game, and is
 * detected when the first is imported, imported when it is detected.
 */
async function leavingWorld(leavingOrigin: 'detected' | 'historical') {
  const db = await database();
  const [first, second] = await twoGames(db);
  const [holderAt, leavingAt] = [first.tipOff - 3 * HOUR_MS, first.tipOff - 2 * HOUR_MS];
  const [writeHolder, writeLeaving] =
    leavingOrigin === 'detected' ? [historical, detected] : [detected, historical];
  const { id: holder } = await writeHolder(db, holderAt);
  const { id: leaving } = await writeLeaving(db, leavingAt);
  await recalculate(db);
  const joined = eq(events.id, leaving);
  const [row] = await db.select({ caseId: events.caseId }).from(events).where(joined);
  await db
    .update(events)
    .set({ referenceAt: new Date(second.tipOff - 2 * HOUR_MS) })
    .where(joined);
  return { db, first, second, holder, leaving, caseId: row?.caseId ?? 0 };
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

/** The answer for a counted media storm awaiting its game for `statusReason`. */
const awaiting = (
  { statusReason, ...fields }: Fields & Pick<RecalculatedCase, 'statusReason'>,
  game: Game | null,
): RecalculatedCase => ({
  ...caseFieldsOf(fields),
  origin: 'tracked',
  counting: 'counted',
  status: 'awaiting_game',
  statusReason,
  measuredGame: game === null ? null : { gameId: game.id, scheduledStartAt: game.tipOff },
  isMeasuredGameEstablished: false,
});

/** The answer of the read: each event with its case, in the order given. */
const answered = (entries: readonly (readonly [number, RecalculatedCase | null])[]) =>
  ok(new Map(entries));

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

describe(
  'what the next recalculation writes for the cases of events',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[CL-SEN-05] gives a detected event before its game its case awaiting that game, not yet played, with its scheduled start', async () => {
      const db = await database();
      const played = await gamesOf(db);
      const game = played[2] ?? null;
      const tipOff = game?.tipOff ?? 0;
      // His games from the third on are still to be played at the clock of the test.
      const unplayed = played.slice(2).map(({ id }) => id);
      await db.update(games).set({ status: 'scheduled' }).where(inArray(games.id, unplayed));
      await db.delete(boxScores).where(inArray(boxScores.gameId, unplayed));

      const answers = await during(tipOff - HOUR_MS, async () => {
        const { eventId, caseId } = await routed(db, tipOff - 2 * HOUR_MS);
        await recalculate(db);
        return { eventId, caseId, read: await read(db, { eventIds: [eventId] }) };
      });

      const { eventId, caseId } = answers;
      const fields = { caseId, eventIds: [eventId], referenceInstantAt: tipOff - 2 * HOUR_MS };
      const notPlayed = awaiting({ ...fields, statusReason: 'game_not_played_yet' }, game);
      expect(answers.read).toStrictEqual(answered([[eventId, notPlayed]]));
    });

    it('[CL-DET-09] [CL-SEN-28] counts the case of two events from the one not assumed dismissed, on the same stored case and game, one key per distinct event in the order given', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const first = await routed(db, game.tipOff - 3 * HOUR_MS);
      const second = await routed(db, game.tipOff - HOUR_MS);
      await recalculate(db);
      const eventIds = [second.eventId, first.eventId, second.eventId];

      const stored = await read(db, { eventIds });
      const assumed = await read(db, {
        eventIds,
        assumedDismissals: new Map([[first.eventId, T]]),
      });

      const both = [first.eventId, second.eventId] as const;
      const asStored = measuredOn(game, {
        caseId: first.caseId,
        eventIds: both,
        referenceInstantAt: toEpochMs(game.tipOff - 3 * HOUR_MS),
      });
      const fromSecond = { ...asStored, referenceInstantAt: toEpochMs(game.tipOff - HOUR_MS) };
      const answer = (value: RecalculatedCase) =>
        answered([
          [second.eventId, value],
          [first.eventId, value],
        ]);
      const keys = assumed.ok ? [...assumed.value.keys()] : [];
      expect(stored).toStrictEqual(answer(asStored));
      expect(assumed).toStrictEqual(answer(fromSecond));
      expect(keys).toStrictEqual([second.eventId, first.eventId]);
    });

    it('[CL-DET-15] [SEN-48] answers for an assumed dismissal or reinstatement what it answers once the same change is stored at the same instant', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      await recalculate(db);
      const eventIds = [eventId];

      const assumedDismissal = await read(db, {
        eventIds,
        assumedDismissals: new Map([[eventId, T]]),
      });
      await change(db, eventId, DISMISS);
      const storedDismissal = await read(db, { eventIds });
      const assumedReinstatement = await read(db, {
        eventIds,
        assumedDismissals: new Map([[eventId, null]]),
      });
      await change(db, eventId, REINSTATE);
      const storedReinstatement = await read(db, { eventIds });

      const fields = { caseId, eventIds, referenceInstantAt: game.tipOff - 2 * HOUR_MS };
      const counted = measuredOn(game, fields);
      const apart = { ...counted, counting: 'measured_apart' } as const;
      expect(assumedDismissal).toStrictEqual(answered([[eventId, apart]]));
      expect(storedDismissal).toStrictEqual(assumedDismissal);
      expect(assumedReinstatement).toStrictEqual(answered([[eventId, counted]]));
      expect(storedReinstatement).toStrictEqual(assumedReinstatement);
    });

    it('[CL-SEN-05] gives a case of a season whose games are not read statistics pending with no game', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      await db.update(seasons).set({ coverageFetchedAt: null }).where(eq(seasons.season, SEASON));

      const answers = await read(db, { eventIds: [eventId] });

      const fields = { caseId, eventIds: [eventId], referenceInstantAt: game.tipOff - 2 * HOUR_MS };
      const pending = awaiting({ ...fields, statusReason: 'statistics_pending' }, null);
      expect(answers).toStrictEqual(answered([[eventId, pending]]));
    });

    it('[CL-SEN-05] gives a case statistics pending on a started game whose participation is unknown, not established, then measured once his box score is complete', async () => {
      const db = await database();
      // His second game, since his team at his first comes from no earlier line.
      const [, game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      await unpublish(db, game);

      const pending = await read(db, { eventIds: [eventId] });
      await insertBoxScores(db, { playerId: P01, source: 'p01', season: SEASON });
      await db
        .update(games)
        .set({ homeLinesPublished: true, awayLinesPublished: true })
        .where(eq(games.id, game.id));
      const measured = await read(db, { eventIds: [eventId] });

      const fields = { caseId, eventIds: [eventId], referenceInstantAt: game.tipOff - 2 * HOUR_MS };
      const onGame = awaiting({ ...fields, statusReason: 'statistics_pending' }, game);
      expect(pending).toStrictEqual(answered([[eventId, onGame]]));
      expect(measured).toStrictEqual(answered([[eventId, measuredOn(game, fields)]]));
    });

    it('[CL-DET-15] [CL-SEN-05] gives a kept case the measured game of its stored row, not established while his participation is unknown', async () => {
      const db = await database();
      const [, game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      await unpublish(db, game);
      await recalculate(db);
      const assumedDismissals = new Map([[eventId, toEpochMs(game.tipOff - 1)]]);

      const answers = await read(db, { eventIds: [eventId], assumedDismissals });

      const fields = { caseId, eventIds: [eventId], referenceInstantAt: game.tipOff - 2 * HOUR_MS };
      const pending = awaiting({ ...fields, statusReason: 'statistics_pending' }, game);
      expect(answers).toStrictEqual(answered([[eventId, { ...pending, counting: 'kept' }]]));
    });

    it('[CL-VUE-03] gives an event without a case no stored case, the rest evaluated', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const event = await detected(db, game.tipOff - 2 * HOUR_MS);

      const answers = await read(db, { eventIds: [event.id] });

      const fields = {
        caseId: null,
        eventIds: [event.id],
        referenceInstantAt: game.tipOff - 2 * HOUR_MS,
      };
      expect(answers).toStrictEqual(answered([[event.id, measuredOn(game, fields)]]));
    });

    it('[CL-VUE-03] gives an event moved onto the game of a stored case that case, with its events, and the event left behind its own case', async () => {
      const db = await database();
      const [first, second] = await twoGames(db);
      const stayed = await routed(db, first.tipOff - 3 * HOUR_MS);
      // Recorded first, so that the case already on the game wins over its own.
      const recorded = { createdAt: new Date(first.tipOff - 4 * HOUR_MS) };
      const moving = await routed(db, second.tipOff - 3 * HOUR_MS, recorded);
      const left = await routed(db, second.tipOff - 2 * HOUR_MS);
      await recalculate(db);
      const moved = toEpochMs(first.tipOff - 2 * HOUR_MS);

      const answers = await db.transaction(async (tx) => {
        const onFirst = { referenceAt: new Date(moved) };
        await tx.update(events).set(onFirst).where(eq(events.id, moving.eventId));
        return recalculatedCasesOf(tx, { playerId: P01, eventIds: [moving.eventId, left.eventId] });
      });

      const joined = measuredOn(first, {
        caseId: stayed.caseId,
        eventIds: [stayed.eventId, moving.eventId],
        referenceInstantAt: toEpochMs(first.tipOff - 3 * HOUR_MS),
      });
      const behind = measuredOn(second, {
        caseId: moving.caseId,
        eventIds: [left.eventId],
        referenceInstantAt: toEpochMs(second.tipOff - 2 * HOUR_MS),
      });
      expect(answers).toStrictEqual(
        answered([
          [moving.eventId, joined],
          [left.eventId, behind],
        ]),
      );
    });

    it.each([
      { leavingOrigin: 'detected', stays: 'historical', becomes: 'tracked' },
      { leavingOrigin: 'historical', stays: 'tracked', becomes: 'historical' },
    ] as const)(
      '[CL-VUE-03] gives a $leavingOrigin event that leaves a $stays case a new case, $becomes as its own origin makes it, and the event that stays the stored case with its origin',
      async ({ leavingOrigin, stays, becomes }) => {
        const { db, first, second, holder, leaving, caseId } = await leavingWorld(leavingOrigin);

        const answers = await read(db, { eventIds: [holder, leaving] });

        const kept = measuredOn(first, {
          caseId,
          eventIds: [holder],
          referenceInstantAt: first.tipOff - 3 * HOUR_MS,
        });
        const created = measuredOn(second, {
          caseId: null,
          eventIds: [leaving],
          referenceInstantAt: second.tipOff - 2 * HOUR_MS,
        });
        expect(answers).toStrictEqual(
          answered([
            [holder, { ...kept, origin: stays }],
            [leaving, { ...created, origin: becomes }],
          ]),
        );
      },
    );

    it('[CL-VUE-03] [CL-DET-15] gives a kept case the origin of its stored case, a historical one that its event was in', async () => {
      const { db, first, leaving, caseId } = await leavingWorld('detected');
      const assumedDismissals = new Map([[leaving, first.tipOff]]);

      const answers = await read(db, { eventIds: [leaving], assumedDismissals });

      const ofHolder = measuredOn(first, {
        caseId,
        eventIds: [leaving],
        referenceInstantAt: first.tipOff - 3 * HOUR_MS,
      });
      const kept = { ...ofHolder, origin: 'historical', counting: 'kept' } as const;
      expect(answers).toStrictEqual(answered([[leaving, kept]]));
    });

    it('[CL-DET-15] [CL-VUE-03] gives two kept cases each its own stored row, and the case counted on a third game its own values, when the three are read together', async () => {
      const db = await database();
      const [first, second] = await twoGames(db);
      const played = await gamesOf(db);
      const third = played[2] ?? second;
      const ofFirst = await routed(db, twoHoursBefore(first));
      const ofSecond = await routed(db, twoHoursBefore(second));
      const ofThird = await routed(db, twoHoursBefore(third));
      await recalculate(db);

      const answers = await read(db, {
        eventIds: [ofFirst.eventId, ofSecond.eventId, ofThird.eventId],
        assumedDismissals: new Map([
          [ofFirst.eventId, toEpochMs(first.tipOff - 1)],
          [ofSecond.eventId, toEpochMs(second.tipOff - 1)],
        ]),
      });

      const own = (game: Game, { eventId, caseId }: typeof ofFirst) =>
        measuredOn(game, { caseId, eventIds: [eventId], referenceInstantAt: twoHoursBefore(game) });
      expect(answers).toStrictEqual(
        answered([
          [ofFirst.eventId, { ...own(first, ofFirst), counting: 'kept' }],
          [ofSecond.eventId, { ...own(second, ofSecond), counting: 'kept' }],
          [ofThird.eventId, own(third, ofThird)],
        ]),
      );
    });

    it('[CL-SEN-12] gives the case that the owner excluded its exclusion, on its established game', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      await recalculate(db);
      const [row] = await db.select().from(cases).where(eq(cases.id, caseId));
      const decision = {
        reason: 'opponent_strength',
        comment: null,
        expectedVersion: row?.rowVersion ?? 0,
      };
      const excluded = await db.transaction(async (tx) => excludeCase(tx, caseId, decision));

      const answers = await read(db, { eventIds: [eventId] });

      const fields = { caseId, eventIds: [eventId], referenceInstantAt: game.tipOff - 2 * HOUR_MS };
      expect(excluded).toStrictEqual(ok(undefined));
      const exclusion = { ...measuredOn(game, fields), status: 'excluded' } as const;
      expect(answers).toStrictEqual(answered([[eventId, exclusion]]));
    });

    it('refuses a source that is not configured and a player who is gone, and gives no case for an event that names none of his', async () => {
      const db = await database();
      const [game] = await twoGames(db);
      const { eventId, caseId } = await routed(db, game.tipOff - 2 * HOUR_MS);
      const other = await insertPlayer(db, { source: 'p02' });
      const ofOther = await detected(db, game.tipOff - 2 * HOUR_MS, { playerId: other.id });
      const gone = await insertPlayer(db, { source: 'p03' });
      await db.delete(followedPlayers).where(eq(followedPlayers.id, gone.id));
      const eventIds = [NO_EVENT, ofOther.id, eventId];
      vi.mocked(statsSource).mockReturnValueOnce({ ok: false, error: { kind: 'not_configured' } });

      const unconfigured = await read(db, { eventIds });
      const goneRead = await read(db, { playerId: gone.id, eventIds });
      const answers = await read(db, { eventIds });

      const fields = { caseId, eventIds: [eventId], referenceInstantAt: game.tipOff - 2 * HOUR_MS };
      expect(unconfigured).toStrictEqual(err({ kind: 'not_configured' }));
      expect(goneRead).toStrictEqual(err({ kind: 'player_not_found' }));
      const measured = measuredOn(game, fields);
      expect(answers).toStrictEqual(
        answered([
          [NO_EVENT, null],
          [ofOther.id, null],
          [eventId, measured],
        ]),
      );
    });

    it('gives an empty answer for no event without a statement, and throws on an assumption about an event that is not one of his detected events', async () => {
      const db = await database();
      const { id: ofHis } = await detected(db, T);
      const { id: imported } = await historical(db, T);
      const statements: string[] = [];

      const empty = await db.transaction(async (tx) => {
        recordStatements(tx, statements);
        return recalculatedCasesOf(tx, { playerId: P01, eventIds: [] });
      });

      expect(empty).toStrictEqual(ok(new Map()));
      expect(statements).toStrictEqual([]);
      for (const assumed of [imported, NO_EVENT]) {
        // Beside an assumption that holds, so that every entry is checked, each against its own event.
        const assumedDismissals = new Map([ofHis, assumed].map((eventId) => [eventId, T] as const));
        await expect(read(db, { eventIds: [ofHis], assumedDismissals })).rejects.toThrow(
          `Event ${String(assumed)} is not one of the player's detected events`,
        );
      }
    });
  },
);
