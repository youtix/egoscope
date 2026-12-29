import { and, asc, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  followedPlayers,
  journalEntries,
  mappingCandidates,
  playerNameVariants,
  statsSourceMappings,
  teamSourceRefs,
} from '@/lib/db';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { storeDirectory } from './directory';
import {
  changeMapping,
  confirmMapping,
  establishedMappings,
  markMappingToEstablish,
  refreshPendingCandidates,
} from './mapping';
import { pendingMappings } from './pending-mappings';

import type { Database, Transaction } from '@/lib/db';
import type { FakeStatsSource } from '@/lib/stats-source';

const START = toEpochMs(Date.UTC(2026, 10, 10, 12));
const CALL_WINDOW_MS = 60_000;
const UNKNOWN_PLAYER = '00000000-0000-4000-8000-000000000000';
const NAMESAKES = ['p02', 'p03'];
// How long before the clock's instant a stored candidate was found, an hour.
const FOUND_EARLIER_MS = 3_600_000;

const refsOf = (candidates: readonly { sourcePlayerRef: string }[]) =>
  candidates.map((candidate) => candidate.sourcePlayerRef);

describe('the statistics-source mapping', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let source: FakeStatsSource;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    source = createFakeStatsSource();
    await insertLeagueSeason(db, '2025-26');
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The directory read of a statistics update: the fake's answer stored, or nothing when it does not answer. */
  async function isDirectoryUpdated(isKept?: (ref: string) => boolean): Promise<boolean> {
    const ctx = {
      deadline: toEpochMs(now() + CALL_WINDOW_MS),
      signal: new AbortController().signal,
    };
    const outcome = await source.getSeasonPlayers(ctx, { season: '2025-26', knownVersion: null });
    if (!outcome.ok || outcome.value.kind !== 'read') {
      return false;
    }
    const data = outcome.value.data.filter((entry) => isKept?.(entry.player) ?? true);
    const stored = await db.transaction(async (tx) =>
      storeDirectory(tx, { season: '2025-26', entries: data }),
    );
    return stored.ok;
  }

  /** Follows the invented player `ref` with no mapping yet, as `players.add` leaves him. */
  async function follow(ref: 'p02' | 'p03') {
    const player = await insertPlayer(db, { source: ref });
    await db.delete(statsSourceMappings).where(eq(statsSourceMappings.playerId, player.id));
    return player.id;
  }

  const mark = async (playerId: string) =>
    db.transaction(async (tx) => markMappingToEstablish(tx, { playerId }));
  const confirm = async (playerId: string, sourcePlayerRef: string) =>
    db.transaction(async (tx) => confirmMapping(tx, { playerId, sourcePlayerRef }));
  const change = async (playerId: string) =>
    db.transaction(async (tx) => changeMapping(tx, { playerId }));
  const refresh = async () => db.transaction(async (tx) => refreshPendingCandidates(tx));

  /** The player's mapping, its status and what it holds, or undefined when he has none. */
  async function mappingOf(playerId: string) {
    const [mapping] = await db
      .select({
        id: statsSourceMappings.id,
        status: statsSourceMappings.status,
        sourcePlayerRef: statsSourceMappings.sourcePlayerRef,
        establishedAt: statsSourceMappings.establishedAt,
        lastSearchedAt: statsSourceMappings.lastSearchedAt,
      })
      .from(statsSourceMappings)
      .where(eq(statsSourceMappings.playerId, playerId));
    return mapping;
  }

  /** The candidates of each mapping to establish, as the to-do list shows them. */
  async function pendingRefs() {
    const pending = await pendingMappings(db);
    return pending.map((mapping) => refsOf(mapping.candidates));
  }

  /** The journal's entries, oldest first, each with its key and its player, but the one that covering the season leaves. */
  async function journal() {
    const entries = await db
      .select({ messageKey: journalEntries.messageKey, playerId: journalEntries.playerId })
      .from(journalEntries)
      .where(ne(journalEntries.messageKey, 'calculation_parameter_changed'))
      .orderBy(asc(journalEntries.id));
    return entries.map((entry) => [entry.messageKey, entry.playerId]);
  }

  /** Runs `operation`, which must succeed, in a transaction that then rolls back. */
  async function rollBackAfter(operation: (tx: Transaction) => Promise<{ ok: boolean }>) {
    const rolledBack = db.transaction(async (tx) => {
      expect(await operation(tx)).toMatchObject({ ok: true });
      tx.rollback();
    });
    await expect(rolledBack).rejects.toThrow('Rollback');
  }

  it('[STA-03] [JOU-10] [CA-STA-15] asks to choose between two namesakes and fetches nothing for him before the choice', async () => {
    await isDirectoryUpdated();
    const playerId = await follow('p02');
    const marked = await mark(playerId);
    expect(marked.ok && refsOf(marked.value.candidates)).toStrictEqual(NAMESAKES);
    const gate = await establishedMappings(db);
    expect({
      mapping: await mappingOf(playerId),
      gated: gate.has(playerId),
      pending: await pendingRefs(),
    }).toStrictEqual({
      mapping: {
        id: marked.ok ? marked.value.mappingId : 0,
        status: 'to_establish',
        sourcePlayerRef: null,
        establishedAt: null,
        lastSearchedAt: new Date(START),
      },
      gated: false,
      pending: [NAMESAKES],
    });

    expect(await confirm(playerId, 'p02')).toStrictEqual({
      ok: true,
      value: { formerLinesDeleted: 0 },
    });
    const opened = await establishedMappings(db);
    expect({
      mapping: await mappingOf(playerId),
      gate: opened.get(playerId),
      candidates: await db.select().from(mappingCandidates),
      pending: await pendingMappings(db),
      refreshed: await refresh(),
    }).toStrictEqual({
      mapping: {
        id: marked.ok ? marked.value.mappingId : 0,
        status: 'established',
        sourcePlayerRef: 'p02',
        establishedAt: new Date(START),
        lastSearchedAt: new Date(START),
      },
      gate: 'p02',
      candidates: [],
      pending: [],
      refreshed: [],
    });
  });

  it('[JOU-10] [CL-STA-32] leaves the first-name-only spelling variant of a two-word name out of the search', async () => {
    await isDirectoryUpdated();
    const playerId = await follow('p02');
    // "Elio" alone would bring in Elio Marsh (p10), whom nothing else of his names finds.
    await db
      .insert(playerNameVariants)
      .values({ playerId, kind: 'spelling', text: 'Elio', normalizedText: 'elio' });
    const marked = await mark(playerId);
    expect(marked.ok && refsOf(marked.value.candidates)).toStrictEqual(NAMESAKES);
    expect(await pendingRefs()).toStrictEqual([NAMESAKES]);
  });

  it('[JOU-10] stores the candidates of each mapping to establish apart, a search replacing those of its own mapping alone', async () => {
    await isDirectoryUpdated();
    const first = await follow('p02');
    await mark(first);
    await mark(await follow('p03'));
    const pending = await pendingMappings(db);
    expect(
      pending.map(({ playerId, candidates }) => [playerId === first, refsOf(candidates)]),
    ).toStrictEqual([
      [true, NAMESAKES],
      [false, NAMESAKES],
    ]);
  });

  it("[JOU-10] [CL-STA-32] searches neither his nicknames nor another followed player's spelling variants", async () => {
    await isDirectoryUpdated();
    const playerId = await follow('p02');
    const other = await insertPlayer(db, { source: 'p09' });
    // Each alone would bring in someone whom nothing of his own names finds: Elio Marsh (p10)
    // by a nickname of his, Ansel Varga (p01) by a spelling variant of Soren Vail's.
    await db.insert(playerNameVariants).values([
      { playerId, kind: 'nickname', text: 'Elio Marsh', normalizedText: 'elio marsh' },
      { playerId: other.id, kind: 'spelling', text: 'Ansel Varga', normalizedText: 'ansel varga' },
    ]);
    const marked = await mark(playerId);
    expect(marked.ok && refsOf(marked.value.candidates)).toStrictEqual(NAMESAKES);
    expect(await pendingRefs()).toStrictEqual([NAMESAKES]);
  });

  it('[CA-JOU-07] [CA-STA-15] records a player added while the source is unavailable as "mapping to establish", fetches nothing for him, and searches again at the next update', async () => {
    source.inject({ kind: 'outage', times: 1 });
    expect(await isDirectoryUpdated()).toBe(false);
    const playerId = await follow('p03');
    const marked = await mark(playerId);
    const mapping = await mappingOf(playerId);
    const gate = await establishedMappings(db);
    expect({
      marked,
      status: mapping?.status,
      gate: gate.size,
      refreshed: await refresh(),
    }).toStrictEqual({
      marked: { ok: true, value: { mappingId: mapping?.id, candidates: [] } },
      status: 'to_establish',
      gate: 0,
      refreshed: [],
    });

    expect(await isDirectoryUpdated()).toBe(true);
    const refreshed = await refresh();
    expect(
      refreshed.map((gained) => [gained.mappingId, gained.playerId, refsOf(gained.candidates)]),
    ).toStrictEqual([[mapping?.id, playerId, NAMESAKES]]);
    const after = await establishedMappings(db);
    expect({
      again: await refresh(),
      pending: await pendingRefs(),
      gated: after.has(playerId),
    }).toStrictEqual({
      again: [],
      pending: [NAMESAKES],
      gated: false,
    });
  });

  it('[JOU-10] refuses at any moment an identity linked to another followed player, whatever his state, naming him (CL-JOU-04)', async () => {
    await isDirectoryUpdated();
    const owner = await insertPlayer(db, { source: 'p03' });
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, owner.id));
    const playerId = await follow('p02');
    const marked = await mark(playerId);
    expect(
      marked.ok && marked.value.candidates.map((candidate) => candidate.followedAs),
    ).toStrictEqual([null, { playerId: leaguePlayerId('p03'), displayName: 'Dario Castell' }]);
    const refused = {
      ok: false,
      error: { kind: 'already_followed', playerId: owner.id, displayName: 'Dario Castell' },
    };
    const atAddition = await confirm(playerId, 'p03');
    const mapping = await mappingOf(playerId);
    expect({ atAddition, status: mapping?.status }).toStrictEqual({
      atAddition: refused,
      status: 'to_establish',
    });

    await confirm(playerId, 'p02');
    await change(playerId);
    expect(await confirm(playerId, 'p03')).toStrictEqual(refused);
    expect(await confirm(owner.id, 'p03')).toStrictEqual({
      ok: true,
      value: { formerLinesDeleted: 0 },
    });
  });

  it('[JOU-10] refuses an unknown player, an identity the directory does not hold, and a step the mapping cannot take', async () => {
    await isDirectoryUpdated();
    const playerId = await follow('p02');
    const notFound = { ok: false, error: { kind: 'player_not_found' } };
    expect({
      confirmed: await confirm(UNKNOWN_PLAYER, 'p02'),
      marked: await mark(UNKNOWN_PLAYER),
      changed: await change(playerId),
      unknown: await confirm(playerId, 'p99'),
      mapping: await mappingOf(playerId),
    }).toStrictEqual({
      confirmed: notFound,
      marked: notFound,
      changed: { ok: false, error: { kind: 'mapping_not_found' } },
      unknown: { ok: false, error: { kind: 'unknown_identity' } },
      mapping: undefined,
    });
    await confirm(playerId, 'p02');
    expect(await mark(playerId)).toStrictEqual({
      ok: false,
      error: { kind: 'mapping_established' },
    });
  });

  it("[STA-03] [JOU-10] reopens the search at a change, fetches nothing meanwhile, and deletes the former identity's lines once another is confirmed (CL-JOU-11)", async () => {
    await isDirectoryUpdated();
    const player = await insertPlayer(db, { source: 'p02' });
    const lines = await insertBoxScores(db, {
      playerId: player.id,
      source: 'p02',
      season: '2025-26',
    });
    expect(lines).toBeGreaterThan(0);

    const changed = await change(player.id);
    expect(changed.ok && refsOf(changed.value.candidates)).toStrictEqual(NAMESAKES);
    const mapping = await mappingOf(player.id);
    const gate = await establishedMappings(db);
    const kept = await db.select().from(boxScores);
    expect({
      mapping: mapping && [mapping.status, mapping.sourcePlayerRef, mapping.establishedAt],
      gated: gate.has(player.id),
      kept: kept.length,
    }).toStrictEqual({
      mapping: ['to_establish', null, null],
      gated: false,
      kept: lines,
    });

    expect(await confirm(player.id, 'p03')).toStrictEqual({
      ok: true,
      value: { formerLinesDeleted: lines },
    });
    const opened = await establishedMappings(db);
    expect({ lines: await db.select().from(boxScores), gate: opened.get(player.id) }).toStrictEqual(
      {
        lines: [],
        gate: 'p03',
      },
    );
  });

  it('[CL-JOU-25] forgets at a change what the player file gave at its last read, which described the former identity', async () => {
    await isDirectoryUpdated();
    const player = await insertPlayer(db, { source: 'p02' });
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '3'));
    const ofPlayer = eq(statsSourceMappings.playerId, player.id);
    await db
      .update(statsSourceMappings)
      .set({ playerFileTeamId: team?.id ?? null, playerFileReadAt: new Date(now()) })
      .where(ofPlayer);

    await change(player.id);

    await expect(
      db
        .select({
          teamId: statsSourceMappings.playerFileTeamId,
          readAt: statsSourceMappings.playerFileReadAt,
        })
        .from(statsSourceMappings)
        .where(ofPlayer),
    ).resolves.toStrictEqual([{ teamId: null, readAt: null }]);
  });

  it('[JOU-10] keeps the preselection of a replacement source, its row and its mark, whether the search finds its candidate again or not (CL-TRV-14)', async () => {
    await isDirectoryUpdated();
    const playerId = await follow('p02');
    await mark(playerId);
    const mapping = await mappingOf(playerId);
    // A replacement source's crosswalk preselects one candidate (mapPlayers).
    await db
      .update(mappingCandidates)
      .set({ isPreselected: true })
      .where(
        and(
          eq(mappingCandidates.mappingId, mapping?.id ?? 0),
          eq(mappingCandidates.sourcePlayerRef, 'p03'),
        ),
      );
    expect(await refresh()).toStrictEqual([]);
    const [pending] = await pendingMappings(db);
    const marks = pending?.candidates.map((candidate) => [
      candidate.sourcePlayerRef,
      candidate.isPreselected,
    ]);
    const refs = await db.select().from(teamSourceRefs);
    const team = (ref: string) => refs.find((row) => row.sourceTeamRef === ref)?.teamId;
    expect(pending?.candidates[0]).toStrictEqual({
      sourcePlayerRef: 'p02',
      displayName: 'Dario Castell',
      currentTeamId: team('3'),
      teamIds: [team('3'), team('2')],
      firstSeason: '2025-26',
      lastSeason: '2025-26',
      isPreselected: false,
      followedAs: null,
    });
    expect({ ...pending, candidates: marks }).toStrictEqual({
      mappingId: mapping?.id,
      playerId,
      displayName: 'Dario Castell',
      lastSearchedAt: START,
      candidates: [
        ['p02', false],
        ['p03', true],
      ],
    });

    // The search no longer finds p03: his row stays as stored, last, and is no news.
    await db
      .update(mappingCandidates)
      .set({ foundAt: new Date(START - FOUND_EARLIER_MS) })
      .where(eq(mappingCandidates.sourcePlayerRef, 'p03'));
    await isDirectoryUpdated((ref) => ref !== 'p03');
    const news = await refresh();
    const found = await db
      .select({ ref: mappingCandidates.sourcePlayerRef, at: mappingCandidates.foundAt })
      .from(mappingCandidates)
      .orderBy(mappingCandidates.sourcePlayerRef);
    const [after] = await pendingMappings(db);
    expect({
      news,
      found,
      marks: after?.candidates.map((candidate) => [
        candidate.sourcePlayerRef,
        candidate.isPreselected,
      ]),
    }).toStrictEqual({
      news: [],
      found: [
        { ref: 'p02', at: new Date(START) },
        { ref: 'p03', at: new Date(START - FOUND_EARLIER_MS) },
      ],
      marks: [
        ['p02', false],
        ['p03', true],
      ],
    });
    expect(after?.candidates[1]).toStrictEqual(pending?.candidates[1]);
  });

  it('[JOU-10] lists a mapping to establish that no search has run for yet, without candidates', async () => {
    const playerId = await follow('p03');
    await db.insert(statsSourceMappings).values({ playerId, statsSource: 'sportsdataverse_espn' });
    const mapping = await mappingOf(playerId);
    expect(await pendingMappings(db)).toStrictEqual([
      {
        mappingId: mapping?.id,
        playerId,
        displayName: 'Dario Castell',
        lastSearchedAt: null,
        candidates: [],
      },
    ]);
  });

  it('[TRV-41] [JOU-10] journals every accepted confirmation, one of the identity he already has included', async () => {
    await isDirectoryUpdated();
    const playerId = await follow('p02');
    await mark(playerId);

    await confirm(playerId, 'p02');
    expect(await journal()).toStrictEqual([['mapping_confirmed', playerId]]);

    await confirm(playerId, 'p02');
    expect(await journal()).toStrictEqual([
      ['mapping_confirmed', playerId],
      ['mapping_confirmed', playerId],
    ]);
  });

  it.each([
    ['his namesake', 'p03'],
    ['his former identity', 'p02'],
  ])(
    '[TRV-41] [JOU-12] [CL-JOU-11] journals the change of an established mapping, then the confirmation of %s',
    async (_, confirmedRef) => {
      await isDirectoryUpdated();
      const { id } = await insertPlayer(db, { source: 'p02' });

      await change(id);
      expect(await journal()).toStrictEqual([['mapping_changed', id]]);

      await confirm(id, confirmedRef);
      expect(await journal()).toStrictEqual([
        ['mapping_changed', id],
        ['mapping_confirmed', id],
      ]);
    },
  );

  it('[TRV-41] [JOU-12] journals no change of a mapping to establish, whose candidates it only searches again', async () => {
    const playerId = await follow('p02');
    await mark(playerId);
    expect(await pendingRefs()).toStrictEqual([[]]);
    await isDirectoryUpdated();

    const changed = await change(playerId);

    expect(changed.ok && refsOf(changed.value.candidates)).toStrictEqual(NAMESAKES);
    expect(await pendingRefs()).toStrictEqual([NAMESAKES]);
    expect(await journal()).toStrictEqual([]);
  });

  it('[TRV-41] journals no refusal of a confirmation or of a change', async () => {
    await isDirectoryUpdated();
    await insertPlayer(db, { source: 'p03' });
    const playerId = await follow('p02');

    expect([
      await confirm(UNKNOWN_PLAYER, 'p02'),
      await confirm(playerId, 'p99'),
      await confirm(playerId, 'p03'),
      await change(playerId),
    ]).toMatchObject([
      { ok: false, error: { kind: 'player_not_found' } },
      { ok: false, error: { kind: 'unknown_identity' } },
      { ok: false, error: { kind: 'already_followed' } },
      { ok: false, error: { kind: 'mapping_not_found' } },
    ]);
    expect(await journal()).toStrictEqual([]);
  });

  it('[TRV-41] leaves no entry and the mapping as it was when the transaction of a confirmation or of a change rolls back', async () => {
    await isDirectoryUpdated();
    const playerId = await follow('p02');
    await mark(playerId);
    const { id } = await insertPlayer(db, { source: 'p09' });
    const mappings = async () => [await mappingOf(playerId), await mappingOf(id)];
    const before = await mappings();
    expect(before).toMatchObject([{ status: 'to_establish' }, { status: 'established' }]);

    await rollBackAfter(async (tx) => confirmMapping(tx, { playerId, sourcePlayerRef: 'p02' }));
    await rollBackAfter(async (tx) => changeMapping(tx, { playerId: id }));

    expect(await journal()).toStrictEqual([]);
    expect(await mappings()).toStrictEqual(before);
  });
});
