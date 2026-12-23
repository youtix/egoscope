import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleParts,
  articles,
  createTestDatabase,
  exposureCounts,
  followedPlayers,
  playerNameVariants,
  pressSourceDailyCounts,
  seasons,
  teams,
  teamSeasons,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import { normalizeName } from '@/lib/players';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertDailyCount,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { prefilterNew } from './prefilter';
import { reprefilterForPlayer, reprefilterForVariant } from './reprefilter';

import type { Database, Transaction } from '@/lib/db';
import type { OverridableKey, ParamChange } from '@/lib/params';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// 9 December 2026 at 03:00 UTC: still 8 December in New York, the owner's zone.
const NOW = toEpochMs(Date.UTC(2026, 11, 9, 3));
const ZONE = 'America/New_York';
const TODAY = toIsoDate('2026-12-08');
const YESTERDAY = toIsoDate('2026-12-07');
const ago = (ms: number): Date => new Date(NOW - ms);
// The invented players: Ansel Varga, Dario Castell and Corwin Ashgrove.
const VARGA = leaguePlayerId('p01');
const CASTELL = leaguePlayerId('p02');
const ASHGROVE = leaguePlayerId('p04');
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const CLOSED = {
  ...CLASSIFIED,
  status: 'closed',
  notRelevantReason: 'no_followed_player',
} as const;
const SEASON = { season: '2025-26', statsSource: 'sportsdataverse_espn' } as const;
const QUEUED_NONE = { ok: true, value: { articlesQueued: 0 } };

/** A part as the prefilter queues it now, for `playerId`. */
const queuedPart = (playerId: string, queueEntryKind: string) => ({
  playerId,
  status: 'pending',
  queueEntryKind,
  queuedAt: new Date(NOW),
  recognizedBy: 'prefilter',
  recognizedAt: new Date(NOW),
  notRelevantReason: null,
  cycleAttempts: 0,
});
const firstClassification = (playerId: string) => queuedPart(playerId, 'first_classification');
const VARGA_RECLASSIFIED = queuedPart(VARGA, 'automatic_reclassification');

/** The prefilter counters of the source, yesterday then today. */
const keptOn = (yesterday: number, today: number) => [
  { day: YESTERDAY, kept: yesterday },
  { day: TODAY, kept: today },
];

/** `tx` as it is, with the name of each method called on it noted in `calls`, in order. */
function recordingCalls(tx: Transaction, calls: string[]): Transaction {
  return new Proxy(tx, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== 'function') {
        return member;
      }
      return (...args: readonly unknown[]) => {
        calls.push(String(property));
        return Reflect.apply(member, target, args) as unknown;
      };
    },
  });
}

describe('re-prefilter', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  async function save<K extends OverridableKey>(change: ParamChange<K>): Promise<void> {
    const saved = await db.transaction(async (tx) => setParam(tx, change));
    expect(saved.ok).toBe(true);
  }

  /** Writes an article first collected and retained an hour ago, to analyze unless told otherwise. */
  async function article(
    title: string,
    overrides: Partial<typeof articles.$inferInsert> = {},
  ): Promise<number> {
    const { id } = await insertArticle(db, {
      pressSourceId,
      overrides: {
        title,
        excerpt: null,
        retainedPublishedAt: ago(HOUR_MS),
        firstCollectedAt: ago(HOUR_MS),
        ...overrides,
      },
    });
    return id;
  }

  /** An article that the prefilter left not relevant yesterday, citing nobody it knew then. */
  const leftYesterday = async (
    title: string,
    overrides: Partial<typeof articles.$inferInsert> = {},
  ) =>
    article(title, {
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_followed_player'],
      retentionClockStartedAt: ago(30 * HOUR_MS),
      retainedPublishedAt: ago(30 * HOUR_MS),
      firstCollectedAt: ago(30 * HOUR_MS),
      ...overrides,
    });

  async function variant(playerId: string, text: string): Promise<void> {
    await db.insert(playerNameVariants).values({
      playerId,
      kind: 'nickname',
      text,
      normalizedText: normalizeName(text),
      isAmbiguous: false,
    });
  }

  /** Writes the Redstone Comets, a team of the current season, as the current team of `playerId`. */
  async function joinComets(playerId: string): Promise<void> {
    const team = { name: 'Comets', abbreviation: 'RSC' } as const;
    await db.insert(seasons).values(SEASON);
    const [row] = await db.insert(teams).values(team).returning();
    const teamId = row?.id ?? 0;
    await db
      .insert(teamSeasons)
      .values({ ...team, teamId, season: SEASON.season, location: 'Redstone' });
    await db
      .update(followedPlayers)
      .set({ currentTeamId: teamId })
      .where(eq(followedPlayers.id, playerId));
  }

  async function partsOf(articleId: number) {
    return db
      .select({
        playerId: articleParts.playerId,
        status: articleParts.status,
        queueEntryKind: articleParts.queueEntryKind,
        queuedAt: articleParts.queuedAt,
        recognizedBy: articleParts.recognizedBy,
        recognizedAt: articleParts.recognizedAt,
        notRelevantReason: articleParts.notRelevantReason,
        cycleAttempts: articleParts.cycleAttempts,
      })
      .from(articleParts)
      .where(eq(articleParts.articleId, articleId))
      .orderBy(asc(articleParts.playerId));
  }

  async function stateOf(articleId: number) {
    const [row] = await db
      .select({
        status: articles.processingStatus,
        reasons: articles.notRelevantReasons,
        clock: articles.retentionClockStartedAt,
      })
      .from(articles)
      .where(eq(articles.id, articleId));
    return row;
  }

  /** The exposure counts, and the prefilter counters of the source by day. */
  async function counts() {
    const exposure = await db
      .select({
        playerId: exposureCounts.playerId,
        day: exposureCounts.countedOn,
        articles: exposureCounts.articleCount,
      })
      .from(exposureCounts)
      .orderBy(asc(exposureCounts.playerId), asc(exposureCounts.countedOn));
    const kept = await db
      .select({
        day: pressSourceDailyCounts.collectedOn,
        kept: pressSourceDailyCounts.prefilterKept,
      })
      .from(pressSourceDailyCounts)
      .orderBy(asc(pressSourceDailyCounts.collectedOn));
    return { exposure, kept };
  }

  const forVarga = async () => db.transaction(async (tx) => reprefilterForPlayer(tx, VARGA));

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await save({ key: 'display.timeZone', value: ZONE, expectedVersion: 0 });
    for (const source of ['p01', 'p02', 'p04'] as const) {
      await insertPlayer(db, { source });
    }
    ({ id: pressSourceId } = await insertPressSource(db));
    for (const collectedOn of [YESTERDAY, TODAY]) {
      await insertDailyCount(db, { pressSourceId, collectedOn, overrides: { newArticles: 10 } });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-07] takes the prefilter’s lock before a re-prefilter reads any article or name, so that it re-reads the articles of a prefilter that holds the lock', async () => {
    await leftYesterday('Ansel Varga shines again');
    const calls: string[] = [];

    const queued = await db.transaction(async (tx) =>
      reprefilterForPlayer(recordingCalls(tx, calls), VARGA),
    );

    // The lock is the one raw statement before the reads: no module that it reads runs one.
    expect(queued).toStrictEqual({ ok: true, value: { articlesQueued: 1 } });
    expect([calls[0], calls.includes('select')]).toStrictEqual(['execute', true]);
  });

  it('[DET-07] [CA-DET-05] [CL-DET-14] re-prefilters for a new variant only the articles that cite it, queuing them for the player and stopping their clock', async () => {
    // Cited in its excerpt alone, which a re-prefilter reads too (DET-03).
    const nickname = await leftYesterday('A night to remember', { excerpt: 'Ash shines again.' });
    const fullName = await leftYesterday('Ansel Varga shines again');
    await variant(VARGA, 'Ash');

    const reprefiltered = await db.transaction(async (tx) =>
      reprefilterForVariant(tx, VARGA, 'Ash'),
    );

    expect(reprefiltered).toStrictEqual({ ok: true, value: { articlesQueued: 1 } });
    expect([await partsOf(nickname), await partsOf(fullName)]).toStrictEqual([
      [VARGA_RECLASSIFIED],
      [],
    ]);
    await expect(stateOf(nickname)).resolves.toStrictEqual({
      status: 'awaiting_classification',
      reasons: [],
      clock: null,
    });
    await expect(counts()).resolves.toStrictEqual({
      exposure: [{ playerId: VARGA, day: YESTERDAY, articles: 1 }],
      kept: keptOn(1, 0),
    });
  });

  it('[DET-07] re-reads only kept articles already prefiltered whose retained instant is within collection.maxArticleAgeDays, and none he has a live part of', async () => {
    await save({ key: 'collection.maxArticleAgeDays', value: 3, expectedVersion: 0 });
    const oldest = ago(3 * DAY_MS);
    // First collected on the owner's day, which is not yet that day in UTC: its count's day.
    const atLimit = await leftYesterday('Ansel Varga at the limit', {
      retainedPublishedAt: oldest,
      firstCollectedAt: ago(2 * HOUR_MS),
    });
    const tooOld = await leftYesterday('Ansel Varga too old', {
      retainedPublishedAt: new Date(oldest.getTime() - 1),
    });
    const toAnalyze = await article('Ansel Varga, still to analyze');
    const classified = await leftYesterday('Ansel Varga, classified');
    await insertArticlePart(db, { articleId: classified, playerId: VARGA, overrides: CLASSIFIED });

    await expect(forVarga()).resolves.toStrictEqual({
      ok: true,
      value: { articlesQueued: 1 },
    });
    expect([
      await partsOf(atLimit),
      await partsOf(tooOld),
      await partsOf(toAnalyze),
      await partsOf(classified),
    ]).toMatchObject([[VARGA_RECLASSIFIED], [], [], [{ status: 'classified' }]]);
    await expect(counts()).resolves.toMatchObject({
      exposure: [{ playerId: VARGA, day: TODAY, articles: 1 }],
    });
  });

  it('[DET-07] [DET-57] [CL-DET-14] [CL-DET-23] reopens a reactivated player’s closed part with no new count, and counts an article kept for another player in his exposure only', async () => {
    const closed = await leftYesterday('Ansel Varga, before his pause');
    await insertArticlePart(db, {
      articleId: closed,
      playerId: VARGA,
      overrides: { ...CLOSED, cycleAttempts: 1, recognizedAt: ago(30 * HOUR_MS) },
    });
    await insertArticlePart(db, { articleId: closed, playerId: CASTELL, overrides: CLOSED });
    // Kept by no prefilter: the owner gave it to another player.
    const rescued = await leftYesterday('Ansel Varga, rescued for another player');
    await insertArticlePart(db, {
      articleId: rescued,
      playerId: ASHGROVE,
      overrides: { ...CLASSIFIED, recognizedBy: 'owner' },
    });
    const keptForOther = await leftYesterday('Ansel Varga and Dario Castell');
    await insertArticlePart(db, {
      articleId: keptForOther,
      playerId: CASTELL,
      overrides: CLASSIFIED,
    });
    const counted = await article('Ansel Varga, prefiltered today');
    await prefilterNew(db);

    await expect(forVarga()).resolves.toStrictEqual({
      ok: true,
      value: { articlesQueued: 3 },
    });
    expect([
      await partsOf(closed),
      await partsOf(keptForOther),
      await partsOf(counted),
    ]).toMatchObject([
      [VARGA_RECLASSIFIED, { playerId: CASTELL, status: 'closed' }],
      [VARGA_RECLASSIFIED, { playerId: CASTELL, status: 'classified' }],
      [firstClassification(VARGA)],
    ]);
    await expect(stateOf(closed)).resolves.toMatchObject({ status: 'awaiting_classification' });
    await expect(counts()).resolves.toStrictEqual({
      exposure: [
        { playerId: VARGA, day: YESTERDAY, articles: 2 },
        { playerId: VARGA, day: TODAY, articles: 1 },
      ],
      kept: keptOn(1, 1),
    });
  });

  it('[DET-04] [DET-07] [CA-DET-39] [CL-DET-29] re-prefilters with the names of every active player, so that a variant shared with a player whose team the article names queues nothing', async () => {
    await joinComets(CASTELL);
    await variant(CASTELL, 'Dash');
    const theirs = await leftYesterday('Dash scores 30 for the Comets');
    await insertArticlePart(db, { articleId: theirs, playerId: CASTELL, overrides: CLASSIFIED });
    const shared = await leftYesterday('Dash scores 30');
    await insertArticlePart(db, { articleId: shared, playerId: CASTELL, overrides: CLASSIFIED });
    // The owner adds "Dash" to Ansel Varga too.
    await variant(VARGA, 'Dash');

    const again = [
      await db.transaction(async (tx) => reprefilterForVariant(tx, VARGA, 'Dash')),
      await forVarga(),
    ];

    expect(again).toStrictEqual([{ ok: true, value: { articlesQueued: 1 } }, QUEUED_NONE]);
    expect([await partsOf(theirs), await partsOf(shared)]).toMatchObject([
      [{ playerId: CASTELL, status: 'classified' }],
      [VARGA_RECLASSIFIED, { playerId: CASTELL, status: 'classified' }],
    ]);
  });

  it('[DET-07] [DET-57] [CL-DET-14] queues an article whose first-collection day has no daily count, counting its exposure on that day and leaving the source counters as they are', async () => {
    const uncounted = await leftYesterday('Ansel Varga, three days ago', {
      retainedPublishedAt: ago(3 * DAY_MS),
      firstCollectedAt: ago(3 * DAY_MS),
    });

    await expect(forVarga()).resolves.toStrictEqual({
      ok: true,
      value: { articlesQueued: 1 },
    });
    await expect(partsOf(uncounted)).resolves.toStrictEqual([VARGA_RECLASSIFIED]);
    await expect(counts()).resolves.toStrictEqual({
      exposure: [{ playerId: VARGA, day: toIsoDate('2026-12-05'), articles: 1 }],
      kept: keptOn(0, 0),
    });
  });
});
