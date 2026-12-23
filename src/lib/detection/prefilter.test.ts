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

import { prefilterNew } from './prefilter';
import { reprefilterForPlayer } from './reprefilter';

import type * as PrefilterModule from './prefilter';
import type * as ReprefilterModule from './reprefilter';
import type { Database, Transaction } from '@/lib/db';
import type { OverridableKey, ParamChange } from '@/lib/params';
import type * as WakePlanModule from '@/lib/wake-plan';

const HOUR_MS = 3_600_000;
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

/** The prefilter counters of the source, yesterday then today. */
const keptOn = (yesterday: number, today: number) => [
  { day: YESTERDAY, kept: yesterday },
  { day: TODAY, kept: today },
];

/** The transaction `tx`, which tells `record` the name of the first of its methods that is called. */
function firstCallOf(tx: Transaction, record: (name: string) => void): Transaction {
  let isFirst = true;
  return new Proxy(tx, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== 'function') {
        return member;
      }
      return (...args: readonly unknown[]) => {
        if (isFirst) {
          isFirst = false;
          record(String(property));
        }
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

  it('[DET-57] [CL-DET-14] counts an article that the prefilter reads the day after its first collection on its first-collection day in the owner’s zone', async () => {
    // First collected on 7 December at 16:00 in New York, prefiltered on 8 December.
    const late = await article('Ansel Varga scores 30', {
      retainedPublishedAt: ago(30 * HOUR_MS),
      firstCollectedAt: ago(30 * HOUR_MS),
    });

    await prefilterNew(db);

    await expect(partsOf(late)).resolves.toStrictEqual([firstClassification(VARGA)]);
    await expect(counts()).resolves.toStrictEqual({
      exposure: [{ playerId: VARGA, day: YESTERDAY, articles: 1 }],
      kept: keptOn(1, 0),
    });
  });

  it('[CL-DET-01] gives the refusal of an article’s state as a value and stops there, the articles before it staying prefiltered and those after it to analyze', async () => {
    const first = await article('Ansel Varga scores', {
      retainedPublishedAt: ago(3 * HOUR_MS),
      firstCollectedAt: ago(3 * HOUR_MS),
    });
    // A part left classified with neither a reason nor a fact: a state with no reason to show.
    const broken = await article('Nothing to report', {
      retainedPublishedAt: ago(2 * HOUR_MS),
      firstCollectedAt: ago(2 * HOUR_MS),
    });
    await insertArticlePart(db, { articleId: broken, playerId: CASTELL, overrides: CLASSIFIED });
    const after = await article('Ansel Varga scores again');

    await expect(prefilterNew(db)).resolves.toStrictEqual({ ok: false, error: 'reason_missing' });
    const [brokenState, afterState] = [await stateOf(broken), await stateOf(after)];
    expect([
      await partsOf(first),
      brokenState?.status,
      await partsOf(after),
      afterState?.status,
    ]).toStrictEqual([[firstClassification(VARGA)], 'to_analyze', [], 'to_analyze']);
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

  const AUTOMATIC = 'automatic_reclassification';
  const FIRST = 'first_classification';
  // The owner adds the player of p05, then re-prefilters for him, just before the k-th of
  // the run's three transactions, one per article, or once the run ended (k = 4): either the
  // run searches him in an article that cites him, or the re-prefilter finds it prefiltered.
  // Each row, worked out by hand: the run's articles not prefiltered in, the articles that the
  // re-prefilter queues and the entry kinds of his parts on the first and the last article.
  const ADDED_AT = [
    { k: 1, when: 'before its first', notIn: 0, queued: 0, kinds: [FIRST, FIRST] },
    { k: 2, when: 'before its second', notIn: 1, queued: 1, kinds: [AUTOMATIC, FIRST] },
    { k: 3, when: 'before its third', notIn: 1, queued: 1, kinds: [AUTOMATIC, FIRST] },
    { k: 4, when: 'after its last', notIn: 2, queued: 2, kinds: [AUTOMATIC, AUTOMATIC] },
  ] as const;

  it.each(ADDED_AT)(
    '[DET-02] [DET-07] gives each article that cites a player exactly one part of his when the owner adds him $when transaction of a prefilter run',
    async ({ k, notIn, queued, kinds }) => {
      const first = await article('Ilias Brenner scores 30', {
        retainedPublishedAt: ago(3 * HOUR_MS),
        firstCollectedAt: ago(3 * HOUR_MS),
      });
      const middle = await article('Ansel Varga scores', {
        retainedPublishedAt: ago(2 * HOUR_MS),
        firstCollectedAt: ago(2 * HOUR_MS),
      });
      const last = await article('Ilias Brenner again');
      const addBrenner = async () => {
        await insertPlayer(db, { source: 'p05' });
        return forPlayer(PAUSED);
      };
      // The first method that each transaction of the run calls: the prefilter's lock.
      const firstCalls: string[] = [];
      const added: Promise<unknown>[] = [];
      const addedDuringRun = new Proxy(db, {
        get(target, property) {
          const member: unknown = Reflect.get(target, property, target);
          return property === 'transaction' && typeof member === 'function'
            ? async (body: (tx: Transaction) => Promise<unknown>) => {
                const index = firstCalls.length;
                firstCalls.push('none');
                if (firstCalls.length === k) {
                  added.push(addBrenner());
                }
                await Promise.all(added);
                return Reflect.apply(member, target, [
                  async (tx: Transaction) =>
                    body(
                      firstCallOf(tx, (name) => {
                        firstCalls[index] = name;
                      }),
                    ),
                ]) as unknown;
              }
            : member;
        },
      });

      const run = await prefilterNew(addedDuringRun);
      const again = await (added[0] ?? addBrenner());

      expect({
        run,
        again,
        parts: [await partsOf(first), await partsOf(middle), await partsOf(last)],
      }).toStrictEqual({
        run: {
          ok: true,
          value: { articlesReceived: 3, articlesNotPrefilteredIn: notIn },
        },
        again: { ok: true, value: { articlesQueued: queued } },
        parts: [
          [queuedPart(PAUSED, kinds[0])],
          [firstClassification(VARGA)],
          [queuedPart(PAUSED, kinds[1])],
        ],
      });
      await expect(counts()).resolves.toStrictEqual({
        exposure: [
          { playerId: VARGA, day: TODAY, articles: 1 },
          { playerId: PAUSED, day: TODAY, articles: 2 },
        ],
        kept: keptOn(0, 3),
      });
      expect(firstCalls).toStrictEqual(['execute', 'execute', 'execute']);
    },
  );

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
});

describe('the wake of the queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let loaded: Readonly<{
    prefilter: typeof PrefilterModule;
    reprefilter: typeof ReprefilterModule;
    wakePlan: typeof WakePlanModule;
  }>;

  const entries = async () => {
    const reading = await loaded.wakePlan.readPlan(NOW);
    return reading.ok ? reading.plan.entries : reading.error;
  };

  /** Re-prefilters for the first player, which queues the kept article that cites him. */
  const queueOne = async () =>
    db.transaction(async (tx) => loaded.reprefilter.reprefilterForPlayer(tx, VARGA));

  beforeEach(async () => {
    vi.stubGlobal(RUNTIME_CACHE_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(NOW)));
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_prefilter');
    loaded = {
      prefilter: await import('./prefilter'),
      reprefilter: await import('./reprefilter'),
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
      loaded.reprefilter.reprefilterForVariant(tx, VARGA, 'Varga Ansel'),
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

  it('[DET-06] [DET-10] [CL-DET-01] pulls the wake plan for the parts that a run queued before an article’s state refused it', async () => {
    await insertArticle(db, {
      pressSourceId,
      overrides: {
        title: 'Ansel Varga again',
        retainedPublishedAt: new Date(NOW - HOUR_MS),
        firstCollectedAt: new Date(NOW - HOUR_MS),
      },
    });
    // A part left classified with neither a reason nor a fact: a state with no reason to show.
    const { id: broken } = await insertArticle(db, {
      pressSourceId,
      overrides: { title: 'Nothing to report' },
    });
    await insertArticlePart(db, { articleId: broken, playerId: VARGA, overrides: CLASSIFIED });

    await expect(loaded.prefilter.prefilterNew(db)).resolves.toStrictEqual({
      ok: false,
      error: 'reason_missing',
    });
    await expect(entries()).resolves.toStrictEqual([
      ...PLAN.entries,
      { task: 'classification-resume', dueAt: NOW },
    ]);
  });
});
