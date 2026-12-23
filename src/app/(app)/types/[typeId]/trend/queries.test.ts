import { eq, inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { coverage, plannedEnds } from '@/lib/backtests';
import { createTestDatabase, events, eventTypes, followedPlayers } from '@/lib/db';
import { get as getPlayer } from '@/lib/players';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedTrackedCase,
  insertEventType,
  insertImport,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertTrend,
  leaguePlayerId,
  MEDIA_STORM,
  profiledPlayer,
  setOwnerParam,
} from '@/lib/testing';

import { namesOfPlayers, screenContext, trendScreen, trendZoneStatement } from './queries';

import type { Database } from '@/lib/db';
import type { LeaguePlayer } from '@/lib/testing';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
// The coverage reads and the read of a player run as they are, so that a test sees whether they ran.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    coverage: vi.fn(actual.coverage),
    plannedEnds: vi.fn(actual.plannedEnds),
  };
});
vi.mock(import('@/lib/players'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, get: vi.fn(actual.get) };
});

// A second validated research type, and a creation date at which the coverage, in the order of
// the taxonomy, lists it before the media storm.
const BEREAVEMENT = 'bereavement';
const BEFORE_THE_MEDIA_STORM = Date.UTC(2020, 0, 1);
// The first day of the periods asked, the last one asked, and the day a cut answer stopped at.
const START = '2023-10-24';
const PLANNED_END = '2026-11-02';
const CUT_END = '2025-06-30';
// The statements that each player with a profile adds to the read, his coverage and the ends
// that his one imported request planned.
const STATEMENTS_PER_PLAYER = 14;

/** The last day of each type that a request plans or that its import covers, none for a type left out. */
type Ends = Readonly<{ media?: string; bereavement?: string }>;

/** The periods of `ends`, each from the first day asked. */
const periodsOf = ({ media, bereavement }: Ends) => [
  ...(media === undefined ? [] : [{ eventTypeId: MEDIA_STORM, startOn: START, endOn: media }]),
  ...(bereavement === undefined
    ? []
    : [{ eventTypeId: BEREAVEMENT, startOn: START, endOn: bereavement }]),
];

/** A database of its own, which the test closes, with the profiled player, his profile and the trend of the media storm. */
async function trendDatabase(): Promise<Readonly<{ db: Database; ansel: string }>> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { player } = await profiledPlayer(database.db);
  await insertProfile(database.db, { playerId: player.id });
  await insertTrend(database.db);
  return { db: database.db, ansel: player.id };
}

/** Writes the invented player `source` with a profile of `eventTypeId`, and an import that covered `covered` of what its request `planned`. */
async function insertCoveredPlayer(
  db: Database,
  source: LeaguePlayer,
  {
    planned,
    covered,
    eventTypeId,
  }: Readonly<{ planned: Ends; covered: Ends; eventTypeId?: string }>,
): Promise<string> {
  const { id: playerId } = await insertPlayer(db, { source });
  const request = await insertRequest(db, {
    playerId,
    types: periodsOf(planned),
    overrides: { createdOn: PLANNED_END },
  });
  await insertImport(db, { request, covered: periodsOf(covered) });
  await insertProfile(db, { playerId, eventTypeId: eventTypeId ?? MEDIA_STORM });
  return playerId;
}

/** How many statements the read of the trend of the media storm sends. */
async function statementsOf(db: Database): Promise<number> {
  let count = 0;
  Object.assign(db._.session, {
    logger: {
      logQuery: () => {
        count += 1;
      },
    },
  });
  await trendScreen(db, MEDIA_STORM);
  return count;
}

describe('trendScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-28] gives the type with its trend in the default view, the names of its profiled players and the case number below which proportions are counts', async () => {
    const { db, ansel } = await trendDatabase();
    await insertTrend(db, { view: 'tracked_only' });
    await setOwnerParam(db, 'sensitivity.countsBelowCases', 8);

    const screen = await trendScreen(db, MEDIA_STORM);

    expect(screen?.type).toMatchObject({ id: MEDIA_STORM, sheet: { name: 'Media storm' } });
    expect(screen?.shown?.trend).toMatchObject({
      eventTypeId: MEDIA_STORM,
      values: { view: 'all_cases', tally: { validCount: 7 } },
      distinctPlayerCount: 1,
      topContributorValidCount: 7,
      earlierVersionCaseCount: 0,
    });
    expect([...(screen?.shown?.playerNames ?? [])]).toStrictEqual([[ansel, 'Ansel Varga']]);
    expect(screen?.shown?.countsBelowCases).toBe(8);
  });

  it('[SEN-46] counts the cases of the trend that rest on an earlier sheet version', async () => {
    const { db, ansel } = await trendDatabase();
    const marked = await db
      .select({ id: events.id })
      .from(events)
      .where(eq(events.playerId, ansel))
      .limit(2);
    await db
      .update(events)
      .set({ typeLinkMark: 'to_requalify' })
      .where(
        inArray(
          events.id,
          marked.map(({ id }) => id),
        ),
      );

    const screen = await trendScreen(db, MEDIA_STORM);

    expect(screen?.shown?.trend.earlierVersionCaseCount).toBe(2);
  });

  it('[SEN-46] [CL-SEN-30] counts the players whose profile of the type is incomplete, a withdrawn one included, by the coverage of that type alone', async () => {
    const { db } = await trendDatabase();
    await insertEventType(db, {
      id: BEREAVEMENT,
      name: 'Bereavement',
      createdAt: new Date(BEFORE_THE_MEDIA_STORM),
    });
    // Two answers were cut for the media storm, one of them of a player withdrawn since.
    await insertCoveredPlayer(db, 'p05', {
      planned: { media: PLANNED_END, bereavement: CUT_END },
      covered: { media: CUT_END, bereavement: CUT_END },
    });
    const withdrawn = await insertCoveredPlayer(db, 'p04', {
      planned: { media: PLANNED_END, bereavement: CUT_END },
      covered: { media: CUT_END, bereavement: CUT_END },
    });
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, withdrawn));
    // One was cut for the other type only, one import left the media storm uncovered, and one
    // player whose media storms were cut has a profile of the other type alone.
    await insertCoveredPlayer(db, 'p02', {
      planned: { media: PLANNED_END, bereavement: PLANNED_END },
      covered: { media: PLANNED_END, bereavement: CUT_END },
    });
    await insertCoveredPlayer(db, 'p06', {
      planned: { media: PLANNED_END, bereavement: PLANNED_END },
      covered: { bereavement: PLANNED_END },
    });
    await insertCoveredPlayer(db, 'p07', {
      planned: { media: PLANNED_END },
      covered: { media: CUT_END },
      eventTypeId: BEREAVEMENT,
    });

    const screen = await trendScreen(db, MEDIA_STORM);

    expect(screen?.shown?.incompleteProfileCount).toBe(2);
    expect(screen?.shown?.playerNames.size).toBe(5);
  });

  it('[SEN-46] counts no incomplete profile while every coverage is complete', async () => {
    const { db } = await trendDatabase();

    const screen = await trendScreen(db, MEDIA_STORM);

    expect(screen?.shown?.incompleteProfileCount).toBe(0);
  });

  it('[SEN-46] [CL-SEN-30] gives no count, and reads no coverage, for a calendar-derived type and for a withdrawn one', async () => {
    const { db, ansel } = await trendDatabase();
    await insertCalendarType(db);
    await insertProfile(db, { playerId: ansel, eventTypeId: BIRTHDAY });
    await insertTrend(db, { eventTypeId: BIRTHDAY });
    await db
      .update(eventTypes)
      .set({
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Not followed any more.',
      })
      .where(eq(eventTypes.id, MEDIA_STORM));

    const birthday = await trendScreen(db, BIRTHDAY);
    const withdrawn = await trendScreen(db, MEDIA_STORM);

    expect(birthday?.shown?.incompleteProfileCount).toBeNull();
    expect(withdrawn?.shown?.incompleteProfileCount).toBeNull();
    expect(withdrawn?.shown?.trend.notices).toContain('archived');
    // A call holds the database, which a failed assertion would write out whole: compare the
    // identifiers alone.
    expect(
      [coverage, plannedEnds].flatMap((read) => vi.mocked(read).mock.calls.map(([, id]) => id)),
    ).toStrictEqual([]);
  });

  it('[SEN-46] sends the same number of statements more for each player with a profile, and none more for a case', async () => {
    const { db } = await trendDatabase();
    const complete = { planned: { media: PLANNED_END }, covered: { media: PLANNED_END } };
    const one = await statementsOf(db);
    const second = await insertCoveredPlayer(db, 'p05', complete);
    const two = await statementsOf(db);
    await insertDetectedTrackedCase(db, { playerId: second });
    const twoWithACase = await statementsOf(db);
    await insertCoveredPlayer(db, 'p04', complete);
    const three = await statementsOf(db);

    expect([two - one, twoWithACase - two, three - two]).toStrictEqual([
      STATEMENTS_PER_PLAYER,
      0,
      STATEMENTS_PER_PLAYER,
    ]);
  });

  it('[SEN-19] [CL-IHM-19] gives a type without a trend alone, and nothing for an unknown type', async () => {
    const { db } = await trendDatabase();
    await insertEventType(db, { id: BEREAVEMENT, name: 'Bereavement' });

    const screens = [await trendScreen(db, BEREAVEMENT), await trendScreen(db, 'no-such-type')];

    expect(screens).toMatchObject([{ type: { id: BEREAVEMENT }, shown: null }, null]);
  });
});

describe('namesOfPlayers', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-40] reads once the name of each player that the profiles leave out, and leaves out an unknown one', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await insertPlayer(database.db, { source: 'p05' });
    const ilias = leaguePlayerId('p05');
    const ansel = leaguePlayerId('p01');
    const unknown = '0b6f3c1e-2d4a-4e5f-9a8b-7c6d5e4f3a2b';

    const names = await namesOfPlayers(database.db, new Map([[ansel, 'Ansel Varga']]), [
      ilias,
      ansel,
      ilias,
      unknown,
    ]);

    expect([...names]).toStrictEqual([
      [ansel, 'Ansel Varga'],
      [ilias, 'Ilias Brenner'],
    ]);
    expect(vi.mocked(getPlayer).mock.calls.map(([, id]) => id)).toStrictEqual([ilias, unknown]);
  });
});

describe('the context of the screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it("[CL-IHM-04] gives the owner's zone, in which the screen writes its dates, and states it", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db: database.db });
    await setOwnerParam(database.db, 'display.timeZone', 'Asia/Tokyo');

    const { db, zone } = await screenContext();

    expect(zone).toBe('Asia/Tokyo');
    expect(db).toBe(database.db);
    await expect(trendZoneStatement()).resolves.toBe('Times in Tokyo time');
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(trendZoneStatement()).rejects.toThrow(
      'The general trend cannot reach the database: database-not-configured.',
    );
  });
});
