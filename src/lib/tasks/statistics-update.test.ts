import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requestDerivation } from '@/lib/calendar-events';
import {
  boxScores,
  calendarDerivationRequests,
  createTestDatabase,
  fetchQueueItems,
  games,
  incidents,
  outboxFacts,
  taskRuns,
} from '@/lib/db';
import { planDailyUpdate } from '@/lib/games';
import { err, ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { fetchQueueHooks } from './fetch-hooks';
import { runStatisticsUpdate } from './statistics-update';

import type { Database } from '@/lib/db';
import type { FetchQueueContext, FetchQueueHooks, FetchQueueRun } from '@/lib/games';
import type { Result } from '@/lib/result';
import type { TaskContext } from '@/lib/scheduler';
import type { StatsSource, StatsSourceAccess } from '@/lib/stats-source';

// The source that the handler asks for: the test's own once it sets one, none configured before.
const holder = vi.hoisted(() => ({ access: null as StatsSourceAccess | null }));
vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: vi.fn(
    (): StatsSourceAccess => holder.access ?? { ok: false, error: { kind: 'not_configured' } },
  ),
}));

// The plan, whose calls a test reads and whose answer it may replace once, and each call of the
// queue, recorded before the real queue runs it.
const queue = vi.hoisted(() => ({
  calls: [] as (readonly [FetchQueueContext, FetchQueueHooks<unknown>])[],
}));
vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    planDailyUpdate: vi.fn(original.planDailyUpdate),
    processFetchQueue: async <E>(
      ctx: FetchQueueContext,
      hooks: FetchQueueHooks<E>,
    ): Promise<Result<FetchQueueRun, E>> => {
      queue.calls.push([ctx, hooks]);
      return original.processFetchQueue(ctx, hooks);
    },
  };
});

// The derivation request, which a test may make refuse once, as a hook then answers.
vi.mock(import('@/lib/calendar-events'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, requestDerivation: vi.fn(original.requestDerivation) };
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY_MS = 24 * HOUR;
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// The update due on 8 November 2026 at 15:00 in Paris, for the games of the 7th, whose
// threshold is 03:30 UTC on the 8th; the fake refreshed at 12:30 UTC.
const DUE = nov(8, 14);
const REFRESHED_AT = nov(8, 12, 30);
const SEASON = '2026-27';
const PASS = '7a2e9c4d-5b18-4f63-a0d7-1c8e6b3f5a29';
const CURSOR = JSON.stringify({ found: 'refresh', lastRefreshAt: REFRESHED_AT });
const SUCCEEDED = { kind: 'done', result: 'succeeded' } as const;
const SOURCE_LATE = { kind: 'done', result: 'source_late' } as const;
const FAILED = { kind: 'done', result: 'failed' } as const;
// More reads than any test asks for: a run without end fails instead of spinning.
const MAX_CALLS = 60;

/** `source` behind the port for the test, each read noted by its name, at most `MAX_CALLS`. */
function serve(source: StatsSource, onRead?: () => void): string[] {
  const reads: string[] = [];
  const note = (name: string): void => {
    reads.push(name);
    if (reads.length > MAX_CALLS) {
      throw new Error(`The run asked the source more than ${String(MAX_CALLS)} times.`);
    }
    onRead?.();
  };
  const noted: StatsSource = {
    ...source,
    getPublication: async (ctx, request) => {
      note('publication');
      return source.getPublication(ctx, request);
    },
    getSeasonGames: async (ctx, request) => {
      note(`games ${request.season}`);
      return source.getSeasonGames(ctx, request);
    },
    getSeasonBoxScores: async (ctx, request) => {
      note(`box scores ${request.season}`);
      return source.getSeasonBoxScores(ctx, request);
    },
  };
  holder.access = { ok: true, source: noted };
  onTestFinished(() => {
    holder.access = null;
  });
  return reads;
}

/** A database of the test's own, the season stored, at a clock that stands at `DUE`. */
async function world() {
  const clock = fixedClock(DUE);
  onTestFinished(installFakeClock(clock));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  await insertLeagueSeason(created.db, SEASON);
  return { db: created.db, clock };
}

/** The context of a running run of the update, due now, before its first chunk. */
async function contextOf(
  db: Database,
  trigger: TaskContext['trigger'] = 'scheduled',
): Promise<TaskContext> {
  const at = now();
  const [run] = await db
    .insert(taskRuns)
    .values({
      taskKey: 'statistics-update',
      trigger,
      dueAt: new Date(at),
      startedAt: new Date(at),
      passId: PASS,
    })
    .returning({ id: taskRuns.id });
  return {
    db,
    now: at,
    budget: { endsAt: toEpochMs(at + DAY_MS) },
    passId: PASS,
    cursor: null,
    trigger,
    runId: run?.id ?? 0,
  };
}

/** A run of the update from its plan to its end, which its row then holds, as the scheduler ends it. */
async function runToEnd(db: Database, trigger: TaskContext['trigger']): Promise<void> {
  const context = await contextOf(db, trigger);
  const planned = await runStatisticsUpdate(context);
  const cursor = planned.kind === 'more' ? planned.cursor : null;
  const ended = await runStatisticsUpdate({ ...context, cursor });
  await db
    .update(taskRuns)
    .set({ finishedAt: new Date(now()), result: ended.kind === 'done' ? ended.result : null })
    .where(eq(taskRuns.id, context.runId));
}

const runsOf = async (db: Database) =>
  db
    .select({
      trigger: taskRuns.trigger,
      result: taskRuns.result,
      day: taskRuns.competitionDayOn,
      refresh: taskRuns.lastRefreshSeenAt,
    })
    .from(taskRuns)
    .where(eq(taskRuns.taskKey, 'statistics-update'))
    .orderBy(asc(taskRuns.id));

const unitsOf = async (db: Database) =>
  db
    .select({ kind: fetchQueueItems.kind, season: fetchQueueItems.season })
    .from(fetchQueueItems)
    .orderBy(asc(fetchQueueItems.priority), asc(fetchQueueItems.id));

const regularRequests = async (db: Database) =>
  db.$count(calendarDerivationRequests, eq(calendarDerivationRequests.kind, 'regular'));

/** Records every statement sent through `db`. */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

describe('the chunks of the statistics update', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-30] [STA-32] [CL-TRV-23] plans in its first chunk alone, which records the day and the refresh, reads no season file and gives its finding as the cursor', async () => {
    const { db } = await world();
    const reads = serve(createFakeStatsSource());
    const units: unknown = expect.arrayContaining([
      { kind: 'season_games', season: SEASON },
      { kind: 'season_box_scores', season: SEASON },
    ]);

    await expect(runStatisticsUpdate(await contextOf(db))).resolves.toStrictEqual({
      kind: 'more',
      cursor: CURSOR,
    });

    expect({ reads, runs: await runsOf(db), units: await unitsOf(db) }).toMatchObject({
      reads: ['publication'],
      runs: [
        { trigger: 'scheduled', result: null, day: '2026-11-07', refresh: new Date(REFRESHED_AT) },
      ],
      units,
    });
  });

  it("[TRV-30] [STA-40] drains the queue from its cursor with the run's database, source, deadline and run, a signal that nothing aborts and the hooks of the fetch queue, then ends without a second plan", async () => {
    const { db } = await world();
    vi.mocked(planDailyUpdate).mockClear();
    const reads = serve(createFakeStatsSource());
    const context = await contextOf(db);
    await runStatisticsUpdate(context);
    queue.calls.length = 0;

    await expect(runStatisticsUpdate({ ...context, cursor: CURSOR })).resolves.toStrictEqual(
      SUCCEEDED,
    );

    const [call] = queue.calls;
    expect({
      isDb: call?.[0].db === db,
      isSource: holder.access?.ok === true && call?.[0].source === holder.access.source,
      deadline: call?.[0].deadline,
      aborted: call?.[0].signal.aborted,
      taskRunId: call?.[0].taskRunId,
      isHooks: call?.[1] === fetchQueueHooks,
      units: await unitsOf(db),
      plans: vi.mocked(planDailyUpdate).mock.calls.length,
      publications: reads.filter((read) => read === 'publication').length,
      requests: await regularRequests(db),
    }).toStrictEqual({
      isDb: true,
      isSource: true,
      deadline: context.budget.endsAt,
      aborted: false,
      taskRunId: context.runId,
      isHooks: true,
      units: [],
      plans: 1,
      publications: 1,
      requests: 1,
    });
  });

  it('[STA-32] [CL-TRV-23] judges the day of its due instant when it runs the day after, and its row keeps that day after its first chunk and after its last', async () => {
    const { db, clock } = await world();
    serve(createFakeStatsSource());
    const due = await contextOf(db);
    // 08:00 in Paris on the 9th, whose own competition day would be the 8th.
    clock.advance(17 * HOUR);
    const context = { ...due, now: now(), budget: { endsAt: toEpochMs(now() + DAY_MS) } };
    vi.mocked(planDailyUpdate).mockClear();

    const first = await runStatisticsUpdate(context);
    const [planned] = await runsOf(db);
    const last = await runStatisticsUpdate({ ...context, cursor: CURSOR });
    const [ended] = await runsOf(db);

    const [call] = vi.mocked(planDailyUpdate).mock.calls;
    expect({
      at: call?.[2].at,
      judged: call?.[2].competitionDay,
      outcomes: [first, last],
      days: [planned?.day, ended?.day],
    }).toStrictEqual({
      at: nov(9, 7),
      judged: '2026-11-07',
      outcomes: [{ kind: 'more', cursor: CURSOR }, SUCCEEDED],
      days: ['2026-11-07', '2026-11-07'],
    });
  });

  it('[STA-32] [IMP-34] [CL-TRV-23] plans with its instant, trigger, day, recent runs and pass, and the distinct days of every historical event of each followed player, in one read of events per player', async () => {
    const { db } = await world();
    serve(createFakeStatsSource());
    const context = { ...(await contextOf(db)), trigger: 'on_demand' } as const;
    const planned = ok({ found: 'refresh', lastRefreshAt: REFRESHED_AT } as const);
    const statementsOf = async () => {
      const statements: string[] = [];
      vi.mocked(planDailyUpdate).mockResolvedValueOnce(planned);
      recordStatements(db, statements);
      await runStatisticsUpdate(context);
      recordStatements(db, []);
      return {
        all: statements.length,
        events: statements.filter((sql) => sql.includes('from "events"')).length,
      };
    };
    await db.insert(taskRuns).values({
      taskKey: 'statistics-update',
      trigger: 'on_demand',
      dueAt: new Date(nov(6, 14)),
      startedAt: new Date(nov(6, 14)),
      finishedAt: new Date(nov(6, 15)),
      result: 'source_late',
      passId: PASS,
      competitionDayOn: '2026-11-05',
    });
    const none = await statementsOf();

    await insertEventType(db);
    const varga = await insertPlayer(db, { source: 'p01' });
    const one = await statementsOf();
    await insertPlayer(db, { source: 'p03' });
    await insertPlayer(db, { source: 'p09' });
    const three = await statementsOf();
    expect([one, three]).toStrictEqual([
      { all: none.all + 1, events: 1 },
      { all: none.all + 3, events: 3 },
    ]);

    const request = await insertRequest(db, { playerId: varga.id });
    const imported = await insertImport(db, { request });
    for (const referenceDateOn of ['2026-10-28', '2026-10-28', '2024-11-20']) {
      await insertHistoricalEvent(db, {
        playerId: varga.id,
        originImportId: imported.id,
        overrides: { referenceDateOn },
      });
    }
    await insertDetectedEvent(db, { playerId: varga.id });
    vi.mocked(planDailyUpdate).mockClear();
    vi.mocked(planDailyUpdate).mockResolvedValueOnce(planned);
    await runStatisticsUpdate(context);

    const [call] = vi.mocked(planDailyUpdate).mock.calls;
    expect({
      isDb: call?.[0] === db,
      isSource: holder.access?.ok === true && call?.[1] === holder.access.source,
      run: call?.[2],
    }).toStrictEqual({
      isDb: true,
      isSource: true,
      run: {
        at: DUE,
        trigger: 'on_demand',
        competitionDay: '2026-11-07',
        recentRuns: [
          { competitionDayOn: '2026-11-05', trigger: 'on_demand', result: 'source_late' },
        ],
        pendingCaseDays: new Map([
          [varga.id, ['2026-10-28', '2024-11-20']],
          [leaguePlayerId('p03'), []],
          [leaguePlayerId('p09'), []],
        ]),
        passId: PASS,
      },
    });
  });

  it('[TRV-30] ends as failed while the statistics source is not configured, before the plan, as its answer or before a unit is read, and records nothing', async () => {
    const { db } = await world();
    const context = await contextOf(db);
    queue.calls.length = 0;
    vi.mocked(planDailyUpdate).mockClear();
    const outcomes = [
      await runStatisticsUpdate(context),
      await runStatisticsUpdate({ ...context, cursor: CURSOR }),
    ];
    expect(vi.mocked(planDailyUpdate)).not.toHaveBeenCalled();
    serve(createFakeStatsSource());
    vi.mocked(planDailyUpdate).mockResolvedValueOnce(err({ kind: 'not_configured' }));
    outcomes.push(await runStatisticsUpdate(context));

    expect({ outcomes, queue: queue.calls.length, runs: await runsOf(db) }).toStrictEqual({
      outcomes: [FAILED, FAILED, FAILED],
      queue: 0,
      runs: [{ trigger: 'scheduled', result: null, day: null, refresh: null }],
    });
    await expect(regularRequests(db)).resolves.toBe(0);
  });

  it('[TRV-30] [CL-SEN-16] ends as failed when a hook refuses, its unit put back and no regular derivation requested', async () => {
    const { db } = await world();
    serve(createFakeStatsSource());
    // His first lines of the season: his history stored asks for a derivation.
    await insertPlayer(db, { source: 'p05' });
    const context = await contextOf(db);
    await runStatisticsUpdate(context);
    vi.mocked(requestDerivation).mockResolvedValueOnce(err('not_calendar_derived'));

    await expect(runStatisticsUpdate({ ...context, cursor: CURSOR })).resolves.toStrictEqual(
      FAILED,
    );

    await expect(unitsOf(db)).resolves.toContainEqual({
      kind: 'season_box_scores',
      season: SEASON,
    });
    await expect(regularRequests(db)).resolves.toBe(0);
  });

  it('[TRV-30] answers more with the same cursor when the deadline cuts the queue, the units left due, and ends at the chunk that drains them', async () => {
    const { db, clock } = await world();
    // Each read takes a minute, past a deadline 30 seconds away.
    const reads = serve(createFakeStatsSource(), () => {
      clock.advance(MINUTE);
    });
    const context = await contextOf(db);
    await runStatisticsUpdate(context);
    reads.length = 0;
    const before = await unitsOf(db);
    const cut = { ...context, cursor: CURSOR, budget: { endsAt: toEpochMs(now() + MINUTE / 2) } };

    await expect(runStatisticsUpdate(cut)).resolves.toStrictEqual({ kind: 'more', cursor: CURSOR });
    expect({ reads: [...reads], units: await unitsOf(db) }).toStrictEqual({
      reads: [`games ${SEASON}`],
      units: before.slice(1),
    });
    await expect(regularRequests(db)).resolves.toBe(0);

    await expect(runStatisticsUpdate({ ...context, cursor: CURSOR })).resolves.toStrictEqual(
      SUCCEEDED,
    );
    await expect(unitsOf(db)).resolves.toStrictEqual([]);
  });

  it('[TRV-30] resumes from each finding that a plan gives, and throws on a cursor that no plan wrote', async () => {
    const { db } = await world();
    serve(createFakeStatsSource());
    const context = await contextOf(db);
    const resume = async (cursor: unknown) =>
      runStatisticsUpdate({ ...context, cursor: JSON.stringify(cursor) });
    const outcomes = [
      await resume({ found: 'refresh', lastRefreshAt: REFRESHED_AT }),
      await resume({ found: 'no_competition_day', lastRefreshAt: REFRESHED_AT }),
      await resume({ found: 'no_refresh', lastRefreshAt: null }),
    ];
    expect(outcomes).toStrictEqual([SUCCEEDED, SUCCEEDED, SOURCE_LATE]);

    await expect(resume({ found: 'late', lastRefreshAt: null })).rejects.toThrow('found');
    await expect(resume({ found: 'refresh' })).rejects.toThrow('lastRefreshAt');
    await expect(
      resume({ found: 'refresh', lastRefreshAt: null, day: '2026-11-07' }),
    ).rejects.toThrow('day');
  });

  it('[TRV-29] [CA-TRV-08] stores each game and each box score once when it runs by hand after its scheduled run, every file read whole again: the same rows, one regular request and no fact', async () => {
    const { db } = await world();
    const fake = createFakeStatsSource();
    // It answers each file whole, even one that the app holds, so that the second run stores it again.
    const reads = serve({
      ...fake,
      getSeasonGames: async (ctx, request) =>
        fake.getSeasonGames(ctx, { ...request, knownVersion: null }),
      getSeasonBoxScores: async (ctx, request) =>
        fake.getSeasonBoxScores(ctx, { ...request, knownVersion: null }),
    });
    // Their career starts this season, so that no run after the first has a past season to read.
    await insertPlayer(db, { source: 'p07' });
    const state = async () => ({
      games: await db.select().from(games).orderBy(asc(games.id)),
      boxScores: await db.select().from(boxScores).orderBy(asc(boxScores.id)),
      facts: await db.select().from(outboxFacts),
      requests: await regularRequests(db),
    });
    await runToEnd(db, 'scheduled');
    const afterScheduled = await state();
    reads.length = 0;

    await runToEnd(db, 'on_demand');

    expect(await state()).toStrictEqual(afterScheduled);
    expect(afterScheduled).toMatchObject({ facts: [], requests: 1 });
    expect(afterScheduled.boxScores.length).toBeGreaterThan(0);
    expect(reads).toStrictEqual(
      expect.arrayContaining([`games ${SEASON}`, `box scores ${SEASON}`]),
    );
    const runs = await runsOf(db);
    const results = runs.map(({ trigger, result }) => `${trigger} ${String(result)}`);
    expect(results).toStrictEqual(['scheduled succeeded', 'on_demand succeeded']);
  });

  it("[STA-35] counts the days after which box scores missing are unavailable in the owner's zone", async () => {
    const { db, clock } = await world();
    serve(createFakeStatsSource());
    const varga = await insertPlayer(db, { source: 'p01' });
    await insertBoxScores(db, { playerId: varga.id, source: 'p01', season: SEASON });
    // Neither team of the game of 23 October has lines, and he has none.
    const [game] = await db
      .update(games)
      .set({ homeLinesPublished: false, awayLinesPublished: false })
      .where(eq(games.sourceGameRef, '2026-27:r02:h2'))
      .returning({ id: games.id });
    const hisLine = eq(boxScores.gameId, game?.id ?? 0);
    await db.delete(boxScores).where(hisLine);
    // 14:00 UTC on 22 November, thirty days later: the 23rd already for the owner.
    clock.advance(14 * DAY_MS);
    await setOwnerParam(db, 'display.timeZone', 'Pacific/Kiritimati');

    await runStatisticsUpdate({ ...(await contextOf(db)), cursor: CURSOR });

    await expect(
      db.select({ status: boxScores.status }).from(boxScores).where(hisLine),
    ).resolves.toStrictEqual([{ status: 'unavailable' }]);
  });

  it('[CL-TRV-23] [STA-37] opens "Stats source unavailable" on the second late day although eight days without games, each with its run, come between', async () => {
    const { db } = await world();
    // Late on 29 October, no game until 7 November, late again.
    for (const day of ['2026-11-01', '2026-11-04', '2026-11-05']) {
      await db
        .update(games)
        .set({
          status: 'postponed',
          homeScore: null,
          awayScore: null,
          overtimeCount: null,
          consolidatedAt: null,
        })
        .where(eq(games.gameDayOn, day));
    }
    const lateOn = nov(8, 14) - 9 * DAY_MS;
    for (let day = 0; day < 9; day += 1) {
      const startedAt = new Date(lateOn + day * DAY_MS);
      await db.insert(taskRuns).values({
        taskKey: 'statistics-update',
        trigger: 'scheduled',
        dueAt: startedAt,
        startedAt,
        finishedAt: startedAt,
        result: day === 0 ? 'source_late' : 'succeeded',
        passId: PASS,
        competitionDayOn: new Date(startedAt.getTime() - DAY_MS).toISOString().slice(0, 10),
      });
    }
    const lastRefresh = nov(6, 12);
    const source = createFakeStatsSource();
    source.refresh(lastRefresh);
    serve(source);

    await runStatisticsUpdate(await contextOf(db));

    await expect(
      db
        .select({ kind: incidents.kind, cause: incidents.causeKey, openedAt: incidents.openedAt })
        .from(incidents),
    ).resolves.toStrictEqual([
      { kind: 'stats_source_unavailable', cause: 'source_late', openedAt: new Date(lastRefresh) },
    ]);
  });
});
