import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articleParts,
  articles,
  backtestRequests,
  calendarDerivationRequests,
  createTestDatabase,
  fetchQueueItems,
  followedPlayers,
  journalEntries,
  mappingCandidates,
  playerNameVariants,
  playerStatusChanges,
  playerTeamChanges,
  serveTestDatabase,
  statsSourceMappings,
  transaction,
} from '@/lib/db';
import { storeDirectory, teams } from '@/lib/games';
import { err } from '@/lib/result';
import { createFakeStatsSource, statsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertUnmappedPlayer,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addPlayerIn } from './addition';

import type { Addition, AdditionRefusal, AdditionSaved } from './addition';
import type { Database } from '@/lib/db';
import type { reprefilterForPlayer as ReprefilterForPlayer } from '@/lib/detection';
import type { PlayerStatus } from '@/lib/players';
import type { DirectoryEntry, StatsSourceAccess } from '@/lib/stats-source';

// The source is the shared fake, which covers 2024-25 on, until a test says otherwise; the
// real re-prefilter is watched. Both doubles are hoisted, so that the addition loaded afresh
// under a lot switch imports them too.
const doubles = vi.hoisted(() => ({
  statsSource: vi.fn(),
  reprefilterForPlayer: vi.fn<typeof ReprefilterForPlayer>(),
}));
vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: doubles.statsSource,
}));
vi.mock(import('@/lib/detection'), async (importOriginal) => {
  const actual = await importOriginal();
  doubles.reprefilterForPlayer.mockImplementation(actual.reprefilterForPlayer);
  return { ...actual, reprefilterForPlayer: doubles.reprefilterForPlayer };
});

// Wednesday 25 November 2026, 10:30 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const CALL_WINDOW_MS = 60_000;
const SEASON = '2025-26';
const SEASON_NOT_COVERED = '2023-24';
const MAXIMUM = 30;
const AN_ID: unknown = expect.any(Number);
const YESTERDAY = new Date(AT - 86_400_000);
// The player added, an identity of the directory that nobody follows, and his team.
const IDENTITY = 'p04';
const NAME = 'Corwin Ashgrove';
const TEAM = 'Bison';
const VARIANTS = [
  { kind: 'spelling', text: 'Corwyn Ashgrove', isAmbiguous: false },
  { kind: 'nickname', text: 'Ash', isAmbiguous: true },
] as const;

/** The directory of 2025-26 as the fake source serves it. */
async function sourceDirectory(): Promise<readonly DirectoryEntry[]> {
  const outcome = await createFakeStatsSource().getSeasonPlayers(
    { deadline: toEpochMs(AT + CALL_WINDOW_MS), signal: new AbortController().signal },
    { season: SEASON, knownVersion: null },
  );
  if (!outcome.ok || outcome.value.kind !== 'read') {
    throw new Error('The fake source did not answer.');
  }
  return outcome.value.data;
}

/** Stores `entries` as the directory of `season`. */
async function store(db: Database, season: string, entries: readonly DirectoryEntry[]) {
  const stored = await db.transaction(async (tx) => storeDirectory(tx, { season, entries }));
  expect(stored.ok).toBe(true);
}

/**
 * A database of the test's own, served as the process database, which `transaction()`
 * opens, with the teams of 2025-26.
 */
async function servedDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  await insertLeagueSeason(database.db, SEASON);
  return database.db;
}

/** The same, with the directory of 2025-26 stored. */
async function withDirectory(): Promise<Database> {
  const db = await servedDatabase();
  await store(db, SEASON, await sourceDirectory());
  return db;
}

/** The addition of the invented player, in his team, under the identity `sourcePlayerRef`. */
async function additionOf(db: Database, sourcePlayerRef: string | null): Promise<Addition> {
  const known = await teams(db);
  const team = known.find(({ name }) => name === TEAM);
  return {
    displayName: NAME,
    teamId: team?.teamId ?? null,
    variants: VARIANTS,
    sourcePlayerRef,
  };
}

/** Saves `addition` as the action does, in a transaction that a refusal rolls back. */
const save = async (addition: Addition) => transaction(async (tx) => addPlayerIn(tx, addition));

/** Saves `addition`, which must be accepted. */
async function saved(addition: Addition): Promise<AdditionSaved> {
  const result = await save(addition);
  if (!result.ok) {
    throw new Error(`The addition was refused: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** The calendar derivations requested. */
const derivations = async (db: Database) =>
  db
    .select({
      kind: calendarDerivationRequests.kind,
      playerId: calendarDerivationRequests.playerId,
      eventTypeId: calendarDerivationRequests.eventTypeId,
      cause: calendarDerivationRequests.cause,
    })
    .from(calendarDerivationRequests)
    .orderBy(asc(calendarDerivationRequests.id));

/** The reads queued for the statistics source. */
const queued = async (db: Database) =>
  db
    .select({ kind: fetchQueueItems.kind, season: fetchQueueItems.season })
    .from(fetchQueueItems)
    .orderBy(asc(fetchQueueItems.id));

/** The player's mapping to the source. */
const mapping = async (db: Database, playerId: string) =>
  db
    .select({
      status: statsSourceMappings.status,
      sourcePlayerRef: statsSourceMappings.sourcePlayerRef,
      establishedAt: statsSourceMappings.establishedAt,
    })
    .from(statsSourceMappings)
    .where(eq(statsSourceMappings.playerId, playerId));

/** Every row that an addition writes or could write, whatever the player. */
async function everyRow(db: Database) {
  return {
    players: await db.select().from(followedPlayers).orderBy(asc(followedPlayers.id)),
    variants: await db.select().from(playerNameVariants).orderBy(asc(playerNameVariants.id)),
    statuses: await db.select().from(playerStatusChanges).orderBy(asc(playerStatusChanges.id)),
    teamChanges: await db.select().from(playerTeamChanges).orderBy(asc(playerTeamChanges.id)),
    mappings: await db.select().from(statsSourceMappings).orderBy(asc(statsSourceMappings.id)),
    candidates: await db.select().from(mappingCandidates).orderBy(asc(mappingCandidates.id)),
    derivations: await derivations(db),
    queued: await db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id)),
    requests: await db.select().from(backtestRequests).orderBy(asc(backtestRequests.id)),
    journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
  };
}

/** Saves `addition`: what it answers, and every row before and after it. */
async function attempt(db: Database, addition: Addition) {
  const before = await everyRow(db);
  const answer = await save(addition);
  return { answer, before, after: await everyRow(db) };
}

/** The answer of a refusal, which its test expects whole. */
const refused = (error: AdditionRefusal) => ({ ok: false, error });

const ESTABLISHED = {
  status: 'established',
  sourcePlayerRef: IDENTITY,
  establishedAt: new Date(AT),
};
const FULL_DERIVATION = { kind: 'full', eventTypeId: null, cause: 'mapping_changed' };

/** Follows `count` more players, active or paused, whose mappings are to establish. */
async function follow(db: Database, count: number, status: 'active' | 'paused') {
  for (let index = 1; index <= count; index += 1) {
    await insertUnmappedPlayer(db, { displayName: `Invented ${status} ${String(index)}`, status });
  }
}

/** The players followed, by status. */
const countOf = async (db: Database, status: PlayerStatus) =>
  db.$count(followedPlayers, eq(followedPlayers.status, status));

/** An article that cites the player to add, left not relevant the day before. */
async function leftNotRelevant(db: Database): Promise<number> {
  const source = await insertPressSource(db);
  const article = await insertArticle(db, {
    pressSourceId: source.id,
    overrides: {
      title: `${NAME} returns`,
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_followed_player'],
      retentionClockStartedAt: YESTERDAY,
      retainedPublishedAt: YESTERDAY,
      firstCollectedAt: YESTERDAY,
    },
  });
  return article.id;
}

/** The article `articleId`: its state and its parts. */
async function articleOf(db: Database, articleId: number) {
  const [row] = await db
    .select({ status: articles.processingStatus })
    .from(articles)
    .where(eq(articles.id, articleId));
  const parts = await db
    .select({
      playerId: articleParts.playerId,
      status: articleParts.status,
      queueEntryKind: articleParts.queueEntryKind,
    })
    .from(articleParts)
    .where(eq(articleParts.articleId, articleId));
  return { status: row?.status, parts };
}

/** Saves `addition` with the file under test loaded afresh under the lot switch at `lot`. */
async function saveAt(lot: '1' | '2', addition: Addition) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  const loaded = await import('./addition');
  return transaction(async (tx) => loaded.addPlayerIn(tx, addition));
}

describe('addPlayerIn', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const access: StatsSourceAccess = { ok: true, source: createFakeStatsSource() };
    vi.mocked(statsSource).mockReturnValue(access);
    doubles.reprefilterForPlayer.mockClear();
  });

  it('[JOU-09] [DET-07] while Lot 2 is active, queues for the player added the recent article left not relevant that cites him', async () => {
    const db = await withDirectory();
    const articleId = await leftNotRelevant(db);

    const answer = await saveAt('2', await additionOf(db, IDENTITY));

    const [player] = await db.select({ id: followedPlayers.id }).from(followedPlayers);
    expect(answer).toMatchObject({ ok: true, value: { playerId: player?.id } });
    expect(doubles.reprefilterForPlayer.mock.calls.map((call) => call.slice(1))).toStrictEqual([
      [player?.id],
    ]);
    await expect(articleOf(db, articleId)).resolves.toStrictEqual({
      status: 'awaiting_classification',
      parts: [
        { playerId: player?.id, status: 'pending', queueEntryKind: 'automatic_reclassification' },
      ],
    });
  });

  it('[JOU-09] [DET-07] while Lot 1 is active, adds him without reading anything again, on an article that cites him', async () => {
    const db = await withDirectory();
    const articleId = await leftNotRelevant(db);

    const answer = await saveAt('1', await additionOf(db, IDENTITY));

    expect(answer).toMatchObject({ ok: true });
    expect(doubles.reprefilterForPlayer).toHaveBeenCalledTimes(0);
    await expect(articleOf(db, articleId)).resolves.toStrictEqual({
      status: 'not_relevant',
      parts: [],
    });
  });

  it('[JOU-09] [DET-07] refuses the whole addition when the re-prefilter refuses, so that nothing is kept', async () => {
    const db = await withDirectory();
    await leftNotRelevant(db);
    doubles.reprefilterForPlayer.mockResolvedValueOnce(err('article_not_found'));
    const addition = await additionOf(db, IDENTITY);
    const before = await everyRow(db);

    const answer = await saveAt('2', addition);

    expect(answer).toStrictEqual(refused('article_not_found'));
    expect(await everyRow(db)).toStrictEqual(before);
  });

  it('[JOU-07] [JOU-10] writes the player with his identity confirmed, and says to run the derivation, then the fetch of his season', async () => {
    const db = await withDirectory();
    const addition = await additionOf(db, IDENTITY);

    const { playerId, runs } = await saved(addition);

    expect(runs).toStrictEqual(['calendar-derivation', 'statistics-fetch']);
    expect(await mapping(db, playerId)).toStrictEqual([ESTABLISHED]);
    expect(await derivations(db)).toStrictEqual([{ ...FULL_DERIVATION, playerId }]);
    expect(await queued(db)).toStrictEqual([{ kind: 'season_box_scores', season: SEASON }]);
  });

  it('[JOU-07] [JOU-08] writes him active, with his variants and their marks, his team change and one journal entry', async () => {
    const db = await withDirectory();
    const addition = await additionOf(db, IDENTITY);

    const { playerId } = await saved(addition);

    const [player] = await db.select().from(followedPlayers);
    expect(player).toMatchObject({
      id: playerId,
      displayName: NAME,
      status: 'active',
      currentTeamId: addition.teamId,
      addedAt: new Date(AT),
    });
    const variants = await db
      .select({
        playerId: playerNameVariants.playerId,
        kind: playerNameVariants.kind,
        text: playerNameVariants.text,
        isAmbiguous: playerNameVariants.isAmbiguous,
      })
      .from(playerNameVariants)
      .orderBy(asc(playerNameVariants.id));
    expect(variants).toStrictEqual(VARIANTS.map((variant) => ({ playerId, ...variant })));
    expect(await db.select().from(playerTeamChanges)).toStrictEqual([
      {
        id: AN_ID,
        playerId,
        changedAt: new Date(AT),
        previousTeamId: null,
        newTeamId: addition.teamId,
        origin: 'entered',
        gameId: null,
      },
    ]);
    // Found by its kind and its subject: other entries of the addition do not matter here.
    const added = and(
      eq(journalEntries.messageKey, 'player_added'),
      eq(journalEntries.playerId, playerId),
    );
    expect(await db.$count(journalEntries, added)).toBe(1);
  });

  it('[JOU-07] creates no backtest request, with an identity or without one', async () => {
    const db = await withDirectory();

    await saved(await additionOf(db, IDENTITY));
    await saved({ ...(await additionOf(db, null)), displayName: 'Zeno Quarry', variants: [] });

    expect(await countOf(db, 'active')).toBe(2);
    expect(await db.$count(backtestRequests)).toBe(0);
  });

  it('[JOU-10] queues nothing for an identity whose only season the source does not cover', async () => {
    const db = await servedDatabase();
    const entries = await sourceDirectory();
    await store(
      db,
      SEASON_NOT_COVERED,
      entries.filter(({ player }) => player === IDENTITY),
    );

    const { playerId, runs } = await saved(await additionOf(db, IDENTITY));

    expect(runs).toStrictEqual(['calendar-derivation']);
    expect(await mapping(db, playerId)).toStrictEqual([ESTABLISHED]);
    expect(await derivations(db)).toStrictEqual([{ ...FULL_DERIVATION, playerId }]);
    expect(await queued(db)).toStrictEqual([]);
  });

  it('[JOU-10] keeps the addition, and queues nothing, when the source is not configured', async () => {
    const db = await withDirectory();
    vi.mocked(statsSource).mockReturnValue({ ok: false, error: { kind: 'not_configured' } });

    const { playerId, runs } = await saved(await additionOf(db, IDENTITY));

    expect(runs).toStrictEqual(['calendar-derivation']);
    expect(await mapping(db, playerId)).toStrictEqual([ESTABLISHED]);
    expect(await derivations(db)).toStrictEqual([{ ...FULL_DERIVATION, playerId }]);
    expect(await queued(db)).toStrictEqual([]);
  });

  it('[JOU-10] [CA-JOU-07] records the mapping to establish when no candidate was chosen, and asks for no run', async () => {
    const db = await withDirectory();

    const { playerId, runs } = await saved(await additionOf(db, null));

    expect(runs).toStrictEqual([]);
    expect(await countOf(db, 'active')).toBe(1);
    expect(await mapping(db, playerId)).toStrictEqual([
      { status: 'to_establish', sourcePlayerRef: null, establishedAt: null },
    ]);
    expect(await derivations(db)).toStrictEqual([]);
    expect(await queued(db)).toStrictEqual([]);
  });

  it.each<PlayerStatus>(['active', 'paused', 'withdrawn'])(
    '[CA-JOU-08] [CL-JOU-04] refuses the whole addition when the identity is that of another player, %s, and names him',
    async (status) => {
      const db = await withDirectory();
      await insertPlayer(db, {
        source: IDENTITY,
        overrides: { displayName: 'Corwin A. Ashgrove', status },
      });

      const { answer, before, after } = await attempt(db, await additionOf(db, IDENTITY));

      expect(answer).toStrictEqual(
        refused({
          kind: 'already_followed',
          playerId: leaguePlayerId(IDENTITY),
          displayName: 'Corwin A. Ashgrove',
        }),
      );
      expect(after).toStrictEqual(before);
    },
  );

  it('[JOU-10] refuses the whole addition when the directory does not hold the identity', async () => {
    const db = await withDirectory();

    const { answer, before, after } = await attempt(db, await additionOf(db, 'p99'));

    expect(answer).toStrictEqual(refused({ kind: 'unknown_identity' }));
    expect(after).toStrictEqual(before);
  });

  it('[JOU-08] refuses the whole addition when a field is wrong, and says which', async () => {
    const db = await withDirectory();
    const addition = await additionOf(db, IDENTITY);

    const { answer, before, after } = await attempt(db, {
      ...addition,
      displayName: ' ',
      teamId: null,
    });

    expect(answer).toStrictEqual(
      refused({
        kind: 'invalid_fields',
        fields: { displayName: 'required', currentTeamId: 'required' },
      }),
    );
    expect(after).toStrictEqual(before);
  });

  it('[CA-JOU-02] [JOU-05] refuses a 31st active player at the default maximum, with that maximum, and writes nothing', async () => {
    const db = await withDirectory();
    await follow(db, MAXIMUM, 'active');

    const { answer, before, after } = await attempt(db, await additionOf(db, IDENTITY));

    expect(answer).toStrictEqual(
      refused({
        kind: 'maximum_reached',
        maxActive: MAXIMUM,
        waysOut: ['pause_active_player', 'withdraw_active_player', 'raise_maximum'],
      }),
    );
    expect(after).toStrictEqual(before);
  });

  it('[JOU-04] [JOU-05] accepts a 31st active player once the owner raised the maximum to 31', async () => {
    const db = await withDirectory();
    await follow(db, MAXIMUM, 'active');
    await setOwnerParam(db, 'players.maxActive', MAXIMUM + 1);

    await saved(await additionOf(db, IDENTITY));

    expect(await countOf(db, 'active')).toBe(MAXIMUM + 1);
  });

  it('[JOU-04] does not count the paused players: accepts a 30th active one beside five paused', async () => {
    const db = await withDirectory();
    await follow(db, MAXIMUM - 1, 'active');
    await follow(db, 5, 'paused');

    await saved(await additionOf(db, IDENTITY));

    expect(await countOf(db, 'active')).toBe(MAXIMUM);
    expect(await countOf(db, 'paused')).toBe(5);
  });
});
