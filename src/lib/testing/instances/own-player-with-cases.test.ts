import { asc, eq, inArray, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  backtestCoveragePeriods,
  boxScores,
  caseHistoryEntries,
  caseReviewFlags,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  events,
  eventTypes,
  followedPlayers,
  games,
  generalTrends,
  profileValueVersions,
  recalculationJobs,
  sensitivityProfiles,
  statsSourceMappings,
  verdictHistoryEntries,
} from '@/lib/db';
import { excludeCase, processRecalculationJobs, requestRecalculation } from '@/lib/sensitivity';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownPlayerWithCases } from './own-player-with-cases';

import type { JsonValue } from '../instance-scenario';
import type { OwnPlayerWithCases } from './own-player-with-cases';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// Every call to the statistics source goes to the shared fake: a recalculation checks that the
// source is configured, and reads nothing from it.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The clock of the recalculations, a day after the write.
const LATER = toEpochMs(Date.UTC(2026, 10, 21, 8));
// A budget an hour past the clock, which lets each call run its whole job.
const BUDGET_END = toEpochMs(LATER + 3_600_000);
// The most calls that a recalculation of one player and one type may take before it is done.
const MOST_CALLS = 10;
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const A_TYPE = 'own-cases-188785e9f1';
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);
const GAME_DAYS = ['2024-10-28', '2024-11-03', '2024-11-09', '2024-11-12', '2024-11-18'];
// The normalized gaps of the five cases, worked out from the lines of the invented player
// p02, and their mean without the first one.
const GAPS = [1.872387, 0.515175, -0.011832, 1.872387, 0.515175];
const MEAN_GAP = 0.952658;
const DISPERSION = 0.866722;
const SIGNAL_TO_NOISE = 2.130208;
const MEAN_GAP_WITHOUT_FIRST = 0.722726;

// The six decimals that the hand-worked numbers above give.
const DECIMALS = 1_000_000;

/** `value` to the six decimals of the hand-worked numbers. */
const rounded = (value: number) => Math.round(value * DECIMALS) / DECIMALS;

/** `value`, which the test expects to be there. */
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

/** The profile's rows of the player, in the order of its views. */
const profileRows = async (db: Database, playerId: string) =>
  db
    .select()
    .from(sensitivityProfiles)
    .where(eq(sensitivityProfiles.playerId, playerId))
    .orderBy(asc(sensitivityProfiles.view));

/** The trend's rows of the type, in the order of its views. */
const trendRows = async (db: Database, eventTypeId: string) =>
  db
    .select()
    .from(generalTrends)
    .where(eq(generalTrends.eventTypeId, eventTypeId))
    .orderBy(asc(generalTrends.view));

// The columns that date a calculation and name the parameters it used.
const CALCULATION_COLUMNS: ReadonlySet<string> = new Set(['computedAt', 'parameterSnapshotId']);

/** A row without the date and the parameter snapshot of its calculation. */
const valuesOf = (row: object) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !CALCULATION_COLUMNS.has(key)));

/** Everything that the instance computes: its cases, events, profile, trend and their histories. */
async function calculationsOf(db: Database, written: OwnPlayerWithCases) {
  const playerId = written.player.id;
  const caseIds = written.cases.map(({ id }) => id);
  const profile = await profileRows(db, playerId);
  const trend = await trendRows(db, written.eventType.id);
  return {
    cases: await db.select().from(cases).where(eq(cases.playerId, playerId)).orderBy(asc(cases.id)),
    events: await db
      .select()
      .from(events)
      .where(eq(events.playerId, playerId))
      .orderBy(asc(events.id)),
    criteria: await db
      .select()
      .from(caseTriggeredCriteria)
      .where(inArray(caseTriggeredCriteria.caseId, caseIds)),
    flags: await db.select().from(caseReviewFlags),
    history: await db.select().from(caseHistoryEntries),
    profile: profile.map((row) => valuesOf(row)),
    trend: trend.map((row) => valuesOf(row)),
    versions: await db.select().from(profileValueVersions).orderBy(asc(profileValueVersions.id)),
    verdictHistory: await db.select().from(verdictHistoryEntries),
  };
}

/** Runs the recalculation jobs until none is left, as the scheduled task does, and fails past `MOST_CALLS`. */
async function drainJobs(db: Database): Promise<void> {
  for (let call = 0; call < MOST_CALLS; call += 1) {
    const progress = await processRecalculationJobs({ db, budget: { endsAt: BUDGET_END } }, []);
    expect(progress.ok).toBe(true);
    if (progress.ok && progress.value.kind === 'done') {
      return;
    }
  }
  throw new Error(`The recalculation was not done after ${String(MOST_CALLS)} calls.`);
}

/** Records the recalculation of his player and his type, then runs it to its end. */
async function recalculate(db: Database, written: OwnPlayerWithCases): Promise<void> {
  await db.transaction(async (tx) =>
    requestRecalculation(
      tx,
      {
        kind: 'event_or_case_change',
        playerIds: [written.player.id],
        eventTypeIds: [written.eventType.id],
      },
      'recalculation',
    ),
  );
  await drainJobs(db);
}

describe('ownPlayerWithCases', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let restoreClock: () => void;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Moves the clock a day on, so that a calculation that writes a row again dates it anew. */
  function moveClock(): void {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(LATER));
  }

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnPlayerWithCases>().toExtend<JsonValue>();
    expectTypeOf(ownPlayerWithCases.write).returns.resolves.toEqualTypeOf<OwnPlayerWithCases>();
  });

  it('answers the player, his type and the five cases in the order of their games', async () => {
    const written = await ownPlayerWithCases.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Alaric Penhale 188785e9f1', status: 'paused' },
      eventType: { id: A_TYPE, name: 'Type of the player with cases 188785e9f1' },
      cases: GAME_DAYS.map((gameDay) => ({ id: AN_ID, gameDay })),
    });
  });

  it('writes five valid historical cases of his type, each measured on its game with its gap, and no criterion', async () => {
    const written = await ownPlayerWithCases.write(db, A);

    const stored = await db
      .select({ row: cases, gameDay: games.gameDayOn })
      .from(cases)
      .innerJoin(games, eq(games.id, cases.measuredGameId))
      .where(eq(cases.playerId, written.player.id))
      .orderBy(asc(games.scheduledStartAt));
    expect(stored.map(({ row, gameDay }) => ({ id: row.id, gameDay }))).toStrictEqual(
      written.cases,
    );
    expect(
      stored.map(({ row }) => ({
        status: row.status,
        origin: row.origin,
        type: row.eventTypeId,
        missedBefore: row.teamGamesMissedBefore,
      })),
    ).toStrictEqual(
      GAPS.map(() => ({
        status: 'measured',
        origin: 'historical',
        type: A_TYPE,
        missedBefore: 0,
      })),
    );
    expect(stored.map(({ row }) => rounded(present(row.normalizedGap)))).toStrictEqual(GAPS);
    await expect(db.select().from(caseTriggeredCriteria)).resolves.toStrictEqual([]);
  });

  it('measures his cases on the games of his own lines, among the lines of another player', async () => {
    await insertLeagueSeason(db, '2024-25');
    const other = await insertPlayer(db, { source: 'p01' });
    await insertBoxScores(db, { playerId: other.id, source: 'p01', season: '2024-25' });

    const written = await ownPlayerWithCases.write(db, A);

    const measured = await db
      .select({ gameId: cases.measuredGameId })
      .from(cases)
      .where(eq(cases.playerId, written.player.id))
      .orderBy(asc(cases.id));
    const own = await db
      .select({ gameId: boxScores.gameId })
      .from(boxScores)
      .where(eq(boxScores.playerId, written.player.id));
    const ownGames = new Set(own.map(({ gameId }) => gameId));
    expect(measured.map(({ gameId }) => ownGames.has(present(gameId)))).toStrictEqual(
      GAPS.map(() => true),
    );
  });

  it('gives him the established mapping under his own reference, his lines under it, and the import of his validated type', async () => {
    const written = await ownPlayerWithCases.write(db, A);

    await expect(db.select().from(followedPlayers)).resolves.toMatchObject([
      { id: written.player.id, status: 'paused' },
    ]);
    await expect(db.select().from(statsSourceMappings)).resolves.toMatchObject([
      {
        status: 'established',
        sourcePlayerRef: 'own-player-with-cases-188785e9f1',
        establishedAt: new Date(AT),
      },
    ]);
    const lines = await db
      .select({ ref: boxScores.sourcePlayerRef })
      .from(boxScores)
      .where(eq(boxScores.playerId, written.player.id));
    expect([...new Set(lines.map(({ ref }) => ref))]).toStrictEqual([
      'own-player-with-cases-188785e9f1',
    ]);
    await expect(
      db.select({ type: backtestCoveragePeriods.eventTypeId }).from(backtestCoveragePeriods),
    ).resolves.toStrictEqual([{ type: A_TYPE }]);
    await expect(
      db.select({ status: eventTypes.status }).from(eventTypes).where(eq(eventTypes.id, A_TYPE)),
    ).resolves.toStrictEqual([{ status: 'validated' }]);
  });

  it('writes the profile in its three views: "possible", an increase with low confidence, from all cases and historical ones, and no case in the tracked one', async () => {
    const written = await ownPlayerWithCases.write(db, A);

    const profile = await profileRows(db, written.player.id);
    const possible = {
      validCount: 5,
      verdictLevel: 'possible',
      verdictDirection: 'increase',
      profileConfidence: 'low',
      retainedDispersion: 1,
    };
    expect(profile).toMatchObject([
      { view: 'all_cases', ...possible },
      { view: 'historical_only', ...possible },
      { view: 'tracked_only', validCount: 0, caseCount: 0 },
    ]);
    const counted = profile.slice(0, 2);
    expect(
      counted.map(({ meanGap, gapDispersion, signalToNoise }) =>
        [meanGap, gapDispersion, signalToNoise].map((value) => rounded(present(value))),
      ),
    ).toStrictEqual([
      [MEAN_GAP, DISPERSION, SIGNAL_TO_NOISE],
      [MEAN_GAP, DISPERSION, SIGNAL_TO_NOISE],
    ]);
  });

  it('writes the trend of his type in its three views, and one value version each of the historical views of the profile and of the trend', async () => {
    const written = await ownPlayerWithCases.write(db, A);

    const profile = await profileRows(db, written.player.id);
    const trend = await trendRows(db, A_TYPE);
    expect(trend.map(({ view }) => view)).toStrictEqual([
      'all_cases',
      'historical_only',
      'tracked_only',
    ]);
    const versions = await db
      .select({
        profile: profileValueVersions.sensitivityProfileId,
        trend: profileValueVersions.generalTrendId,
        validCount: profileValueVersions.validCount,
      })
      .from(profileValueVersions)
      .orderBy(asc(profileValueVersions.id));
    expect(versions).toStrictEqual([
      { profile: present(profile[1]).id, trend: null, validCount: 5 },
      { profile: null, trend: present(trend[1]).id, validCount: 5 },
    ]);
  });

  it('records no recalculation job and excludes no case', async () => {
    await ownPlayerWithCases.write(db, A);

    await expect(db.select().from(recalculationJobs)).resolves.toStrictEqual([]);
    await expect(
      db.select({ id: cases.id }).from(cases).where(ne(cases.status, 'measured')),
    ).resolves.toStrictEqual([]);
  });

  it.each([
    ['no later season stored', [], []],
    ['a later season stored before the write', ['2025-26'], []],
    ['a later season stored after the write', [], ['2025-26']],
  ])(
    'is left as it is by a recalculation, with %s',
    async (_name, before: string[], after: string[]) => {
      for (const season of before) {
        await insertLeagueSeason(db, season);
      }
      const written = await ownPlayerWithCases.write(db, A);
      for (const season of after) {
        await insertLeagueSeason(db, season);
      }
      const calculations = await calculationsOf(db, written);
      moveClock();

      await recalculate(db, written);

      await expect(calculationsOf(db, written)).resolves.toStrictEqual(calculations);
      await expect(db.select().from(recalculationJobs)).resolves.toStrictEqual([]);
    },
  );

  it('turns "inconclusive" with four valid cases once one is excluded, with one entry in the profile\'s verdict history', async () => {
    const written = await ownPlayerWithCases.write(db, A);
    const first = present(written.cases[0]);
    moveClock();

    await expect(
      db.transaction(async (tx) =>
        excludeCase(tx, first.id, {
          reason: 'other_confounding_factor',
          comment: 'A family matter that week.',
          expectedVersion: 1,
        }),
      ),
    ).resolves.toStrictEqual({ ok: true, value: undefined });
    await drainJobs(db);

    const [all] = await profileRows(db, written.player.id);
    expect(present(all)).toMatchObject({
      view: 'all_cases',
      validCount: 4,
      manuallyExcludedCount: 1,
      verdictLevel: 'inconclusive',
      verdictDirection: null,
    });
    expect(present(all).meanGap).toBeCloseTo(MEAN_GAP_WITHOUT_FIRST, 6);
    const changes = await db
      .select()
      .from(verdictHistoryEntries)
      .where(eq(verdictHistoryEntries.sensitivityProfileId, present(all).id));
    expect(changes).toMatchObject([
      {
        oldVerdictLevel: 'possible',
        oldVerdictDirection: 'increase',
        newVerdictLevel: 'inconclusive',
        newVerdictDirection: null,
        cause: 'manual_decision',
      },
    ]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownPlayerWithCases.exists(db, A)).resolves.toBe(false);

    await ownPlayerWithCases.write(db, A);

    await expect(ownPlayerWithCases.exists(db, A)).resolves.toBe(true);
    await expect(ownPlayerWithCases.exists(db, B)).resolves.toBe(false);
  });

  it('gives each key its own type, player and cases, and leaves the first as it was', async () => {
    const mine = await ownPlayerWithCases.write(db, A);
    const before = await calculationsOf(db, mine);

    const theirs = await ownPlayerWithCases.write(db, B);

    const ids = new Set([...mine.cases, ...theirs.cases].map(({ id }) => id));
    expect({
      samePlayer: theirs.player.id === mine.player.id,
      type: theirs.eventType.id,
      gameDays: theirs.cases.map(({ gameDay }) => gameDay),
      distinctCases: ids.size,
    }).toStrictEqual({
      samePlayer: false,
      type: 'own-cases-d97933a0b4',
      gameDays: GAME_DAYS,
      distinctCases: 10,
    });
    const refs = await db
      .selectDistinct({ player: boxScores.playerId, ref: boxScores.sourcePlayerRef })
      .from(boxScores)
      .orderBy(asc(boxScores.sourcePlayerRef));
    expect(refs).toStrictEqual([
      { player: mine.player.id, ref: 'own-player-with-cases-188785e9f1' },
      { player: theirs.player.id, ref: 'own-player-with-cases-d97933a0b4' },
    ]);
    const after = await calculationsOf(db, mine);
    expect([after.cases, after.profile, after.trend]).toStrictEqual([
      before.cases,
      before.profile,
      before.trend,
    ]);
  });
});
