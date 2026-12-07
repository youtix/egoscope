import { eq } from 'drizzle-orm';
import fc from 'fast-check';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, games, teamSourceRefs } from '@/lib/db';
import { setParam } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCollectionRun,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { nextDueAt, orderQueue, queue } from './queue';
import { recordStop } from './queue-incident';

import type { ClassificationQueue, QueueEntryKind, QueueItem } from './queue';
import type { Database } from '@/lib/db';
import type { QuotaIncidentCause } from '@/lib/incidents';
import type { ProviderName } from '@/lib/language-model';
import type { OverridableKey, ParamChange } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
const QUARTER_HOUR_MS = 900_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 15, 19));
const hoursFromNow = (hours: number): EpochMs => toEpochMs(NOW + hours * HOUR_MS);
// Workers AI's day ends at 00:00 UTC (CL-TRV-12).
const NEXT_UTC_DAY = toEpochMs(Date.UTC(2026, 10, 16));
// The invented league's next round: teams 1 and 5 meet at a time to be determined, deemed
// 00:00 US Eastern on 16 November, ten hours on (CL-STA-14); teams 2 and 3 tip off at 19:30.
const LATE_GAME = '2026-27:r10:h3';
const FIRST = leaguePlayerId('p01');
const SECOND = leaguePlayerId('p02');
const THIRD = leaguePlayerId('p04');
const PAUSED = leaguePlayerId('p07');
const WITHOUT_TEAM = leaguePlayerId('p06');
const BOTH: readonly ProviderName[] = ['workersAi', 'groq'];
const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
// The wake plan a pass left: only the purge is due, an hour later.
const PLAN = {
  computedAt: NOW,
  entries: [{ task: 'purge', dueAt: hoursFromNow(1) }],
  probes: [],
} as const;

/** A pending part of an article: its player, how and when it entered the queue, and its failure mark. */
type PartSeed = Readonly<{
  playerId: string;
  kind?: QueueEntryKind;
  queuedAt?: EpochMs;
  failedAt?: EpochMs;
}>;

/** Writes an article retained at `retained` and first collected at `collected`, and a pending part for each seed. */
async function queued(
  db: Database,
  article: Readonly<{ pressSourceId: number; retained: EpochMs; collected?: EpochMs }>,
  parts: readonly PartSeed[],
): Promise<Readonly<{ id: number; partIds: readonly number[] }>> {
  const collected = article.collected ?? article.retained;
  const { id } = await insertArticle(db, {
    pressSourceId: article.pressSourceId,
    overrides: {
      retainedPublishedAt: new Date(article.retained),
      firstCollectedAt: new Date(collected),
      processingStatus: 'awaiting_classification',
    },
  });
  const partIds: number[] = [];
  for (const part of parts) {
    const row = await insertArticlePart(db, {
      articleId: id,
      playerId: part.playerId,
      overrides: {
        queueEntryKind: part.kind ?? 'first_classification',
        queuedAt: new Date(part.queuedAt ?? collected),
        classificationFailedAt: part.failedAt === undefined ? null : new Date(part.failedAt),
      },
    });
    partIds.push(row.id);
  }
  return { id, partIds };
}

const idsOf = (list: ClassificationQueue['eligible']): readonly number[] =>
  list.map((item) => item.articleId);

/** The team of the league whose source identifier is `ref`. */
async function teamIdOf(db: Database, ref: string): Promise<number> {
  const [row] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  if (row === undefined) {
    throw new Error(`The league has no team ${ref}.`);
  }
  return row.id;
}

/** Saves the owner's value of a parameter over its version `expectedVersion`. */
async function save<K extends OverridableKey>(db: Database, change: ParamChange<K>): Promise<void> {
  const saved = await db.transaction(async (tx) => setParam(tx, change));
  if (!saved.ok) {
    throw new Error(`The parameter ${change.key} was not saved.`);
  }
}

/** A run of `taskKey` that ended at `finishedAt`. */
async function runEnded(
  db: Database,
  taskKey: 'detection' | 'classification-resume' | 'news-collection',
  finishedAt: EpochMs | null,
): Promise<void> {
  await insertCollectionRun(db, {
    overrides: {
      taskKey,
      finishedAt: finishedAt === null ? null : new Date(finishedAt),
      result: finishedAt === null ? null : 'succeeded',
    },
  });
}

/** A refusal for quota of the provider, with the delay it asks for or none. */
async function refuse(db: Database, service: ProviderName, retryAfterMs: number | null) {
  const resets = { requestsResetAt: null, tokensResetAt: null };
  const call = { httpRequests: 1, tokens: 0, neurons: 0, ...resets };
  const refused = { ok: false as const, error: { kind: 'quota_refused', retryAfterMs }, call };
  await withQuota(db, { service, estimate: {}, priority: false }, async () => {
    await Promise.resolve();
    return refused;
  });
}

/** Records that a run stopped for `cause`, in a transaction of its own. */
async function stop(db: Database, cause: QuotaIncidentCause): Promise<void> {
  await db.transaction(async (tx) => recordStop(tx, cause));
}

// --- The order, over a queue built in memory ----------------------------------------------

const PLAYERS = ['player-a', 'player-b', 'player-c', 'player-d'] as const;
const KINDS: readonly QueueEntryKind[] = [
  'first_classification',
  'automatic_reclassification',
  'owner_request',
];
const step = (quarters: number): EpochMs => toEpochMs(NOW + quarters * QUARTER_HOUR_MS);

/** An item of the queue at whole quarter hours, so that groups, keys and tie-breaks often meet. */
const itemArb: fc.Arbitrary<QueueItem> = fc
  .record({
    articleId: fc.integer({ min: 1, max: 1000 }),
    playerIds: fc.uniqueArray(fc.constantFrom(...PLAYERS), { minLength: 1, maxLength: 3 }),
    entryKind: fc.constantFrom(...KINDS),
    queued: fc.integer({ min: -8, max: 0 }),
    retained: fc.integer({ min: -8, max: 0 }),
    lag: fc.integer({ min: 0, max: 2 }),
  })
  .map(({ articleId, playerIds, entryKind, queued: entered, retained, lag }) => ({
    articleId,
    partIds: playerIds.map((_, index) => articleId * PLAYERS.length + index),
    playerIds,
    entryKind,
    queuedAt: step(entered),
    retainedPublishedAt: step(retained),
    firstCollectedAt: step(retained + lag),
  }));
const queuesArb = fc
  .uniqueArray(itemArb, { selector: (item) => item.articleId, maxLength: 12 })
  .chain((items) =>
    fc.tuple(fc.constant(items), fc.shuffledSubarray(items, { minLength: items.length })),
  );
const startsArb = fc
  .array(fc.tuple(fc.constantFrom(...PLAYERS), fc.integer({ min: 0, max: 8 })), { maxLength: 4 })
  .map(
    (entries) =>
      new Map(entries.map(([player, quarters]): [string, EpochMs] => [player, step(quarters)])),
  );

/** The place DET-09 and CL-DET-13 give an item: its group, its key in the group, then the tie-breaks. */
function placeOf(
  item: QueueItem,
  starts: ReadonlyMap<string, EpochMs>,
  horizonEnd: EpochMs,
): readonly number[] {
  const ties = [item.retainedPublishedAt, item.firstCollectedAt, item.articleId];
  if (item.entryKind === 'owner_request') {
    return [0, 0 - item.queuedAt, ...ties];
  }
  if (item.entryKind === 'automatic_reclassification') {
    return [1, item.queuedAt, ...ties];
  }
  const soon = item.playerIds
    .map((playerId) => starts.get(playerId) ?? Infinity)
    .filter((start) => start <= horizonEnd);
  return soon.length > 0 ? [2, Math.min(...soon), ...ties] : [3, item.retainedPublishedAt, ...ties];
}

/** Whether each place comes strictly before the next, comparing their values in order. */
function isStrictlyAscending(places: readonly (readonly number[])[]): boolean {
  return places.slice(1).every((place, index) => {
    const previous = places[index] ?? place;
    const at = previous.findIndex((value, position) => value !== place[position]);
    return at !== -1 && (previous[at] ?? 0) < (place[at] ?? 0);
  });
}

const byNumber = (left: number, right: number): number => left - right;

/** A first classification of player-a's article, retained and collected at the quarter hours given. */
const item = (articleId: number, retained: number, collected: number): QueueItem => ({
  articleId,
  partIds: [articleId],
  playerIds: ['player-a'],
  entryKind: 'first_classification',
  queuedAt: step(0),
  retainedPublishedAt: step(retained),
  firstCollectedAt: step(collected),
});

/** The queue and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_classification_queue');
  return { queue: await import('./queue'), wakePlan: await import('@/lib/wake-plan') };
}

describe('orderQueue', () => {
  it('[DET-09] [CL-DET-13] breaks a tie by the older retained instant, then the older first collection, then the lower article', () => {
    const items = [item(7, 0, 2), item(5, 0, 2), item(9, 0, 1), item(3, -1, 4)];
    const ordered = orderQueue(items, new Map(), step(0));

    expect(idsOf(ordered)).toStrictEqual([3, 9, 5, 7]);
  });

  it('[DET-09] [H-DET-05] counts a game that starts at the end of the horizon as within it, and one a moment later as outside', () => {
    const items = [{ ...item(1, -4, -4), playerIds: ['player-b'] }, item(2, 0, 0)];
    const starts = new Map([['player-a', step(8)]]);
    const atTheEnd = orderQueue(items, starts, step(8));
    const justBefore = orderQueue(items, starts, toEpochMs(step(8) - 1));

    expect(idsOf(atTheEnd)).toStrictEqual([2, 1]);
    expect(idsOf(justBefore)).toStrictEqual([1, 2]);
  });

  it('[DET-09] [CL-DET-13] puts every queue in the order of its groups, their keys and the tie-breaks, whatever order it came in', () => {
    fc.assert(
      fc.property(
        queuesArb,
        startsArb,
        fc.integer({ min: 0, max: 8 }),
        ([items, shuffled], starts, horizon) => {
          const horizonEnd = step(horizon);
          const ordered = orderQueue(items, starts, horizonEnd);

          expect(idsOf(ordered).toSorted(byNumber)).toStrictEqual(idsOf(items).toSorted(byNumber));
          expect(
            isStrictlyAscending(ordered.map((each) => placeOf(each, starts, horizonEnd))),
          ).toBe(true);
          expect(orderQueue(shuffled, starts, horizonEnd)).toStrictEqual(ordered);
        },
      ),
    );
  });
});

describe('the classification queue of the league', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let seasonGames: ReadonlyMap<string, number>;
  const article = (retainedHours: number) => ({
    pressSourceId,
    retained: hoursFromNow(retainedHours),
  });

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertLeagueSeason(db, '2025-26');
    seasonGames = await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db, {
      source: 'p01',
      overrides: { currentTeamId: await teamIdOf(db, '1') },
    });
    await insertPlayer(db, {
      source: 'p02',
      overrides: { currentTeamId: await teamIdOf(db, '3') },
    });
    await insertPlayer(db, {
      source: 'p04',
      overrides: { currentTeamId: await teamIdOf(db, '5') },
    });
    await insertPlayer(db, {
      source: 'p07',
      overrides: { currentTeamId: await teamIdOf(db, '5'), status: 'paused' },
    });
    await insertPlayer(db, { source: 'p06' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-09] [CA-DET-07] classifies first the article on a player who plays in ten hours, before an older one on a player who plays in five days', async () => {
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(hoursFromNow(120)) })
      .where(eq(games.id, seasonGames.get(LATE_GAME) ?? 0));
    const older = await queued(db, article(-30), [{ playerId: SECOND }]);
    const newer = await queued(db, article(-1), [{ playerId: FIRST }]);
    const { eligible } = await queue(db);

    expect(idsOf(eligible)).toStrictEqual([newer.id, older.id]);
  });

  it("[DET-09] [CL-DET-13] lists the owner's requests, newest first, the reclassifications, oldest first, the games within the horizon, earliest first, then the rest, oldest first", async () => {
    const recent = await queued(db, article(-2), [{ playerId: WITHOUT_TEAM }]);
    const old = await queued(db, article(-40), [{ playerId: WITHOUT_TEAM }]);
    const evening = await queued(db, article(-50), [{ playerId: SECOND }]);
    const earliest = await queued(db, article(-3), [{ playerId: SECOND }, { playerId: THIRD }]);
    const reclassified = await queued(db, article(-4), [
      { playerId: WITHOUT_TEAM, kind: 'automatic_reclassification', queuedAt: hoursFromNow(-6) },
    ]);
    const lateReclassified = await queued(db, article(-60), [
      { playerId: FIRST, kind: 'automatic_reclassification', queuedAt: hoursFromNow(-1) },
    ]);
    const requested = await queued(db, article(-5), [
      { playerId: SECOND, kind: 'owner_request', queuedAt: hoursFromNow(-3) },
    ]);
    const lastRequested = await queued(db, article(-70), [
      { playerId: FIRST },
      { playerId: WITHOUT_TEAM, kind: 'owner_request', queuedAt: hoursFromNow(-0.5) },
    ]);
    const { eligible } = await queue(db);

    expect(idsOf(eligible)).toStrictEqual([
      lastRequested.id,
      requested.id,
      reclassified.id,
      lateReclassified.id,
      earliest.id,
      evening.id,
      old.id,
      recent.id,
    ]);
  });

  it('[DET-09] [H-DET-05] follows the priority horizon of the parameters, its end included', async () => {
    const older = await queued(db, article(-2), [{ playerId: SECOND }]);
    const newer = await queued(db, article(-1), [{ playerId: FIRST }]);
    await save(db, { key: 'detection.priorityHorizonHours', value: 10, expectedVersion: 0 });
    const atTheEnd = await queue(db);
    await save(db, { key: 'detection.priorityHorizonHours', value: 9, expectedVersion: 1 });
    const pastTheEnd = await queue(db);

    expect(idsOf(atTheEnd.eligible)).toStrictEqual([newer.id, older.id]);
    expect(idsOf(pastTheEnd.eligible)).toStrictEqual([older.id, newer.id]);
  });

  it('[DET-09] [STA-26] gives no priority to a paused player nor to one whose next game is unknown', async () => {
    const paused = await queued(db, article(-1), [{ playerId: PAUSED }]);
    const unknown = await queued(db, article(-2), [{ playerId: WITHOUT_TEAM }]);
    const soon = await queued(db, article(-0.5), [{ playerId: SECOND }]);
    const { eligible } = await queue(db);

    expect(idsOf(eligible)).toStrictEqual([soon.id, unknown.id, paused.id]);
  });
});

describe('the classification queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  const article = (retainedHours: number) => ({
    pressSourceId,
    retained: hoursFromNow(retainedHours),
  });

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    await insertPlayer(db, { source: 'p04' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-09] [DET-22] lists apart the items holding a failed part, with their latest mark, and never as eligible', async () => {
    const mixed = await queued(db, article(-3), [
      { playerId: FIRST, failedAt: hoursFromNow(-2) },
      { playerId: SECOND },
      { playerId: THIRD, failedAt: hoursFromNow(-1) },
    ]);
    const failedOnly = await queued(db, article(-5), [
      { playerId: FIRST, failedAt: hoursFromNow(-4) },
    ]);
    const instants = (hours: number) => ({
      queuedAt: hoursFromNow(hours),
      retainedPublishedAt: hoursFromNow(hours),
      firstCollectedAt: hoursFromNow(hours),
    });

    await expect(queue(db)).resolves.toStrictEqual({
      eligible: [
        {
          articleId: mixed.id,
          partIds: [mixed.partIds[1]],
          playerIds: [SECOND],
          entryKind: 'first_classification',
          ...instants(-3),
        },
      ],
      failed: [
        {
          articleId: failedOnly.id,
          partIds: failedOnly.partIds,
          playerIds: [FIRST],
          entryKind: 'first_classification',
          ...instants(-5),
          failedAt: hoursFromNow(-4),
        },
        {
          articleId: mixed.id,
          partIds: [mixed.partIds[0], mixed.partIds[2]],
          playerIds: [FIRST, THIRD],
          entryKind: 'first_classification',
          ...instants(-3),
          failedAt: hoursFromNow(-1),
        },
      ],
    });
  });

  it("[DET-09] [CL-DET-13] gives an item its pending parts alone, entered at the owner's latest request, or at its oldest reclassification", async () => {
    const parts = (kind: QueueEntryKind, hours: readonly number[]): readonly PartSeed[] =>
      hours.map((each, index) => ({
        playerId: index === 0 ? FIRST : SECOND,
        kind,
        queuedAt: hoursFromNow(each),
      }));
    const twice = await queued(db, article(-6), parts('owner_request', [-3, -1]));
    const notPending = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
    await insertArticlePart(db, { articleId: twice.id, playerId: THIRD, overrides: notPending });
    const once = await queued(db, article(-6), parts('owner_request', [-2]));
    const retriggered = await queued(
      db,
      article(-7),
      parts('automatic_reclassification', [-4, -1]),
    );
    const triggered = await queued(db, article(-7), parts('automatic_reclassification', [-3]));

    const { eligible } = await queue(db);

    expect(eligible.map((each) => [each.articleId, each.partIds, each.queuedAt])).toStrictEqual([
      [twice.id, twice.partIds, hoursFromNow(-1)],
      [once.id, once.partIds, hoursFromNow(-2)],
      [retriggered.id, retriggered.partIds, hoursFromNow(-4)],
      [triggered.id, triggered.partIds, hoursFromNow(-3)],
    ]);
  });

  it('[DET-10] is never due while no item is eligible, failed items aside', async () => {
    const none = await nextDueAt(db, BOTH);
    await queued(db, article(-1), [{ playerId: FIRST, failedAt: hoursFromNow(-0.5) }]);

    expect(none).toBeNull();
    await expect(nextDueAt(db, BOTH)).resolves.toBeNull();
  });

  it('[DET-10] [CL-DET-04] is due at once while no run of detection or classification-resume has ended', async () => {
    await queued(db, article(-1), [{ playerId: FIRST }]);
    await runEnded(db, 'news-collection', hoursFromNow(-1));
    await runEnded(db, 'detection', null);

    await expect(nextDueAt(db, BOTH)).resolves.toBe(NOW);
  });

  it('[DET-10] [H-DET-05] is due the resume interval after the end of the last run of detection or classification-resume', async () => {
    await queued(db, article(-1), [{ playerId: FIRST }]);
    await runEnded(db, 'detection', hoursFromNow(-5));
    await runEnded(db, 'classification-resume', hoursFromNow(-1));
    await runEnded(db, 'news-collection', NOW);
    const byDefault = await nextDueAt(db, BOTH);
    await save(db, { key: 'detection.queueResumeIntervalHours', value: 2, expectedVersion: 0 });

    expect(byDefault).toBe(hoursFromNow(5));
    await expect(nextDueAt(db, BOTH)).resolves.toBe(hoursFromNow(1));
  });

  it("[DET-10] [CL-DET-04] [CL-TRV-12] is due when Workers AI's day renews at 00:00 UTC, if that comes before the interval ends", async () => {
    await queued(db, article(-1), [{ playerId: FIRST }]);
    await stop(db, 'limit_reached');
    await refuse(db, 'workersAi', null);
    await runEnded(db, 'detection', hoursFromNow(-5.5));
    const intervalFirst = await nextDueAt(db, ['workersAi']);
    await runEnded(db, 'classification-resume', NOW);

    expect(intervalFirst).toBe(hoursFromNow(0.5));
    await expect(nextDueAt(db, ['workersAi'])).resolves.toBe(NEXT_UTC_DAY);
  });

  it("[DET-10] [CL-DET-04] [CL-TRV-12] is due at the delay that Groq's refusal asks for, the earliest reset of the chain's providers only", async () => {
    await queued(db, article(-1), [{ playerId: FIRST }]);
    await stop(db, 'refused_before_limit');
    await refuse(db, 'groq', 30 * 60_000);
    await refuse(db, 'workersAi', null);
    await runEnded(db, 'detection', NOW);

    await expect(nextDueAt(db, ['groq'])).resolves.toBe(hoursFromNow(0.5));
    await expect(nextDueAt(db, ['workersAi'])).resolves.toBe(NEXT_UTC_DAY);
    await expect(nextDueAt(db, BOTH)).resolves.toBe(hoursFromNow(0.5));
    await expect(nextDueAt(db, [])).resolves.toBe(hoursFromNow(6));
  });

  it('[DET-10] [CL-DET-04] waits the interval alone while no incident is open, or while the service does not answer', async () => {
    await queued(db, article(-1), [{ playerId: FIRST }]);
    await refuse(db, 'workersAi', null);
    await runEnded(db, 'detection', NOW);
    const withoutIncident = await nextDueAt(db, BOTH);
    await stop(db, 'not_answering');
    const notAnswering = await nextDueAt(db, BOTH);
    await stop(db, 'limit_reached');

    expect([withoutIncident, notAnswering]).toStrictEqual([hoursFromNow(6), hoursFromNow(6)]);
    await expect(nextDueAt(db, ['workersAi'])).resolves.toBe(NEXT_UTC_DAY);
  });
});

describe('wakeQueue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let loaded: Awaited<ReturnType<typeof load>>;

  const entries = async () => {
    const reading = await loaded.wakePlan.readPlan(NOW);
    return reading.ok ? reading.plan.entries : reading.error;
  };

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(NOW)));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await loaded.wakePlan.writePlan(PLAN);
    await insertPlayer(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-10] wakes classification-resume when an item joins the queue outside a pass, and leaves the plan alone otherwise', async () => {
    await loaded.queue.wakeQueue(db, BOTH);
    const empty = await entries();
    const { id: source } = await insertPressSource(db);
    await queued(db, { pressSourceId: source, retained: hoursFromNow(-1) }, [{ playerId: FIRST }]);
    await loaded.queue.wakeQueue(db, BOTH);

    expect(empty).toStrictEqual(PLAN.entries);
    await expect(entries()).resolves.toStrictEqual([
      ...PLAN.entries,
      { task: 'classification-resume', dueAt: NOW },
    ]);
  });

  it('[DET-10] writes nothing inside a pass, which rewrites the plan at its end', async () => {
    const { id: source } = await insertPressSource(db);
    await queued(db, { pressSourceId: source, retained: hoursFromNow(-1) }, [{ playerId: FIRST }]);
    await loaded.wakePlan.duringPass(async () => loaded.queue.wakeQueue(db, BOTH));

    await expect(entries()).resolves.toStrictEqual(PLAN.entries);
  });
});
