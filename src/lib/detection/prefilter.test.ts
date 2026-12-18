import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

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

import { prefilterNew, reprefilterForPlayer, reprefilterForVariant } from './prefilter';

import type * as PrefilterModule from './prefilter';
import type { Database, Transaction } from '@/lib/db';
import type { OverridableKey, ParamChange } from '@/lib/params';
import type * as WakePlanModule from '@/lib/wake-plan';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// 9 December 2026 at 03:00 UTC: still 8 December in New York, the owner's zone.
const NOW = toEpochMs(Date.UTC(2026, 11, 9, 3));
const ZONE = 'America/New_York';
const TODAY = toIsoDate('2026-12-08');
const YESTERDAY = toIsoDate('2026-12-07');
const ago = (ms: number): Date => new Date(NOW - ms);
// The invented players: Ansel Varga, Dario Castell, Corwin Ashgrove, and p03, a second
// Dario Castell; Ilias Brenner and Teodor Quill, paused and withdrawn.
const VARGA = leaguePlayerId('p01');
const CASTELL = leaguePlayerId('p02');
const ASHGROVE = leaguePlayerId('p04');
const OTHER_CASTELL = leaguePlayerId('p03');
const PAUSED = leaguePlayerId('p05');
const WITHDRAWN = leaguePlayerId('p06');
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const CLOSED = {
  ...CLASSIFIED,
  status: 'closed',
  notRelevantReason: 'no_followed_player',
} as const;
const SEASON = { season: '2025-26', statsSource: 'sportsdataverse_espn' } as const;
const PLAN = {
  computedAt: NOW,
  entries: [{ task: 'purge', dueAt: toEpochMs(NOW + HOUR_MS) }],
  probes: [],
} as const;
const RUNTIME_CACHE_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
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

describe('prefilter', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  // The requests that the test sent, which must stay none: the prefilter calls no model.
  let requests: string[];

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

  async function variant(playerId: string, text: string, isAmbiguous = false): Promise<void> {
    await db.insert(playerNameVariants).values({
      playerId,
      kind: 'nickname',
      text,
      normalizedText: normalizeName(text),
      isAmbiguous,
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

  const forPlayer = async (playerId: string) =>
    db.transaction(async (tx) => reprefilterForPlayer(tx, playerId));

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    requests = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL): Promise<never> => {
      requests.push(new Request(input).url);
      await Promise.resolve();
      throw new Error('The test answers no request.');
    });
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

  it('[DET-01] [DET-06] [CA-DET-01] makes an article that cites no active player not relevant for no followed player, its clock at its first collection, with no model call', async () => {
    const nobody = await article('A quiet night around the league', { excerpt: 'Ansel sat out.' });

    await expect(prefilterNew(db)).resolves.toStrictEqual({
      ok: true,
      value: { articlesReceived: 1, articlesNotPrefilteredIn: 1 },
    });
    await expect(stateOf(nobody)).resolves.toStrictEqual({
      status: 'not_relevant',
      reasons: ['no_followed_player'],
      clock: ago(HOUR_MS),
    });
    expect({ parts: await partsOf(nobody), requests }).toStrictEqual({ parts: [], requests: [] });
    await expect(counts()).resolves.toStrictEqual({ exposure: [], kept: keptOn(0, 0) });
  });

  it('[DET-06] [DET-57] [CL-DET-14] [CL-COL-21] gives a cited article a pending part per recognized player, counts each once on its owner’s day and the article once for its source', async () => {
    const cited = await article('Ansel Varga outduels Dario Castell', {
      excerpt: 'Corwin Ashgrove watched from the bench.',
    });
    const quiet = await article('Nothing to report');

    await expect(prefilterNew(db)).resolves.toStrictEqual({
      ok: true,
      value: { articlesReceived: 2, articlesNotPrefilteredIn: 1 },
    });
    await expect(partsOf(cited)).resolves.toStrictEqual(
      [VARGA, CASTELL, ASHGROVE].map((playerId) => firstClassification(playerId)),
    );
    const quietState = await stateOf(quiet);
    expect([await stateOf(cited), quietState?.status]).toStrictEqual([
      { status: 'awaiting_classification', reasons: [], clock: null },
      'not_relevant',
    ]);
    await expect(counts()).resolves.toStrictEqual({
      exposure: [VARGA, CASTELL, ASHGROVE].map((playerId) => ({
        playerId,
        day: TODAY,
        articles: 1,
      })),
      kept: keptOn(0, 1),
    });
    expect(requests).toStrictEqual([]);
  });

  it('[CL-DET-01] gives the refusal of an article’s state as a value, the articles before it staying prefiltered', async () => {
    const first = await article('Ansel Varga scores', {
      retainedPublishedAt: ago(2 * HOUR_MS),
      firstCollectedAt: ago(2 * HOUR_MS),
    });
    // A part left classified with neither a reason nor a fact: a state with no reason to show.
    const broken = await article('Nothing to report');
    await insertArticlePart(db, { articleId: broken, playerId: CASTELL, overrides: CLASSIFIED });

    await expect(prefilterNew(db)).resolves.toStrictEqual({ ok: false, error: 'reason_missing' });
    const brokenState = await stateOf(broken);
    expect([await partsOf(first), brokenState?.status]).toStrictEqual([
      [firstClassification(VARGA)],
      'to_analyze',
    ]);
  });

  it('[DET-02] [CA-DET-04] [JOU-18] [CA-JOU-11] never recognizes a paused or withdrawn player, at the prefilter or at a re-prefilter', async () => {
    await insertPlayer(db, { source: 'p05', overrides: { status: 'paused' } });
    await insertPlayer(db, { source: 'p06', overrides: { status: 'withdrawn' } });
    const absent = await article('Ilias Brenner and Teodor Quill shine');
    const mixed = await article('Ilias Brenner and Ansel Varga shine');
    const earlier = await leftYesterday('Ilias Brenner again');

    await expect(prefilterNew(db)).resolves.toMatchObject({
      value: { articlesReceived: 2, articlesNotPrefilteredIn: 1 },
    });
    const again = [await forPlayer(PAUSED), await forPlayer(WITHDRAWN)];

    expect(again).toStrictEqual([QUEUED_NONE, QUEUED_NONE]);
    expect([await partsOf(absent), await partsOf(mixed), await partsOf(earlier)]).toStrictEqual([
      [],
      [firstClassification(VARGA)],
      [],
    ]);
    await expect(stateOf(absent)).resolves.toMatchObject({ status: 'not_relevant' });
  });

  it('[DET-02] [DET-07] searches a player that the owner adds while a run is under way in the articles it has yet to prefilter', async () => {
    const cited = await article('Ilias Brenner scores 30');
    // The owner adds the player of p05, then re-prefilters, once the run read its articles.
    const addBrenner = async () => {
      await insertPlayer(db, { source: 'p05' });
      return forPlayer(PAUSED);
    };
    let added: Promise<unknown> | undefined;
    const addedDuringRun = new Proxy(db, {
      get(target, property) {
        const member: unknown = Reflect.get(target, property, target);
        return property === 'transaction' && typeof member === 'function'
          ? async (...args: readonly unknown[]) => {
              added ??= addBrenner();
              await added;
              return Reflect.apply(member, target, args) as unknown;
            }
          : member;
      },
    });

    await expect(prefilterNew(addedDuringRun)).resolves.toStrictEqual({
      ok: true,
      value: { articlesReceived: 1, articlesNotPrefilteredIn: 0 },
    });
    expect([await added, await partsOf(cited)]).toStrictEqual([
      QUEUED_NONE,
      [firstClassification(PAUSED)],
    ]);
  });

  it('[DET-04] [CA-DET-03] [CA-DET-39] [CL-DET-29] recognizes both holders of a shared name unless the team of one singles him out, and a player by an ambiguous variant only with his team', async () => {
    await joinComets(CASTELL);
    await insertPlayer(db, { source: 'p03' });
    await variant(CASTELL, 'Dash', true);
    const shared = await article('Dario Castell scores 30');
    const singled = await article('Dario Castell scores 30 for the Comets');
    const ambiguous = await article('Dash scores 30');
    const clued = await article('Dash scores 30 for the Comets');

    await prefilterNew(db);

    const parts = await Promise.all(
      [shared, singled, ambiguous, clued].map(async (articleId) => partsOf(articleId)),
    );
    expect(parts).toMatchObject([
      [{ playerId: CASTELL }, { playerId: OTHER_CASTELL }],
      [{ playerId: CASTELL }],
      [],
      [{ playerId: CASTELL }],
    ]);
  });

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

    await expect(forPlayer(VARGA)).resolves.toStrictEqual({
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

    await expect(forPlayer(VARGA)).resolves.toStrictEqual({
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
});

describe('the wake of the queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let loaded: Readonly<{ prefilter: typeof PrefilterModule; wakePlan: typeof WakePlanModule }>;

  const entries = async () => {
    const reading = await loaded.wakePlan.readPlan(NOW);
    return reading.ok ? reading.plan.entries : reading.error;
  };

  /** Re-prefilters for the first player, which queues the kept article that cites him. */
  const queueOne = async () =>
    db.transaction(async (tx) => loaded.prefilter.reprefilterForPlayer(tx, VARGA));

  beforeEach(async () => {
    vi.stubGlobal(RUNTIME_CACHE_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(NOW)));
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_prefilter');
    loaded = {
      prefilter: await import('./prefilter'),
      wakePlan: await import('@/lib/wake-plan'),
    };
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertPlayer(db);
    ({ id: pressSourceId } = await insertPressSource(db));
    await insertArticle(db, {
      pressSourceId,
      overrides: {
        title: 'Ansel Varga, already prefiltered',
        processingStatus: 'not_relevant',
        notRelevantReasons: ['no_followed_player'],
        retentionClockStartedAt: new Date(NOW),
      },
    });
    await loaded.wakePlan.writePlan(PLAN);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-07] [CL-DET-14] [DET-10] pulls the wake plan when a re-prefilter queues a part, and leaves it alone when none joins', async () => {
    const queued = await queueOne();
    const woken = await entries();
    await loaded.wakePlan.writePlan(PLAN);
    const none = await db.transaction(async (tx) =>
      loaded.prefilter.reprefilterForVariant(tx, VARGA, 'Varga Ansel'),
    );

    expect([queued, none]).toStrictEqual([{ ok: true, value: { articlesQueued: 1 } }, QUEUED_NONE]);
    expect(woken).toStrictEqual([...PLAN.entries, { task: 'classification-resume', dueAt: NOW }]);
    await expect(entries()).resolves.toStrictEqual(PLAN.entries);
  });

  it('[DET-06] [DET-10] pulls the wake plan once a prefilter run queued a part, and not after a run that kept nothing', async () => {
    await queueOne();
    await loaded.wakePlan.writePlan(PLAN);
    await insertArticle(db, { pressSourceId, overrides: { title: 'Nothing to report' } });
    await loaded.prefilter.prefilterNew(db);
    const untouched = await entries();
    await insertArticle(db, { pressSourceId, overrides: { title: 'Ansel Varga again' } });
    await loaded.prefilter.prefilterNew(db);

    expect(untouched).toStrictEqual(PLAN.entries);
    await expect(entries()).resolves.toStrictEqual([
      ...PLAN.entries,
      { task: 'classification-resume', dueAt: NOW },
    ]);
  });
});
