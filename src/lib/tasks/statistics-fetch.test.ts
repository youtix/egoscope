import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requestDerivation } from '@/lib/calendar-events';
import {
  boxScores,
  cases,
  createTestDatabase,
  fetchQueueItems,
  games,
  incidents,
  journalEntries,
  recalculationJobs,
  serveTestDatabase,
  taskRuns,
} from '@/lib/db';
import { enqueue } from '@/lib/games';
import { err } from '@/lib/result';
import { requestFullRecalculation } from '@/lib/sensitivity';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { fetchQueueHooks } from './fetch-hooks';
import { runRecalculation } from './recalculation';
import { runStatisticsFetch } from './statistics-fetch';

import type { Database } from '@/lib/db';
import type { FetchNeed, FetchQueueContext, FetchQueueHooks, FetchQueueRun } from '@/lib/games';
import type { Result } from '@/lib/result';
import type { TaskContext } from '@/lib/scheduler';
import type { FakeStatsSource, StatsSource, StatsSourceAccess } from '@/lib/stats-source';
import type { EpochMs, FixedClock } from '@/lib/time';

// The source that the handler asks for: the test's own once it sets one, or none configured.
const holder = vi.hoisted(() => ({ access: null as StatsSourceAccess | null }));
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, statsSource: vi.fn(() => holder.access ?? original.statsSource()) };
});

// Each call of the queue, recorded before the real queue runs it.
const queue = vi.hoisted(() => ({
  calls: [] as (readonly [FetchQueueContext, FetchQueueHooks<unknown>])[],
}));
vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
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

/** What `after` takes: a promise, or a callback that Next.js calls once the response is sent. */
type AfterTask = Promise<unknown> | (() => unknown);

const scheduled = vi.hoisted(() => ({ after: vi.fn<(task: AfterTask) => void>() }));
vi.mock(import('next/server'), () => scheduled);

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const PASS = '2f8a4c6e-1d3b-4a57-9e20-7c5b3d1f8a64';
const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
// The final game of the invented league that the source lists without box scores, on
// Thursday 30 October 2025 (US date), at noon UTC.
const GAME_DAY = Date.UTC(2025, 9, 30, 12);
// The default of `games.boxScoreUnavailableAfterDays`: past these counted days, a missing box
// score is unavailable.
const UNAVAILABLE_AFTER_DAYS = 30;
// Saturday 29 November 2025 at noon UTC, in Paris the 30th counted day after that game: from
// the next day on, a missing box score is unavailable unless the outage's days are left out.
const T = toEpochMs(GAME_DAY + UNAVAILABLE_AFTER_DAYS * DAY_MS);
const SEASON = '2025-26';
const WITHOUT_BOX_SCORES = '2025-26:r04:h4';
// The attempts of an outage with the default delays: the first, after 1 hour, then every 4 hours.
// The last falls on 30 November in Paris, the 31st day after the game counted in calendar days.
const ATTEMPTS = [0, 1, 5, 9, 13].map((hours) => toEpochMs(T + hours * HOUR_MS));
const LAST_ATTEMPT = ATTEMPTS.at(-1);
const RECOVERY = toEpochMs(T + 17 * HOUR_MS);
// One failed call per unit and attempt, for the three units of the outage.
const OUTAGE_CALLS = 15;
// The step of the clock that an on-demand pass reads: 240 reads end the pass's budget of 240 s.
const CLOCK_STEP_MS = 1000;
// More reads than any test asks for: a run that reads again and again fails instead of spinning.
const MAX_CALLS = 30;

/** One read that the source answered: its operation and season. */
type Call = Readonly<{ operation: string; season: string }>;

/** `fake` behind the port, every read recorded in `calls`, at most `MAX_CALLS`, and `onRead` run before each. */
function recorded(fake: FakeStatsSource, calls: Call[], onRead?: () => void): StatsSource {
  const note = (operation: string, season: string): void => {
    calls.push({ operation, season });
    if (calls.length > MAX_CALLS) {
      throw new Error(`The run asked the source more than ${String(MAX_CALLS)} times.`);
    }
    onRead?.();
  };
  return {
    ...fake,
    getSeasonGames: async (ctx, request) => {
      note('games', request.season);
      return fake.getSeasonGames(ctx, request);
    },
    getSeasonBoxScores: async (ctx, request) => {
      note('box_scores', request.season);
      return fake.getSeasonBoxScores(ctx, request);
    },
    getSeasonPlayers: async (ctx, request) => {
      note('directory', request.season);
      return fake.getSeasonPlayers(ctx, request);
    },
  };
}

/** Puts `source` behind the port for the test. */
function serve(source: StatsSource): void {
  holder.access = { ok: true, source };
  onTestFinished(() => {
    holder.access = null;
  });
}

/** A database of the test's own, at the clock T, which it gives. */
async function database(): Promise<{ db: Database; clock: FixedClock }> {
  const clock = fixedClock(T);
  onTestFinished(installFakeClock(clock));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  // The backup of an on-demand pass reads it through `getDirectDb()`.
  onTestFinished(serveTestDatabase(created));
  return { db: created.db, clock };
}

/** A finished run of `taskKey` at the clock's instant, whose budget ends at `endsAt`. */
async function contextOf(
  db: Database,
  taskKey: 'statistics-fetch' | 'recalculation',
  endsAt: EpochMs = toEpochMs(now() + DAY_MS),
): Promise<TaskContext> {
  const at = now();
  const [run] = await db
    .insert(taskRuns)
    .values({
      taskKey,
      trigger: 'scheduled',
      dueAt: new Date(at),
      startedAt: new Date(at),
      finishedAt: new Date(at),
      result: 'succeeded',
      passId: PASS,
    })
    .returning({ id: taskRuns.id });
  return {
    db,
    now: at,
    budget: { endsAt },
    passId: PASS,
    cursor: null,
    trigger: 'scheduled',
    runId: run?.id ?? 0,
  };
}

const fetchRun = async (db: Database) =>
  runStatisticsFetch(await contextOf(db, 'statistics-fetch'));

const seasonFile = (
  kind: 'season_games' | 'season_box_scores' | 'season_players',
  season: string,
  priority: FetchNeed['priority'],
): FetchNeed => ({ kind, season, isManualRefetch: false, priority });

const unitsOf = async (db: Database) =>
  db
    .select({
      kind: fetchQueueItems.kind,
      season: fetchQueueItems.season,
      attempts: fetchQueueItems.attempts,
      waitReason: fetchQueueItems.waitReason,
      failingSince: fetchQueueItems.failingSince,
      nextAttemptAt: fetchQueueItems.nextAttemptAt,
      leaseExpiresAt: fetchQueueItems.leaseExpiresAt,
    })
    .from(fetchQueueItems)
    .orderBy(asc(fetchQueueItems.id));

const SUCCEEDED = { kind: 'done', result: 'succeeded' } as const;

describe('the statistics fetch handler', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-30] [STA-40] drains the queue with the run’s database, source, deadline and run, a signal that nothing aborts and the hooks of the fetch queue, then ends as succeeded', async () => {
    const { db } = await database();
    const source = recorded(createFakeStatsSource(), []);
    serve(source);
    const context = await contextOf(db, 'statistics-fetch');
    queue.calls.length = 0;

    await expect(runStatisticsFetch(context)).resolves.toStrictEqual(SUCCEEDED);

    const [call] = queue.calls;
    expect({
      isDb: call?.[0].db === db,
      isSource: call?.[0].source === source,
      deadline: call?.[0].deadline,
      aborted: call?.[0].signal.aborted,
      taskRunId: call?.[0].taskRunId,
      isHooks: call?.[1] === fetchQueueHooks,
    }).toStrictEqual({
      isDb: true,
      isSource: true,
      deadline: context.budget.endsAt,
      aborted: false,
      taskRunId: context.runId,
      isHooks: true,
    });
  });

  it('[TRV-30] ends the run as failed before any unit is leased while the statistics source is not configured', async () => {
    const { db } = await database();
    holder.access = { ok: false, error: { kind: 'not_configured' } };
    onTestFinished(() => {
      holder.access = null;
    });
    await enqueue(db, seasonFile('season_games', SEASON, 3));
    const before = await unitsOf(db);
    queue.calls.length = 0;

    await expect(fetchRun(db)).resolves.toStrictEqual({ kind: 'done', result: 'failed' });

    expect(queue.calls).toHaveLength(0);
    await expect(unitsOf(db)).resolves.toStrictEqual(before);
  });

  it('[TRV-30] [CL-SEN-16] ends the run as failed when a hook refused, which the queue answers', async () => {
    const { db } = await database();
    serve(recorded(createFakeStatsSource(), []));
    // His first lines of the season: his team history and his history stored each ask for a
    // derivation, the box scores read once the schedule is stored.
    await insertPlayer(db, { source: 'p05' });
    await enqueue(db, seasonFile('season_games', SEASON, 3));
    await enqueue(db, seasonFile('season_box_scores', SEASON, 3));
    vi.mocked(requestDerivation).mockClear();
    vi.mocked(requestDerivation).mockResolvedValueOnce(err('not_calendar_derived'));

    await expect(fetchRun(db)).resolves.toStrictEqual({ kind: 'done', result: 'failed' });

    // The box scores rolled back stay queued, and no derivation was asked after the refusal.
    const units = await unitsOf(db);
    expect({
      units: units.map(({ kind, season }) => ({ kind, season })),
      requests: vi.mocked(requestDerivation).mock.calls.length,
    }).toStrictEqual({ units: [{ kind: 'season_box_scores', season: SEASON }], requests: 1 });
  });

  it('[TRV-30] [STA-40] answers more when the deadline cuts the run, the unit left due for the next chunk, which drains it', async () => {
    const { db, clock } = await database();
    const calls: Call[] = [];
    // Each read takes a minute, past a deadline 30 seconds away.
    serve(recorded(createFakeStatsSource(), calls, () => clock.advance(MINUTE_MS)));
    await enqueue(db, seasonFile('season_games', '2024-25', 3));
    await enqueue(db, seasonFile('season_games', SEASON, 3));
    const cut = await contextOf(db, 'statistics-fetch', toEpochMs(T + MINUTE_MS / 2));

    await expect(runStatisticsFetch(cut)).resolves.toStrictEqual({ kind: 'more', cursor: 'queue' });
    expect(calls).toStrictEqual([{ operation: 'games', season: SEASON }]);
    await expect(unitsOf(db)).resolves.toMatchObject([{ kind: 'season_games', season: '2024-25' }]);

    await expect(fetchRun(db)).resolves.toStrictEqual(SUCCEEDED);
    await expect(unitsOf(db)).resolves.toStrictEqual([]);
  });

  it('[TRV-33] drains a due unit in the pass that an on-demand run starts after the response, and refuses the run while the task is only a placeholder', async () => {
    const { db } = await database();
    serve(recorded(createFakeStatsSource(), []));
    // A season before the source's first one, which the queue drops without calling the source.
    await enqueue(db, seasonFile('season_games', '2023-24', 3));
    const before = await unitsOf(db);
    // A clock that moves on at each read, so that a pass that never ends runs out of its
    // budget and the test fails instead of hanging.
    let reading: number = T;
    onTestFinished(
      installFakeClock({
        now: () => {
          reading += CLOCK_STEP_MS;
          return toEpochMs(reading);
        },
      }),
    );
    scheduled.after.mockClear();
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    const { requestRun } = await import('@/lib/scheduler');
    const { PRODUCTION_HANDLERS, registry } = await import('./registry');
    const { notYetImplemented } = await import('./not-yet-implemented');
    const placeholder = registry(1, {
      ...PRODUCTION_HANDLERS,
      'statistics-fetch': { run: notYetImplemented },
    });

    await expect(requestRun(db, placeholder, 'statistics-fetch')).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'inactive_task' },
    });
    expect({ after: scheduled.after.mock.calls.length, units: await unitsOf(db) }).toStrictEqual({
      after: 0,
      units: before,
    });

    await expect(requestRun(db, registry(1), 'statistics-fetch')).resolves.toStrictEqual({
      ok: true,
      deferred: false,
    });
    const task = scheduled.after.mock.calls[0]?.[0];
    await (typeof task === 'function' ? task() : task);

    await expect(unitsOf(db)).resolves.toStrictEqual([]);
    const runs = await db
      .select({ trigger: taskRuns.trigger, result: taskRuns.result })
      .from(taskRuns)
      .where(eq(taskRuns.taskKey, 'statistics-fetch'));
    expect(runs).toStrictEqual([{ trigger: 'on_demand', result: 'succeeded' }]);
  });

  it('[CA-STA-12] [STA-36] [STA-37] [STA-40] [CL-STA-11] keeps pending through 12 hours of outage the case whose box score the failed reads ask for, the outage’s days left out of its delay, then resumes the queue in STA-40 order and closes the incident', async () => {
    const { db, clock } = await database();
    const fake = createFakeStatsSource();
    const calls: Call[] = [];
    serve(recorded(fake, calls));
    await insertEventType(db);
    await insertLeagueSeason(db, SEASON);
    const { id: playerId } = await insertPlayer(db, { source: 'p03' });
    await insertBoxScores(db, { playerId, source: 'p03', season: SEASON });
    const period = [{ eventTypeId: MEDIA_STORM, startOn: '2025-10-21', endOn: '2026-06-30' }];
    const request = await insertRequest(db, { playerId, types: period });
    const imported = await insertImport(db, { request, covered: period });
    const event = await insertHistoricalEvent(db, {
      playerId,
      originImportId: imported.id,
      overrides: { referenceDateOn: '2025-10-29', createdAt: new Date(T) },
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: { publicationDateOn: '2025-10-29' },
    });
    await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
    // The season's schedule, read before the outage: its box scores can then be asked for.
    await enqueue(db, seasonFile('season_games', SEASON, 3));
    await expect(fetchRun(db)).resolves.toStrictEqual(SUCCEEDED);
    const recalculate = async () => runRecalculation(await contextOf(db, 'recalculation'));
    await recalculate();
    const caseRows = async () =>
      db
        .select({ status: cases.status, reason: cases.statusReason, game: cases.measuredGameId })
        .from(cases);
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.sourceGameRef, WITHOUT_BOX_SCORES));
    const pending = [{ status: 'awaiting_game', reason: 'statistics_pending', game: game?.id }];
    // His line in that game, which no row holds while it is awaited.
    const lineRows = async () =>
      db
        .select({ status: boxScores.status })
        .from(boxScores)
        .where(and(eq(boxScores.playerId, playerId), eq(boxScores.gameId, game?.id ?? 0)));
    await expect(caseRows()).resolves.toStrictEqual(pending);
    const incidentRows = async () =>
      db
        .select({
          kind: incidents.kind,
          cause: incidents.causeKey,
          status: incidents.status,
          openedAt: incidents.openedAt,
          closedAt: incidents.closedAt,
        })
        .from(incidents);
    // Enqueued in the reverse of the order of STA-40, the box scores of the case's season among them.
    await enqueue(db, seasonFile('season_games', '2024-25', 4));
    await enqueue(db, seasonFile('season_box_scores', SEASON, 4));
    await enqueue(db, seasonFile('season_players', SEASON, 3));
    fake.inject({ kind: 'outage', times: OUTAGE_CALLS });

    const observed: unknown[] = [];
    for (const at of ATTEMPTS) {
      clock.advance(at - now());
      observed.push({ outcome: await fetchRun(db), incidents: await incidentRows() });
    }
    const opened = {
      kind: 'stats_source_unavailable',
      cause: 'not_answering',
      status: 'open',
      openedAt: new Date(T),
      closedAt: null,
    };
    expect(observed).toStrictEqual(
      ATTEMPTS.map((at) => ({
        outcome: SUCCEEDED,
        incidents: at === LAST_ATTEMPT ? [opened] : [],
      })),
    );
    const failures = await db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'service_call_failed'));
    const afterOutage = {
      units: await unitsOf(db),
      failures: failures.length,
      jobs: await db.select().from(recalculationJobs),
      line: await lineRows(),
    };
    await recalculate();
    const waiting = {
      attempts: ATTEMPTS.length,
      waitReason: 'outage',
      failingSince: new Date(T),
      nextAttemptAt: new Date(RECOVERY),
      leaseExpiresAt: null,
    };
    expect({ ...afterOutage, cases: await caseRows() }).toStrictEqual({
      units: [
        { kind: 'season_games', season: '2024-25', ...waiting },
        { kind: 'season_box_scores', season: SEASON, ...waiting },
        { kind: 'season_players', season: SEASON, ...waiting },
      ],
      failures: OUTAGE_CALLS,
      jobs: [],
      line: [],
      cases: pending,
    });

    fake.clearFaults();
    calls.length = 0;
    clock.advance(RECOVERY - now());
    const recovered = {
      outcome: await fetchRun(db),
      calls: [...calls],
      incidents: await incidentRows(),
      line: await lineRows(),
    };
    await recalculate();
    expect({ ...recovered, cases: await caseRows() }).toStrictEqual({
      outcome: SUCCEEDED,
      calls: [
        { operation: 'directory', season: SEASON },
        // The lines, then the directory of the same download (STA-42).
        { operation: 'box_scores', season: SEASON },
        { operation: 'directory', season: SEASON },
        { operation: 'games', season: '2024-25' },
      ],
      incidents: [{ ...opened, status: 'closed', closedAt: new Date(RECOVERY) }],
      // Read on the 31st calendar day after the game, its box score is still awaited: the two
      // days of the incident do not count (CL-STA-11).
      line: [],
      cases: pending,
    });
  });
});
