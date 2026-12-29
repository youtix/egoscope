import { isDeepStrictEqual } from 'node:util';

import { asc, eq, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  boxScores,
  calendarDerivationRequests,
  createTestDatabase,
  fetchQueueItems,
  followedPlayers,
  getDb,
  journalEntries,
  mappingCandidates,
  playerDirectoryEntries,
  recalculationJobs,
  serveTestDatabase,
  statsSourceMappings,
} from '@/lib/db';
import { changeMapping, confirmMapping, markMappingToEstablish, storeDirectory } from '@/lib/games';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { createFakeStatsSource, statsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertUnmappedPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { confirmIdentity } from './mapping-actions';

import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** What `redirect()` throws in these tests: its message is the address it sends to. */
class Redirected extends Error {}

// The session check is proven by @/lib/auth; the runs after the commit by @/lib/scheduler.
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn(),
}));
// The source is the shared fake, which covers 2024-25 on, until a test says otherwise.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: vi.fn(),
}));
// Called once a transaction of the action, the real one, has committed: its call order,
// beside those of `refresh` and `requestRun`, tells which came first.
const committed = vi.hoisted(() => vi.fn());
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    getDb: vi.fn(original.getDb),
    transaction: async <T, E>(work: (tx: Transaction) => Promise<Result<T, E>>) => {
      const ended = await original.transaction(work);
      if (ended.ok) {
        committed();
      }
      return ended;
    },
  };
});
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// Wednesday 25 November 2026, 10:30 Paris time.
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const CALL_WINDOW_MS = 60_000;
const SEASONS = ['2024-25', '2025-26'] as const;
// Two namesakes of the stored directory, and an identity of another name.
const NAMESAKE = 'Dario Castell';
const FIRST = 'p02';
const SECOND = 'p03';
const OTHER_NAME = 'Ilias Brenner';
const OTHER = 'p05';
const GONE = 'This item no longer exists';
const NOT_CANDIDATE =
  'This identity is no longer among his candidates: reload the page, then choose again among the candidates shown.';
const NOT_STORED = 'The app cannot save this identity right now: try again in a few minutes.';
const EVERY_RUN = ['recalculation', 'calendar-derivation', 'statistics-fetch'];

/** Stores the directory of each season as the fake source serves it. */
async function storeDirectories(db: Database): Promise<void> {
  const ctx = {
    deadline: toEpochMs(NOW + CALL_WINDOW_MS),
    signal: new AbortController().signal,
  };
  for (const season of SEASONS) {
    await insertLeagueSeason(db, season);
    const read = await createFakeStatsSource().getSeasonPlayers(ctx, {
      season,
      knownVersion: null,
    });
    if (!read.ok || read.value.kind !== 'read') {
      throw new Error('The fake source did not answer.');
    }
    const { data: entries } = read.value;
    await db.transaction(async (tx) => storeDirectory(tx, { season, entries }));
  }
}

/** Follows a player named `displayName` whose mapping is to establish, with the candidates of that name. */
async function toMap(db: Database, displayName: string): Promise<string> {
  const { id } = await insertUnmappedPlayer(db, { displayName });
  await db.transaction(async (tx) => markMappingToEstablish(tx, { playerId: id }));
  return id;
}

/** The form with `identity` chosen, or with no choice. */
function formOf(identity?: string): FormData {
  const formData = new FormData();
  if (identity !== undefined) {
    formData.set('identity', identity);
  }
  return formData;
}

/** What the action answers: the next state of the form, or the address it sends the device to. */
async function submit(playerId: string, form: FormData) {
  try {
    return await confirmIdentity(playerId, {}, form);
  } catch (error) {
    if (error instanceof Redirected) {
      return { redirectedTo: error.message };
    }
    throw error;
  }
}

/** The task key of each run that the action asked for: the last argument of each call. */
const runsRequested = () => vi.mocked(requestRun).mock.calls.map((call) => call.at(-1));

/** Whether each refresh and each run that the action asked for came after its commit. */
function followUpsAfterCommit(): readonly boolean[] {
  const [commit = Infinity] = committed.mock.invocationCallOrder;
  const followUps = [
    ...vi.mocked(refresh).mock.invocationCallOrder,
    ...vi.mocked(requestRun).mock.invocationCallOrder,
  ];
  return followUps.map((order) => order > commit);
}

/** Every row that a confirmation writes or deletes, whatever the player. */
async function everyRow(db: Database) {
  return {
    players: await db.select().from(followedPlayers).orderBy(asc(followedPlayers.id)),
    mappings: await db.select().from(statsSourceMappings).orderBy(asc(statsSourceMappings.id)),
    candidates: await db.select().from(mappingCandidates).orderBy(asc(mappingCandidates.id)),
    lines: await db.select().from(boxScores).orderBy(asc(boxScores.id)),
    jobs: await db.select().from(recalculationJobs).orderBy(asc(recalculationJobs.id)),
    derivations: await db
      .select()
      .from(calendarDerivationRequests)
      .orderBy(asc(calendarDerivationRequests.id)),
    queued: await db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id)),
    journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
  };
}

type EveryRow = Awaited<ReturnType<typeof everyRow>>;

/** The names of the tables whose rows differ between `before` and `after`. */
const changedTables = (before: EveryRow, after: EveryRow): readonly string[] =>
  Object.entries(after)
    .filter(([table, rows]) => !isDeepStrictEqual(rows, new Map(Object.entries(before)).get(table)))
    .map(([table]) => table);

/** An attempt that is answered `answer`, writes nothing and asks for nothing. */
const refusedWith = (answer: unknown) => ({ answer, changed: [], runs: [], refreshes: 0 });

/** What an accepted confirmation of `playerId` leaves, each row by the columns that say it. */
async function outcomeOf(db: Database, playerId: string) {
  const { mappings, candidates, jobs, derivations, queued, journal } = await everyRow(db);
  return {
    mapping: mappings
      .filter((mapping) => mapping.playerId === playerId)
      .map(({ status, sourcePlayerRef }) => [status, sourcePlayerRef]),
    candidates: candidates.length,
    jobs: jobs.map(({ scope, playerIds, eventTypeIds, cause }) => ({
      scope,
      playerIds,
      eventTypeIds,
      cause,
    })),
    derivations: derivations.map((request) => [request.kind, request.playerId, request.cause]),
    queued: queued.map(({ season, priority }) => [season, priority]),
    confirmed: journal.filter(({ messageKey }) => messageKey === 'mapping_confirmed').length,
  };
}

/** The outcome of the confirmation of `identity`, once, for `playerId`. */
const composed = (playerId: string, identity: string) => ({
  mapping: [['established', identity]],
  candidates: 0,
  jobs: [
    {
      scope: 'event_or_case_change',
      playerIds: [playerId],
      eventTypeIds: null,
      cause: 'stats_correction',
    },
  ],
  derivations: [['full', playerId, 'mapping_changed']],
  queued: [
    ['2025-26', 5],
    ['2024-25', 5],
  ],
  confirmed: 1,
});

describe('confirmIdentity', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    vi.mocked(statsSource).mockReturnValue({ ok: true, source: createFakeStatsSource() });
    vi.mocked(requireSession).mockResolvedValue(
      ok({ id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' }),
    );
    committed.mockClear();
    vi.mocked(refresh).mockClear();
    vi.mocked(requestRun).mockReset().mockResolvedValue({ ok: true, deferred: false });
    await storeDirectories(db);
    playerId = await toMap(db, NAMESAKE);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Submits `identity`: the answer, the tables whose rows changed, and the runs and refreshes asked for. */
  async function attempt(identity: string) {
    const before = await everyRow(db);
    const answer = await submit(playerId, formOf(identity));
    const after = await everyRow(db);
    return {
      answer,
      changed: changedTables(before, after),
      runs: runsRequested(),
      refreshes: vi.mocked(refresh).mock.calls.length,
    };
  }

  it('[JOU-12] [STA-03] writes the mapping, one recalculation, one full derivation and the seasons of the career, then asks for the three runs once they have committed', async () => {
    const answer = await submit(playerId, formOf(SECOND));

    expect(answer).toStrictEqual({});
    expect(await outcomeOf(db, playerId)).toStrictEqual(composed(playerId, SECOND));
    expect(runsRequested()).toStrictEqual(EVERY_RUN);
    expect(followUpsAfterCommit()).toStrictEqual([true, true, true, true]);
  });

  it('[JOU-12] [STA-03] runs the whole composition for the identity that the player had before the change', async () => {
    await db.transaction(async (tx) => confirmMapping(tx, { playerId, sourcePlayerRef: FIRST }));
    await db.transaction(async (tx) => changeMapping(tx, { playerId }));

    const answer = await submit(playerId, formOf(FIRST));

    expect(answer).toStrictEqual({});
    expect(await outcomeOf(db, playerId)).toStrictEqual({
      ...composed(playerId, FIRST),
      confirmed: 2,
    });
    expect(runsRequested()).toStrictEqual(EVERY_RUN);
  });

  it('[STA-40] queues the season of a historical event at level 4 and the other at level 5', async () => {
    await insertEventType(db);
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    await insertHistoricalEvent(db, { playerId, originImportId: imported.id });

    await submit(playerId, formOf(FIRST));

    const { queued } = await outcomeOf(db, playerId);
    expect(queued).toStrictEqual([
      ['2025-26', 5],
      ['2024-25', 4],
    ]);
  });

  it('[JOU-10] [STA-03] commits with nothing queued, and asks for no fetch, when the source is not configured', async () => {
    vi.mocked(statsSource).mockReturnValue({ ok: false, error: { kind: 'not_configured' } });

    const answer = await submit(playerId, formOf(FIRST));

    expect(answer).toStrictEqual({});
    expect(await outcomeOf(db, playerId)).toStrictEqual({
      ...composed(playerId, FIRST),
      queued: [],
    });
    expect(runsRequested()).toStrictEqual(['recalculation', 'calendar-derivation']);
  });

  it('[JOU-12] [STA-03] leaves nothing of the confirmation, and asks for no run, when the last step fails', async () => {
    await db.execute(sql`ALTER TABLE fetch_queue_items ADD CONSTRAINT refused CHECK (false)`);
    const before = await everyRow(db);

    await expect(submit(playerId, formOf(FIRST))).rejects.toThrow('fetch_queue_items');

    expect(await everyRow(db)).toStrictEqual(before);
    expect(runsRequested()).toStrictEqual([]);
    expect(refresh).toHaveBeenCalledTimes(0);
  });

  it('[JOU-10] [CL-IHM-19] says that a player who is gone no longer exists, before it judges the identity', async () => {
    await db.delete(followedPlayers).where(eq(followedPlayers.id, playerId));

    expect(await attempt(OTHER)).toStrictEqual(refusedWith({ message: GONE }));
  });

  it("[JOU-10] refuses an identity that is no candidate of the player's: that of another followed player, and a candidate of another mapping", async () => {
    await insertPlayer(db, { source: 'p01' });
    await toMap(db, OTHER_NAME);

    expect(await attempt('p01')).toStrictEqual(refusedWith({ message: NOT_CANDIDATE }));
    expect(await attempt(OTHER)).toStrictEqual(refusedWith({ message: NOT_CANDIDATE }));
  });

  it('[JOU-10] refuses the other candidate once another device has confirmed the mapping', async () => {
    await db.transaction(async (tx) => confirmMapping(tx, { playerId, sourcePlayerRef: FIRST }));

    expect(await attempt(SECOND)).toStrictEqual(refusedWith({ message: NOT_CANDIDATE }));
  });

  it('[JOU-10] refuses a candidate that the stored directory no longer lists', async () => {
    await db
      .delete(playerDirectoryEntries)
      .where(eq(playerDirectoryEntries.sourcePlayerRef, SECOND));

    expect(await attempt(SECOND)).toStrictEqual(refusedWith({ message: NOT_CANDIDATE }));
  });

  it("[JOU-10] [CL-JOU-04] refuses a candidate that another player has already, and gives that player's name and page", async () => {
    await insertPlayer(db, { source: SECOND, overrides: { displayName: 'Corin Ashdown' } });

    expect(await attempt(SECOND)).toStrictEqual(
      refusedWith({
        message:
          'You already follow this identity as Corin Ashdown: choose another one, or leave the mapping to establish.',
        followedAs: { displayName: 'Corin Ashdown', page: `/players/${leaguePlayerId(SECOND)}` },
      }),
    );
  });

  it('[JOU-10] asks to choose an identity when none is chosen', async () => {
    const answer = { errors: { identity: 'Choose an identity.' } };

    expect(await submit(playerId, formOf())).toStrictEqual(answer);
    expect(await attempt('')).toStrictEqual(refusedWith(answer));
  });

  it('[TRV-58] sends a device without a session back to the screen before anything else, and writes nothing', async () => {
    vi.mocked(requireSession).mockResolvedValue(
      err({ kind: 'log-in', redirect: `/login?next=/players/${playerId}/edit`, ended: null }),
    );
    const sentBack = { redirectedTo: `/players/${playerId}/edit` };

    expect(await submit(playerId, formOf())).toStrictEqual(sentBack);
    expect(await attempt(FIRST)).toStrictEqual(refusedWith(sentBack));
    expect(vi.mocked(requireSession).mock.lastCall).toStrictEqual([`/players/${playerId}/edit`]);
  });

  it('says that the app cannot save the identity now when no database is configured', async () => {
    vi.mocked(getDb).mockResolvedValueOnce(err({ kind: 'database-not-configured' } as const));

    expect(await attempt(FIRST)).toStrictEqual(refusedWith({ message: NOT_STORED }));
  });

  it('accepts a confirmation whose runs are refused', async () => {
    vi.mocked(requestRun).mockResolvedValue({ ok: false, error: { kind: 'inactive_task' } });

    expect(await submit(playerId, formOf(FIRST))).toStrictEqual({});
  });
});
