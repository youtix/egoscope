import { and, asc, eq, or, TransactionRollbackError } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  cases,
  createTestDatabase,
  events,
  forecastVersions,
  games,
  profileValueVersions,
  taskRuns,
  teamSourceRefs,
  trackedCases,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import { recordingTiming } from '@/lib/stats-engine';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCaseWithEvent,
  insertBoxScores,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertTrend,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { EpochMs, FixedClock } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const P01 = leaguePlayerId('p01');
// 10 November 2026 in New York (EST, UTC-5): an article published at 11:00 and detected at
// 17:00, before his game of that day at 19:30 (CA-SUI-01).
const PUBLISHED_AT = toEpochMs(Date.UTC(2026, 10, 10, 16, 0));
const DETECTED_AT = toEpochMs(Date.UTC(2026, 10, 10, 22, 0));
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const GAME_DAY = '2026-11-10';
// His game of 13 November, which his birthday derives.
const BIRTHDAY_GAME_DAY = '2026-11-13';
// An instant after the stored season: no game of his team follows it.
const AFTER_THE_SEASON = toEpochMs(Date.UTC(2027, 11, 1, 12, 0));
// The default delay of the daily statistics update after the last tip-off (STA-32).
const DEFAULT_DELAY_HOURS = 3;
const STATISTICS_DUE_AT = toEpochMs(TIP_OFF + DEFAULT_DELAY_HOURS * HOUR_MS);
// The database pass that ran game-tracking.
const RUN_PASS_ID = '00000000-0000-4000-8000-0000000000a1';
// The wake plan a pass left: only the purge is due, a month later.
const PLAN = {
  computedAt: DETECTED_AT,
  entries: [{ task: 'purge', dueAt: toEpochMs(DETECTED_AT + 30 * DAY_MS) }],
  probes: [],
} as const;
// Versions of the historical-only values of a profile or a trend, as a recalculation writes them.
const INCONCLUSIVE = {
  validCount: 4,
  meanGap: 0.1,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'low',
} as const;
const POSSIBLE_INCREASE = {
  validCount: 25,
  meanGap: 0.3,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'medium',
} as const;
const PROBABLE_DECREASE = {
  validCount: 12,
  meanGap: -0.4,
  verdictLevel: 'probable',
  verdictDirection: 'decrease',
  profileConfidence: 'high',
} as const;
// The case threshold of the pair's calculations (SEN-31).
const CASE_THRESHOLD = 10;
// The forecast of the trend's possible increase, and the absence of a forecast.
const TREND_FORECAST = {
  source: 'general_trend',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: 0.3,
  caseCount: 25,
  profileConfidence: 'medium',
} as const;
const NO_FORECAST = {
  source: 'none',
  level: null,
  direction: null,
  announcedMeanGap: null,
  caseCount: null,
  profileConfidence: null,
} as const;

/** The tracking module and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_tracking_create');
  return { tracking: await import('./create'), wakePlan: await import('@/lib/wake-plan') };
}

function only<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined || rows.length > 1) {
    throw new Error(`expected one row, found ${String(rows.length)}`);
  }
  return row;
}

/** The game that team `teamId` plays on the US date `day`. */
async function teamGame(db: Database, teamId: number, day: string): Promise<number> {
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const rows = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.gameDayOn, day), ofTeam));
  return only(rows).id;
}

/**
 * The league's 2026-27 season, the media storm, and the league's first player with his lines,
 * in team 1, whose game of 10 November starts at 19:30 in New York; gives that game and his
 * game of 13 November.
 */
async function league(db: Database) {
  await insertLeagueSeason(db, '2026-27');
  const team = only(
    await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1')),
  );
  await insertPlayer(db, { overrides: { currentTeamId: team.id } });
  await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
  await insertEventType(db, { id: MEDIA_STORM });
  const gameId = await teamGame(db, team.id, GAME_DAY);
  await db
    .update(games)
    .set({ scheduledStartAt: new Date(TIP_OFF) })
    .where(eq(games.id, gameId));
  return { gameId, birthdayGameId: await teamGame(db, team.id, BIRTHDAY_GAME_DAY) };
}

/** What `detectedCase` takes: the case's creation instant, 17:00 by default, and its columns otherwise. */
type DetectedCaseOptions = Readonly<{
  createdAt?: EpochMs;
  overrides?: Partial<typeof cases.$inferInsert>;
}>;

/** Writes his media-storm case of origin tracked, from an article of 11:00, and gives its identifier. */
async function detectedCase(db: Database, options: DetectedCaseOptions = {}): Promise<number> {
  const { createdAt = DETECTED_AT, overrides = {} } = options;
  const written = await insertAwaitingCaseWithEvent(db, {
    playerId: P01,
    createdAt,
    publishedAt: PUBLISHED_AT,
    overrides,
  });
  return written.case.id;
}

/** The extensions of case `caseId`. */
async function extensionsOf(db: Database, caseId: number) {
  return db.select().from(trackedCases).where(eq(trackedCases.caseId, caseId));
}

/** The forecast versions of the extension of case `caseId`, oldest first, without their identifiers. */
async function versionsOf(db: Database, caseId: number) {
  const rows = await db
    .select({ version: forecastVersions })
    .from(forecastVersions)
    .innerJoin(trackedCases, eq(trackedCases.id, forecastVersions.trackedCaseId))
    .where(eq(trackedCases.caseId, caseId))
    .orderBy(asc(forecastVersions.id));
  return rows.map(({ version }) => ({
    effectiveAt: version.effectiveAt.getTime(),
    source: version.source,
    level: version.level,
    direction: version.direction,
    announcedMeanGap: version.announcedMeanGap,
    caseCount: version.caseCount,
    profileConfidence: version.profileConfidence,
  }));
}

/** A version of a historical-only trend's values, or of a profile's with the case threshold. */
type ValueVersion = Readonly<{
  subject: Readonly<{ generalTrendId: number } | { sensitivityProfileId: number }>;
  values: typeof INCONCLUSIVE | typeof POSSIBLE_INCREASE | typeof PROBABLE_DECREASE;
  effectiveAt: EpochMs;
  validCount?: number;
}>;

/** Writes the value version `version`, as a recalculation writes it. */
async function insertVersion(db: Database, version: ValueVersion): Promise<void> {
  const { subject, values, effectiveAt, validCount = values.validCount } = version;
  const validCaseThreshold = 'sensitivityProfileId' in subject ? CASE_THRESHOLD : null;
  await db.insert(profileValueVersions).values({
    ...subject,
    ...values,
    validCount,
    validCaseThreshold,
    effectiveAt: new Date(effectiveAt),
  });
}

describe('the creation of tracked cases', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Loaded = Awaited<ReturnType<typeof load>>;
  let db: Database;
  let tracking: Loaded['tracking'];
  let wakePlan: Loaded['wakePlan'];
  let gameId: number;
  let birthdayGameId: number;
  // The clock, at 17:00 on 10 November when each test starts.
  let clock: FixedClock;

  /** `createTrackedCase` in a transaction of its own. */
  const track = async (caseId: number) =>
    db.transaction(async (tx) => tracking.createTrackedCase(tx, caseId));
  /** `ensureTrackedCases` in a transaction of its own. */
  const ensure = async () => db.transaction(async (tx) => tracking.ensureTrackedCases(tx));
  /** The entries of the wake plan. */
  const planEntries = async () => {
    const reading = await wakePlan.readPlan(DETECTED_AT);
    return reading.ok ? reading.plan.entries : reading.error;
  };
  /** His birthday case at his game of 13 November, created at 17:00. */
  const birthdayCase = async () =>
    insertCalendarCase(db, {
      playerId: P01,
      derivedGameId: birthdayGameId,
      createdAt: DETECTED_AT,
    });
  /** The historical-only trend of the media storm, a possible increase since the article. */
  const possibleTrend = async () => {
    const trend = await insertTrend(db, { view: 'historical_only' });
    const subject = { generalTrendId: trend.id };
    await insertVersion(db, { subject, values: POSSIBLE_INCREASE, effectiveAt: PUBLISHED_AT });
    return subject;
  };

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(DETECTED_AT);
    onTestFinished(installFakeClock(clock));
    ({ tracking, wakePlan } = await load());
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    ({ gameId, birthdayGameId } = await league(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('createTrackedCase', () => {
    it('[SUI-01] [CA-SUI-01] adds the extension of a detected case, awaiting its game, created when detected, recorded in time', async () => {
      const caseId = await detectedCase(db);
      // The extension is added at 18:00, an hour after the detection, still before the game.
      clock.advance(HOUR_MS);

      const created = await track(caseId);

      const extension = only(await extensionsOf(db, caseId));
      expect(created).toStrictEqual({
        ok: true,
        value: {
          trackedCaseId: extension.id,
          caseId,
          createdAt: DETECTED_AT,
          expectedGame: { gameId, scheduledStartAt: TIP_OFF },
        },
      });
      expect(extension).toMatchObject({ forecastState: null, category: null });
      const stored = only(await db.select().from(cases).where(eq(cases.id, caseId)));
      expect([stored.origin, stored.status, stored.createdAt.getTime()]).toStrictEqual([
        'tracked',
        'awaiting_game',
        DETECTED_AT,
      ]);
      await expect(versionsOf(db, caseId)).resolves.toStrictEqual([
        { effectiveAt: DETECTED_AT, ...NO_FORECAST },
      ]);
      const timing = recordingTiming({
        createdAt: DETECTED_AT,
        measuredGameStartAt: null,
        expectedGameStartAt: TIP_OFF,
      });
      expect(timing).toBe('recorded_in_time');
    });

    it('[SUI-02] gives a player without backtest nor trend version 1 without forecast, and writes nothing when the caller rolls back', async () => {
      const caseId = await detectedCase(db);
      const rolledBack = db.transaction(async (tx) => {
        await tracking.createTrackedCase(tx, caseId);
        tx.rollback();
      });
      await expect(rolledBack).rejects.toThrow(TransactionRollbackError);
      await expect(extensionsOf(db, caseId)).resolves.toStrictEqual([]);

      await track(caseId);

      await expect(versionsOf(db, caseId)).resolves.toStrictEqual([
        { effectiveAt: DETECTED_AT, ...NO_FORECAST },
      ]);
    });

    it('[SUI-02] [SUI-08] gives a player without backtest the forecast of the historical trend in force at the creation instant', async () => {
      const trend = await insertTrend(db, { view: 'historical_only' });
      const subject = { generalTrendId: trend.id };
      await insertVersion(db, { subject, values: INCONCLUSIVE, effectiveAt: PUBLISHED_AT });
      await insertVersion(db, { subject, values: POSSIBLE_INCREASE, effectiveAt: DETECTED_AT });
      const later = toEpochMs(DETECTED_AT + 1);
      await insertVersion(db, { subject, values: PROBABLE_DECREASE, effectiveAt: later });
      const caseId = await detectedCase(db);

      await track(caseId);

      await expect(versionsOf(db, caseId)).resolves.toStrictEqual([
        { effectiveAt: DETECTED_AT, ...TREND_FORECAST },
      ]);
    });

    it("[SUI-08] [CL-SEN-16] takes the pair's profile once it reaches its case threshold, and the trend below it", async () => {
      await possibleTrend();
      const profile = await insertProfile(db, { playerId: P01, view: 'historical_only' });
      const subject = { sensitivityProfileId: profile.id };
      const below = { subject, values: PROBABLE_DECREASE, validCount: CASE_THRESHOLD - 1 };
      await insertVersion(db, { ...below, effectiveAt: PUBLISHED_AT });
      const reachedAt = toEpochMs(DETECTED_AT + HOUR_MS);
      await insertVersion(db, { subject, values: PROBABLE_DECREASE, effectiveAt: reachedAt });
      const belowCase = await detectedCase(db);
      const reachedCase = await detectedCase(db, { createdAt: reachedAt });

      await track(belowCase);
      await track(reachedCase);

      await expect(versionsOf(db, belowCase)).resolves.toStrictEqual([
        { effectiveAt: DETECTED_AT, ...TREND_FORECAST },
      ]);
      await expect(versionsOf(db, reachedCase)).resolves.toStrictEqual([
        {
          effectiveAt: reachedAt,
          source: 'player_profile',
          level: 'probable',
          direction: 'decrease',
          announcedMeanGap: -0.4,
          caseCount: 12,
          profileConfidence: 'high',
        },
      ]);
    });

    it('[SUI-04] keeps the first creation instant when a second detected event joins the case, adding nothing', async () => {
      const caseId = await detectedCase(db);
      const first = await track(caseId);
      const joinedAt = new Date(DETECTED_AT + HOUR_MS);
      await insertDetectedEvent(db, {
        playerId: P01,
        overrides: { caseId, referenceAt: joinedAt },
      });
      await wakePlan.writePlan(PLAN);

      const second = await track(caseId);

      expect(second).toStrictEqual(first);
      expect(second).toMatchObject({ ok: true, value: { createdAt: DETECTED_AT } });
      await expect(versionsOf(db, caseId)).resolves.toHaveLength(1);
      await expect(planEntries()).resolves.toStrictEqual(PLAN.entries);
    });

    it('[SUI-05] refuses a historical case, whose origin stays, and a case that no longer exists', async () => {
      const caseId = await detectedCase(db, { overrides: { origin: 'historical' } });

      await expect(track(caseId)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'historical_case' },
      });
      await expect(track(caseId + 1)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'no_longer_exists' },
      });
      await expect(extensionsOf(db, caseId)).resolves.toStrictEqual([]);
      const stored = only(await db.select().from(cases).where(eq(cases.id, caseId)));
      expect(stored.origin).toBe('historical');
    });

    it("[CL-TRV-08] pulls the wake plan to the expected availability of its game's statistics", async () => {
      await wakePlan.writePlan(PLAN);
      const caseId = await detectedCase(db);

      await track(caseId);

      await expect(planEntries()).resolves.toStrictEqual([
        ...PLAN.entries,
        { task: 'game-tracking', dueAt: STATISTICS_DUE_AT },
      ]);
    });

    it('[CL-TRV-08] [STA-32] waits the delay of the daily statistics update in force', async () => {
      const delayHours = 5;
      const key = 'games.dailyUpdateDelayHours';
      await db.transaction(async (tx) =>
        setParam(tx, { key, value: delayHours, expectedVersion: 0 }),
      );
      await wakePlan.writePlan(PLAN);
      const caseId = await detectedCase(db);

      await track(caseId);

      await expect(planEntries()).resolves.toStrictEqual([
        ...PLAN.entries,
        { task: 'game-tracking', dueAt: TIP_OFF + delayHours * HOUR_MS },
      ]);
    });

    it('[CL-TRV-08] pulls the plan when game-tracking last started before that instant, whatever the other tasks, and leaves it when it started at it', async () => {
      const run = {
        taskKey: 'game-tracking',
        trigger: 'scheduled',
        dueAt: new Date(DETECTED_AT),
        passId: RUN_PASS_ID,
      } as const;
      const lastStart = new Date(STATISTICS_DUE_AT - 1);
      const purgeStart = new Date(STATISTICS_DUE_AT + HOUR_MS);
      const finished = { finishedAt: purgeStart, result: 'succeeded' } as const;
      await db.insert(taskRuns).values([
        { ...run, startedAt: lastStart, finishedAt: lastStart, result: 'succeeded' },
        { ...run, taskKey: 'purge', startedAt: purgeStart, ...finished },
      ]);
      await wakePlan.writePlan(PLAN);
      await track(await detectedCase(db));
      await expect(planEntries()).resolves.toContainEqual({
        task: 'game-tracking',
        dueAt: STATISTICS_DUE_AT,
      });

      await db.insert(taskRuns).values({ ...run, startedAt: new Date(STATISTICS_DUE_AT) });
      await wakePlan.writePlan(PLAN);
      await track(await detectedCase(db));

      await expect(planEntries()).resolves.toStrictEqual(PLAN.entries);
    });

    it('[SUI-03] expects no game, and leaves the plan, when no game of his team follows the reference instant', async () => {
      await wakePlan.writePlan(PLAN);
      const caseId = await detectedCase(db, {
        overrides: { referenceInstantAt: new Date(AFTER_THE_SEASON) },
      });

      const created = await track(caseId);

      expect(created).toMatchObject({ ok: true, value: { expectedGame: null } });
      await expect(planEntries()).resolves.toStrictEqual(PLAN.entries);
    });

    it('[CL-SUI-14] accepts an upcoming calendar-derived case, which expects its derived game', async () => {
      await wakePlan.writePlan(PLAN);
      const { case: birthday } = await birthdayCase();
      const caseId = birthday.id;
      const game = only(await db.select().from(games).where(eq(games.id, birthdayGameId)));
      const startAt = game.scheduledStartAt.getTime();

      const created = await track(caseId);

      expect(created).toMatchObject({
        ok: true,
        value: { caseId, expectedGame: { gameId: birthdayGameId, scheduledStartAt: startAt } },
      });
      await expect(planEntries()).resolves.toContainEqual({
        task: 'game-tracking',
        dueAt: startAt + DEFAULT_DELAY_HOURS * HOUR_MS,
      });
    });

    it('[CL-SUI-14] expects no game for a case known in advance that holds no calendar event yet', async () => {
      const written = await birthdayCase();
      await db.delete(events).where(eq(events.id, written.event.id));

      const created = await track(written.case.id);

      expect(created).toMatchObject({ ok: true, value: { expectedGame: null } });
    });
  });

  describe('ensureTrackedCases', () => {
    it('[SUI-01] [CL-SUI-14] creates the missing extensions of tracked cases only, calendar-derived included, version 1 as an immediate creation stores it', async () => {
      const subject = await possibleTrend();
      const immediate = await detectedCase(db);
      await track(immediate);
      const missing = await detectedCase(db);
      const { case: birthday } = await birthdayCase();
      const calendar = birthday.id;
      const historical = await detectedCase(db, { overrides: { origin: 'historical' } });
      const changedAt = toEpochMs(DETECTED_AT + HOUR_MS);
      await insertVersion(db, { subject, values: PROBABLE_DECREASE, effectiveAt: changedAt });
      // The reconciliation runs two days later, long after the trend changed at 18:00.
      clock.advance(2 * DAY_MS);

      const created = await ensure();

      const birthdayGame = only(await db.select().from(games).where(eq(games.id, birthdayGameId)));
      const birthdayStart = birthdayGame.scheduledStartAt.getTime();
      const createdCases = created.map(({ caseId, createdAt, expectedGame }) => ({
        caseId,
        createdAt,
        expectedGame,
      }));
      expect(createdCases.toSorted((left, right) => left.caseId - right.caseId)).toStrictEqual([
        {
          caseId: missing,
          createdAt: DETECTED_AT,
          expectedGame: { gameId, scheduledStartAt: TIP_OFF },
        },
        {
          caseId: calendar,
          createdAt: DETECTED_AT,
          expectedGame: { gameId: birthdayGameId, scheduledStartAt: birthdayStart },
        },
      ]);
      const first = [{ effectiveAt: DETECTED_AT, ...TREND_FORECAST }];
      const versions = [
        await versionsOf(db, immediate),
        await versionsOf(db, missing),
        await versionsOf(db, calendar),
      ];
      const noBirthdayTrend = [{ effectiveAt: DETECTED_AT, ...NO_FORECAST }];
      expect(versions).toStrictEqual([first, first, noBirthdayTrend]);
      await expect(extensionsOf(db, historical)).resolves.toStrictEqual([]);
    });

    it('[SUI-04] creates nothing once every tracked case has its extension', async () => {
      const caseId = await detectedCase(db);
      await track(caseId);

      await expect(ensure()).resolves.toStrictEqual([]);
      await expect(extensionsOf(db, caseId)).resolves.toHaveLength(1);
    });
  });
});
