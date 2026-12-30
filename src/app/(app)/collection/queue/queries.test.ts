import { strict as assert } from 'node:assert';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, teamSourceRefs } from '@/lib/db';
import { queue } from '@/lib/detection';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { FIRST_PAGE, namedArticles, PARAMS, readQueue, readQueueScreen } from './queries';

import type { QueueScreen, WaitingArticle } from './queries';
import type { Database, DatabaseResult } from '@/lib/db';
import type { QueueEntryKind } from '@/lib/detection';
import type { LeaguePlayer } from '@/lib/testing';
import type { EpochMs, TipOff } from '@/lib/time';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

const HOUR_MS = 3_600_000;
// Sunday 15 November 2026, 19:00 UTC, on the eve of the invented league's next round.
const NOW = toEpochMs(Date.UTC(2026, 10, 15, 19));
// 10 January 2028: no stored span tells its season.
const UNREAD_SEASON_DAY = toEpochMs(Date.UTC(2028, 0, 10, 17));
const hoursFromNow = (hours: number): EpochMs => toEpochMs(NOW + hours * HOUR_MS);
// Teams 1 and 5 meet at a time to be determined, deemed 00:00 US Eastern on 16 November;
// team 3 tips off at 19:30 US Eastern that day.
const TBD_GAME: TipOff = {
  scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 16, 5)),
  isStartTimeTbd: true,
};
const EVENING_GAME: TipOff = {
  scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 17, 0, 30)),
  isStartTimeTbd: false,
};
// The smallest page that `display.listPageSize` allows.
const PAGE_SIZE = 10;

// The invented players by their part in the tests.
const ANSEL = leaguePlayerId('p01');
const DARIO = leaguePlayerId('p02');
const CORWIN = leaguePlayerId('p04');
const TEODOR = leaguePlayerId('p06');

/** A part of an article: its player, how and when it entered the queue, and its failure mark. */
type PartSeed = Readonly<{
  playerId: string;
  kind?: QueueEntryKind;
  queuedAt?: EpochMs;
  failedAt?: EpochMs;
}>;

/** An article to write: what names it, when it was retained and collected, and its parts. */
type ArticleSeed = Readonly<{
  title: string;
  outletName?: string;
  retained: EpochMs;
  precision?: WaitingArticle['retainedPublishedAtPrecision'];
  parts: readonly PartSeed[];
}>;

/** A database of its own for the test, on a clock stopped at `at`, both put back when it ends. */
async function openDatabase(at: EpochMs = NOW): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(at)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** Writes an article awaiting classification with its pending parts; gives its identifier. */
async function waiting(db: Database, seed: ArticleSeed): Promise<number> {
  const source = await insertPressSource(db);
  const { id } = await insertArticle(db, {
    pressSourceId: source.id,
    overrides: {
      title: seed.title,
      titleKey: seed.title.toLowerCase(),
      outletName: seed.outletName ?? 'Harbor Hoops',
      retainedPublishedAt: new Date(seed.retained),
      retainedPublishedAtPrecision: seed.precision ?? 'exact',
      firstCollectedAt: new Date(seed.retained),
      processingStatus: 'awaiting_classification',
    },
  });
  for (const part of seed.parts) {
    await insertArticlePart(db, {
      articleId: id,
      playerId: part.playerId,
      overrides: {
        queueEntryKind: part.kind ?? 'first_classification',
        queuedAt: new Date(part.queuedAt ?? seed.retained),
        classificationFailedAt: part.failedAt === undefined ? null : new Date(part.failedAt),
      },
    });
  }
  return id;
}

/** Follows the invented player `source` on the team that the source names `teamRef`. */
async function followOnTeam(
  db: Database,
  source: LeaguePlayer,
  { teamRef, status = 'active' }: Readonly<{ teamRef: string; status?: 'active' | 'paused' }>,
): Promise<void> {
  const [team] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, teamRef));
  assert.ok(team);
  await insertPlayer(db, { source, overrides: { currentTeamId: team.id, status } });
}

/** The invented league's seasons, and three players of it on teams. */
async function playersOnTeams(db: Database): Promise<void> {
  await insertLeagueSeason(db, '2025-26');
  await insertLeagueSeason(db, '2026-27');
  await followOnTeam(db, 'p01', { teamRef: '1' });
  await followOnTeam(db, 'p02', { teamRef: '3' });
  await followOnTeam(db, 'p04', { teamRef: '5', status: 'paused' });
}

/** `count` first classifications of the player without a team, retained one hour apart; gives their identifiers, oldest first. */
async function firstClassifications(db: Database, count: number): Promise<readonly number[]> {
  const ids: number[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(
      await waiting(db, {
        title: `Practice report ${String(index)}`,
        retained: hoursFromNow(index - 40),
        parts: [{ playerId: TEODOR }],
      }),
    );
  }
  return ids;
}

/** The lines of a screen: each article with its failure mark and the identifiers of its players. */
const linesOf = (screen: QueueScreen) =>
  screen.articles.map(({ articleId, failedAt, players }) => [
    articleId,
    failedAt,
    players.map(({ id }) => id),
  ]);

/** The number of statements that `db` has run since the call. */
function statementCounter(db: Database): () => number {
  const client: unknown = Reflect.get(db, '$client');
  assert.ok(client instanceof PGlite);
  const query = vi.spyOn(client, 'query');
  onTestFinished(() => {
    query.mockRestore();
  });
  return () => query.mock.calls.length;
}

/** The statements that `read` runs on `db`. */
async function statementsOf(
  statements: () => number,
  read: () => Promise<unknown>,
): Promise<number> {
  const before = statements();
  await read();
  return statements() - before;
}

describe('readQueue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it("[DET-09] [CL-DET-13] [STA-26] gives a page in the queue's order, each article with what names it, its entry and its players with their next game", async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await playersOnTeams(db);
    await insertPlayer(db, { source: 'p06' });
    const first = await waiting(db, {
      title: 'A rookie signs a new deal',
      outletName: 'Lantern Sports',
      retained: hoursFromNow(-40),
      precision: 'none',
      parts: [{ playerId: TEODOR }],
    });
    const soon = await waiting(db, {
      title: 'Two guards miss practice',
      retained: hoursFromNow(-3),
      parts: [{ playerId: DARIO }, { playerId: CORWIN }],
    });
    const reclassified = await waiting(db, {
      title: 'A center returns to the lineup',
      retained: hoursFromNow(-4),
      precision: 'approximate',
      parts: [{ playerId: ANSEL, kind: 'automatic_reclassification', queuedAt: hoursFromNow(-2) }],
    });
    const requested = await waiting(db, {
      title: 'An injury update from the coach',
      retained: hoursFromNow(-70),
      parts: [{ playerId: CORWIN, kind: 'owner_request', queuedAt: hoursFromNow(-1) }],
    });

    const screen = await readQueue(db, {});

    const corwin = { id: CORWIN, displayName: 'Corwin Ashgrove', nextGame: TBD_GAME };
    const entry = { retainedPublishedAtPrecision: 'exact', failedAt: null } as const;
    expect(screen).toStrictEqual({
      zone: 'America/New_York',
      page: FIRST_PAGE,
      articles: [
        {
          ...entry,
          articleId: requested,
          title: 'An injury update from the coach',
          outletName: 'Harbor Hoops',
          retainedPublishedAt: hoursFromNow(-70),
          entryKind: 'owner_request',
          queuedAt: hoursFromNow(-1),
          players: [corwin],
        },
        {
          ...entry,
          articleId: reclassified,
          title: 'A center returns to the lineup',
          outletName: 'Harbor Hoops',
          retainedPublishedAt: hoursFromNow(-4),
          retainedPublishedAtPrecision: 'approximate',
          entryKind: 'automatic_reclassification',
          queuedAt: hoursFromNow(-2),
          players: [{ id: ANSEL, displayName: 'Ansel Varga', nextGame: TBD_GAME }],
        },
        {
          ...entry,
          articleId: soon,
          title: 'Two guards miss practice',
          outletName: 'Harbor Hoops',
          retainedPublishedAt: hoursFromNow(-3),
          entryKind: 'first_classification',
          queuedAt: hoursFromNow(-3),
          players: [{ id: DARIO, displayName: 'Dario Castell', nextGame: EVENING_GAME }, corwin],
        },
        {
          ...entry,
          articleId: first,
          title: 'A rookie signs a new deal',
          outletName: 'Lantern Sports',
          retainedPublishedAt: hoursFromNow(-40),
          retainedPublishedAtPrecision: 'none',
          entryKind: 'first_classification',
          queuedAt: hoursFromNow(-40),
          players: [{ id: TEODOR, displayName: 'Teodor Quill', nextGame: null }],
        },
      ],
      hasNextPage: false,
    });
  });

  it('[DET-22] [CL-DET-04] [IHM-18] puts the failed articles after the last eligible one, on a later page too, an article with both kinds of part in each with its own players', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    await insertPlayer(db, { source: 'p02' });
    await insertPlayer(db, { source: 'p06' });
    const plain = await firstClassifications(db, PAGE_SIZE);
    const both = await waiting(db, {
      title: 'A trade rumor grows',
      retained: hoursFromNow(-5),
      parts: [
        { playerId: TEODOR, kind: 'owner_request', queuedAt: hoursFromNow(-1) },
        { playerId: DARIO, failedAt: hoursFromNow(-2) },
      ],
    });
    const failedOnly = await waiting(db, {
      title: 'An old column',
      retained: hoursFromNow(-100),
      parts: [{ playerId: TEODOR, failedAt: hoursFromNow(-10) }],
    });

    const [one, two, three] = await Promise.all(
      [1, 2, 3].map(async (page) => readQueue(db, { [PARAMS.page]: String(page) })),
    );
    assert.ok(one && two && three);

    expect(linesOf(one)).toStrictEqual([
      [both, null, [TEODOR]],
      ...plain.slice(0, PAGE_SIZE - 1).map((id) => [id, null, [TEODOR]]),
    ]);
    expect(one.hasNextPage).toBe(true);
    expect(linesOf(two)).toStrictEqual([
      [plain.at(-1), null, [TEODOR]],
      [failedOnly, hoursFromNow(-10), [TEODOR]],
      [both, hoursFromNow(-2), [DARIO]],
    ]);
    expect([two.page, two.hasNextPage]).toStrictEqual([2, false]);
    expect(three).toStrictEqual({
      zone: 'Europe/Paris',
      page: 3,
      articles: [],
      hasNextPage: false,
    });
  });

  it('[IHM-18] shows the first page for an address that names none it can read', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    await insertPlayer(db, { source: 'p06' });
    const ids = await firstClassifications(db, PAGE_SIZE + 1);
    const unreadable = [undefined, '', 'two', '0', '-1', '1.5', ['2', '3']];

    for (const value of unreadable) {
      const screen = await readQueue(db, { [PARAMS.page]: value });

      expect(screen.page).toBe(FIRST_PAGE);
      expect(screen.articles.map(({ articleId }) => articleId)).toStrictEqual(
        ids.slice(0, PAGE_SIZE),
      );
    }
  });

  it('[IHM-18] says that no page follows one that holds the last article', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    await insertPlayer(db, { source: 'p06' });
    await firstClassifications(db, PAGE_SIZE);

    const screen = await readQueue(db, {});

    expect(screen.articles).toHaveLength(PAGE_SIZE);
    expect(screen.hasNextPage).toBe(false);
  });

  it('[STA-26] gives no next game while the schedule of the day is not read', async () => {
    const db = await openDatabase(UNREAD_SEASON_DAY);
    await playersOnTeams(db);
    await waiting(db, {
      title: 'A late season story',
      retained: hoursFromNow(-1),
      parts: [{ playerId: ANSEL }, { playerId: DARIO }],
    });

    const screen = await readQueue(db, {});

    expect(screen.articles.map(({ players }) => players)).toStrictEqual([
      [
        { id: ANSEL, displayName: 'Ansel Varga', nextGame: null },
        { id: DARIO, displayName: 'Dario Castell', nextGame: null },
      ],
    ]);
  });

  it('reads the names and next games of a page in as many queries for one article as for several', async () => {
    const db = await openDatabase();
    await playersOnTeams(db);
    await waiting(db, {
      title: 'One story',
      retained: hoursFromNow(-3),
      parts: [{ playerId: ANSEL }],
    });
    const statements = statementCounter(db);
    // `queue` itself reads one next game per active player: what the page adds to it is counted.
    const addedQueries = async () =>
      (await statementsOf(statements, async () => readQueue(db, {}))) -
      (await statementsOf(statements, async () => queue(db)));
    const forOne = await addedQueries();

    await waiting(db, {
      title: 'Another story',
      retained: hoursFromNow(-2),
      parts: [{ playerId: DARIO }, { playerId: CORWIN }],
    });
    await waiting(db, {
      title: 'A third story',
      retained: hoursFromNow(-1),
      parts: [{ playerId: ANSEL }, { playerId: DARIO }],
    });

    const screen = await readQueue(db, {});
    expect(screen.articles).toHaveLength(3);
    expect(forOne).toBeGreaterThan(0);
    expect(await addedQueries()).toBe(forOne);
  });
});

describe('namedArticles', () => {
  it('leaves out an article deleted since the queue was read, and a deleted player from an article', () => {
    const item = {
      partIds: [1, 2],
      entryKind: 'first_classification' as const,
      queuedAt: hoursFromNow(-1),
      retainedPublishedAt: hoursFromNow(-2),
      firstCollectedAt: hoursFromNow(-1),
      failedAt: null,
    };
    const items = [
      { ...item, articleId: 1, playerIds: [ANSEL, DARIO] },
      { ...item, articleId: 2, playerIds: [ANSEL] },
    ];
    const names = {
      title: 'A kept story',
      outletName: 'Harbor Hoops',
      retainedPublishedAtPrecision: 'exact' as const,
    };
    const dario = { id: DARIO, displayName: 'Dario Castell', nextGame: null };

    const lines = namedArticles(items, new Map([[1, names]]), new Map([[DARIO, dario]]));

    expect(lines).toStrictEqual([
      {
        ...names,
        articleId: 1,
        retainedPublishedAt: hoursFromNow(-2),
        entryKind: 'first_classification',
        queuedAt: hoursFromNow(-1),
        failedAt: null,
        players: [dario],
      },
    ]);
  });
});

describe('readQueueScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    harness.getDb.mockReset();
  });

  it("reads the queue of the address from the application's database", async () => {
    const db = await openDatabase();
    harness.getDb.mockResolvedValue({ ok: true, db });

    expect(await readQueueScreen({ [PARAMS.page]: '2' })).toStrictEqual({
      zone: 'Europe/Paris',
      page: 2,
      articles: [],
      hasNextPage: false,
    });
  });

  it('fails, for the error screen to show, on a server without a database', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(readQueueScreen({})).rejects.toThrow(
      'The server cannot read the classification queue: database-not-configured.',
    );
  });
});
