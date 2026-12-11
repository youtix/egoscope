import { asc } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ZodError } from 'zod';

import { cases, createTestDatabase, recalculationJobs, sensitivityProfiles } from '@/lib/db';
import { ok } from '@/lib/result';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { processRecalculationJobs } from './full-recalculation';
import { nextPlayer, nextTrendType, readCursor, startCursor } from './job-scopes';
import { requestRecalculation } from './recalculate';

import type { JobCursor } from './job-scopes';
import type { RecalculationJobRow } from './types';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// The runner reads the first season of the statistics source from the shared fake.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// 1 July 2025 at noon UTC, after the season: the clock of the jobs.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// A type of the tests beside the media storm and the birthday.
const PRESS_CONFERENCE = 'press-conference';
// A type of the second player's only.
const TRADE_RUMOR = 'trade-rumor';
const SEASON = '2024-25';
// The cursor of a job that starts with its trend types named.
const FIRST_CURSOR: JobCursor = {
  phase: 'players',
  after: null,
  trendTypes: null,
  profileCount: 0,
};

/** A job row as the database holds one, of the scope that `columns` gives. */
function jobOf(columns: Partial<RecalculationJobRow>): RecalculationJobRow {
  return {
    id: 1,
    recordedAt: new Date(T),
    scope: 'full',
    playerIds: null,
    eventTypeIds: null,
    gameIds: null,
    cause: 'parameter_change',
    status: 'pending',
    startedAt: null,
    leaseExpiresAt: null,
    progressCursor: null,
    parameterSnapshotId: null,
    ...columns,
  };
}

/** The identifiers in code-unit order, which no locale changes. */
const inCodeUnitOrder = (ids: readonly string[]) =>
  ids.toSorted((left, right) => Number(left > right) - Number(left < right));

/** A database of the test's own, at the clock T, with four types and three followed players. */
async function world() {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  await insertCalendarType(db);
  for (const id of [PRESS_CONFERENCE, TRADE_RUMOR]) {
    await insertEventType(db, { id, name: id });
  }
  await insertLeagueSeason(db, SEASON);
  // Stored in descending identifier, so that only the order a query asks for gives them ascending.
  const sources = (['p01', 'p02', 'p03'] as const).toSorted((left, right) => {
    const [leftId, rightId] = [leaguePlayerId(left), leaguePlayerId(right)];
    return Number(leftId < rightId) - Number(leftId > rightId);
  });
  const players = [];
  for (const source of sources) {
    players.push(await insertPlayer(db, { source }));
  }
  return { db, ids: inCodeUnitOrder(players.map(({ id }) => id)) };
}

/** Every value that `next` gives, each after the one before, until none. */
async function walk(next: (after: string | null) => Promise<string | null>) {
  const seen: string[] = [];
  for (let value = await next(null); value !== null; value = await next(value)) {
    seen.push(value);
  }
  return seen;
}

/** The players and the trend types that the job covers, as its units go through them. */
async function covered(db: Database, job: RecalculationJobRow) {
  return db.transaction(async (tx) => {
    const cursor = await startCursor(tx, job);
    const players = await walk(async (after) => nextPlayer(tx, job, after));
    const types = await walk(async (after) => nextTrendType(tx, { ...cursor, after }));
    return { cursor, players, types };
  });
}

describe('the scope of a recalculation job', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-34] reads the cursor that a running job saved, and throws on a running job without a sound one', () => {
    const saved = {
      phase: 'trends',
      after: MEDIA_STORM,
      trendTypes: [MEDIA_STORM],
      profileCount: 3,
    };

    expect(readCursor(JSON.stringify(saved))).toStrictEqual(saved);
    expect(() => readCursor(null)).toThrow(ZodError);
    expect(() => readCursor(JSON.stringify({ ...saved, phase: 'later' }))).toThrow(ZodError);
  });

  it('[SEN-34] [H-JOU-07] covers in a full job every followed player, whatever his status, then every type', async () => {
    const { db, ids } = await world();

    await expect(covered(db, jobOf({}))).resolves.toStrictEqual({
      cursor: FIRST_CURSOR,
      players: ids,
      types: [BIRTHDAY, MEDIA_STORM, PRESS_CONFERENCE, TRADE_RUMOR],
    });
  });

  it('[SEN-34] [CL-SEN-17] covers in a job of players naming no type the trends of their profiles, cases and events when it starts', async () => {
    const { db, ids } = await world();
    const [playerId = '', second = ''] = ids;
    await insertDetectedEvent(db, { playerId });
    await insertDetectedEvent(db, { playerId: second, overrides: { eventTypeId: TRADE_RUMOR } });
    await db.insert(cases).values({
      playerId,
      eventTypeId: BIRTHDAY,
      origin: 'tracked',
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      referenceInstantOrigin: 'known_in_advance',
    });
    await insertProfile(db, { playerId, eventTypeId: PRESS_CONFERENCE, view: 'all_cases' });
    const job = jobOf({ scope: 'event_or_case_change', playerIds: [playerId] });

    const scope = await covered(db, job);

    expect(scope.players).toStrictEqual([playerId]);
    expect(inCodeUnitOrder(scope.cursor.trendTypes ?? [])).toStrictEqual([
      BIRTHDAY,
      MEDIA_STORM,
      PRESS_CONFERENCE,
    ]);
  });

  it('[SEN-34] [SEN-06] covers in a job naming its types the trends of those types and of its players’ events, each once, in code-unit order', async () => {
    const { db, ids } = await world();
    const playerIds = [ids[2] ?? '', ids[0] ?? ''];
    // His media storm, named too, and his press conference, which the job does not name.
    for (const eventTypeId of [MEDIA_STORM, PRESS_CONFERENCE]) {
      await insertDetectedEvent(db, { playerId: ids[0] ?? '', overrides: { eventTypeId } });
    }
    // Another player's trade rumor, which no type of the job's players reaches.
    await insertDetectedEvent(db, {
      playerId: ids[1] ?? '',
      overrides: { eventTypeId: TRADE_RUMOR },
    });
    const job = jobOf({ scope: 'import', playerIds, eventTypeIds: [MEDIA_STORM, BIRTHDAY] });

    const scope = await covered(db, job);

    expect(scope.players).toStrictEqual([ids[0], ids[2]]);
    expect(scope.types).toStrictEqual([BIRTHDAY, MEDIA_STORM, PRESS_CONFERENCE]);
    expect(scope.cursor.trendTypes).toHaveLength(scope.types.length);
  });

  it('[SEN-34] [STA-43] evaluates in a statistics update the players it names and no other', async () => {
    const { db, ids } = await world();
    for (const playerId of ids) {
      const request = await insertRequest(db, { playerId });
      const imported = await insertImport(db, { request });
      await insertHistoricalEvent(db, { playerId, originImportId: imported.id });
    }
    const [named = ''] = ids;
    const scope = { kind: 'statistics_update', playerIds: [named], gameIds: [1] } as const;
    await db.transaction(async (tx) => requestRecalculation(tx, scope, 'stats_correction'));

    const answer = await processRecalculationJobs({ db, budget: { endsAt: T } }, []);
    const rest = await processRecalculationJobs({ db, budget: { endsAt: toEpochMs(T + 1) } }, []);

    expect([answer, rest]).toStrictEqual([ok({ kind: 'more', cursor: '1' }), ok({ kind: 'done' })]);
    const evaluated = await db
      .selectDistinct({ playerId: cases.playerId })
      .from(cases)
      .orderBy(asc(cases.playerId));
    expect(evaluated).toStrictEqual([{ playerId: named }]);
  });

  it('[SEN-34] [SEN-06] writes in a job naming one type the profiles of every type of its player, whose cases it writes again', async () => {
    const { db, ids } = await world();
    const [playerId = ''] = ids;
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    for (const eventTypeId of [MEDIA_STORM, TRADE_RUMOR]) {
      const type = { eventTypeId, sheetEventTypeId: eventTypeId };
      await insertHistoricalEvent(db, { playerId, originImportId: imported.id, overrides: type });
    }
    const scope = {
      kind: 'event_or_case_change',
      playerIds: [playerId],
      eventTypeIds: [TRADE_RUMOR],
    } as const;
    await db.transaction(async (tx) => requestRecalculation(tx, scope, 'new_cases'));

    const answer = await processRecalculationJobs({ db, budget: { endsAt: toEpochMs(T + 1) } }, []);

    const typed = await db
      .selectDistinct({ eventTypeId: sensitivityProfiles.eventTypeId })
      .from(sensitivityProfiles)
      .orderBy(asc(sensitivityProfiles.eventTypeId));
    expect({ answer, typed }).toStrictEqual({
      answer: ok({ kind: 'done' }),
      typed: [{ eventTypeId: MEDIA_STORM }, { eventTypeId: TRADE_RUMOR }],
    });
  });

  it('[SEN-34] [JOU-24] completes a job whose player is no longer followed and whose type is unknown', async () => {
    const { db } = await world();
    const scope = {
      kind: 'event_or_case_change',
      playerIds: ['00000000-0000-4000-8000-000000000000'],
      eventTypeIds: ['no-such-type'],
    } as const;
    await db.transaction(async (tx) =>
      requestRecalculation(tx, scope, 'event_corrected_or_removed'),
    );

    const answers = [];
    for (let call = 0; call < 3; call += 1) {
      answers.push(await processRecalculationJobs({ db, budget: { endsAt: T } }, []));
    }

    // Its player, then its one trend with its end: the job ends in the unit of its last trend.
    const done = ok({ kind: 'done' });
    expect(answers).toStrictEqual([ok({ kind: 'more', cursor: '1' }), done, done]);
    const left = await db.select().from(recalculationJobs);
    const profiles = await db.select().from(sensitivityProfiles);
    expect({ left, profiles }).toStrictEqual({ left: [], profiles: [] });
  });
});
