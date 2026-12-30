import { asc } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { exportAll, restore, restoreSummary } from '@/lib/backups';
import {
  accounts,
  backtestRequests,
  cases,
  createTestDatabase,
  deletedPlayerEntries,
  events,
  followedPlayers,
  imports,
  journalEntries,
  recalculationJobs,
  serveTestDatabase,
  withdrawalFingerprints,
  withdrawnEventCounter,
} from '@/lib/db';
import { copyLedger } from '@/lib/events';
import { withdraw } from '@/lib/players';
import { ok } from '@/lib/result';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertDeletedPlayerEntry,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  insertWithdrawnEventCount,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { deletePlayerData } from './player-data';
import { reapplyLedger } from './reapply';
import { withdrawEvent } from './withdraw';

import type { ArchiveManifest, LedgerReapplied } from '@/lib/backups';
import type { Database, Transaction } from '@/lib/db';
import type { EventRow, LeaguePlayer, PlayerRow } from '@/lib/testing';
import type { FixedClock } from '@/lib/time';

// The players and the events whose erasure is refused, by identifier: none unless a test says so.
const refused = vi.hoisted(() => new Set<number | string>());

vi.mock(import('./player-data'), async (importOriginal) => {
  const original = await importOriginal();
  const erasePlayer: typeof original.erasePlayer = async (tx, playerId, variant) =>
    refused.has(playerId)
      ? { ok: false, error: { kind: 'no_longer_exists' } }
      : original.erasePlayer(tx, playerId, variant);
  return { ...original, erasePlayer };
});
vi.mock(import('./withdraw'), async (importOriginal) => {
  const original = await importOriginal();
  const eraseEventWithScope: typeof original.eraseEventWithScope = async (tx, eventId, variant) =>
    refused.has(eventId)
      ? { ok: false, error: { kind: 'no_longer_exists' } }
      : original.eraseEventWithScope(tx, eventId, variant);
  return { ...original, eraseEventWithScope };
});

// 1 December 2026, 09:00 UTC: the instant of the ledger and of the backup. The restore runs a
// day later, so that an entry written again would show by its instant.
const T = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DAY_MS = 86_400_000;
const CONTRACT = 'contract-signed';
// The day of the fingerprint of the cases.
const DAY = '2024-01-15';
const NOTHING: LedgerReapplied = {
  playersDeletedAgain: 0,
  eventsWithdrawnAgain: 0,
  eventsToCheck: [],
};
const FULL_JOB = { scope: 'full', cause: 'recalculation', status: 'pending' };

/** The manifest of a backup that held the counter at `withdrawnEventCount`. */
const backupOf = (withdrawnEventCount: number): ArchiveManifest => ({
  exportedAt: T,
  withdrawnEventCount,
  backupKind: 'weekly',
  identitySequences: {},
});

/** What a test restores into: its database, the clock and the two types of its events. */
type World = Readonly<{ db: Database; close: () => Promise<void>; clock: FixedClock }>;

/** A database of the test's own with a media storm and a contract type, on the clock T. */
async function world(): Promise<World> {
  const clock = fixedClock(T);
  onTestFinished(installFakeClock(clock));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  await insertEventType(created.db);
  await insertEventType(created.db, { id: CONTRACT, name: 'Contract signed' });
  return { ...created, clock };
}

/** A player with an import, and what writes an event of theirs. */
type Followed = Readonly<{
  player: PlayerRow;
  /** Writes a historical event of the player on the day `day`, a media storm by default. */
  historicalOn: (day: string, eventTypeId?: string) => Promise<EventRow>;
}>;

/** The invented player `source`, of the status `status`, with an imported request. */
async function followed(
  db: Database,
  source: LeaguePlayer,
  status: PlayerRow['status'] = 'active',
): Promise<Followed> {
  const player = await insertPlayer(db, { source, overrides: { status } });
  const request = await insertRequest(db, { playerId: player.id });
  const { id: originImportId } = await insertImport(db, { request });
  const historicalOn = async (referenceDateOn: string, eventTypeId = MEDIA_STORM) =>
    insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId,
      overrides: { referenceDateOn, eventTypeId, sheetEventTypeId: eventTypeId },
    });
  return { player, historicalOn };
}

/** Records the fingerprint of a withdrawn media storm of `player` on the day `day`. */
async function fingerprint(db: Database, player: PlayerRow, day: string): Promise<void> {
  const withdrawn = { playerId: player.id, eventTypeId: MEDIA_STORM, reference: toIsoDate(day) };
  await insertWithdrawalFingerprint(db, withdrawn);
}

/** The entries of the withdrawal ledger, with their instants. */
const entriesOf = async (db: Database) => ({
  fingerprints: await db.select().from(withdrawalFingerprints),
  deletedPlayers: await db.select().from(deletedPlayerEntries),
});

/** The withdrawn-events counter of `db`, or undefined while it has no row. */
async function counterOf(db: Database): Promise<number | undefined> {
  const [counter] = await db.select().from(withdrawnEventCounter);
  return counter?.value;
}

/** The recalculation jobs of `db`, in the order recorded. */
const jobsOf = async (db: Database) =>
  db
    .select({
      scope: recalculationJobs.scope,
      cause: recalculationJobs.cause,
      status: recalculationJobs.status,
    })
    .from(recalculationJobs)
    .orderBy(asc(recalculationJobs.id));

/** The players and the events that `db` holds, by identifier. */
const heldBy = async (db: Database) => {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .orderBy(asc(followedPlayers.id));
  const held = await db.select({ id: events.id }).from(events).orderBy(asc(events.id));
  return { players: players.map(({ id }) => id), events: held.map(({ id }) => id) };
};

/**
 * What the step answers for a backup whose counter was `counted`, in a transaction of its
 * own a day after the ledger's entries, which it must leave as they are, each instant
 * included (CL-DSN-04, CL-TRV-06).
 */
async function reapplied({ db, clock }: World, counted = 0): Promise<LedgerReapplied> {
  const entries = await entriesOf(db);
  clock.advance(DAY_MS);
  const answer = await db.transaction(async (tx) => reapplyLedger(tx, backupOf(counted)));
  expect(await entriesOf(db)).toStrictEqual(entries);
  return answer;
}

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `tx`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

/** The statements that the step sends to `db`, in order. */
async function statementsOf(db: Database): Promise<readonly string[]> {
  const statements: string[] = [];
  await db.transaction(async (tx) => {
    recordStatements(tx, statements);
    await reapplyLedger(tx, backupOf(0));
  });
  return statements;
}

/** The items of `list` at the places `places`. */
const at = <T>(list: readonly T[], places: readonly number[]): readonly T[] =>
  list.filter((_, place) => places.includes(place));

/** A case of the rule: the days of the restored events and what becomes of them, by place. */
type RuleCase = Readonly<{
  /** The days of the fingerprints: DAY alone by default. */
  fingerprints?: readonly string[];
  /** The correspondence window, in days: 2 by default. */
  gap?: number;
  days: readonly string[];
  withdrawn: readonly number[];
  listed: readonly number[];
}>;

const RULE: readonly (readonly [string, RuleCase])[] = [
  [
    'withdraws again the one event on the day of a fingerprint',
    { days: ['2024-01-15'], withdrawn: [0], listed: [] },
  ],
  [
    'withdraws neither of two events on that day, and lists both',
    { days: ['2024-01-15', '2024-01-15'], withdrawn: [], listed: [0, 1] },
  ],
  [
    'lists both events within the window when none is on that day',
    { days: ['2024-01-13', '2024-01-17'], withdrawn: [], listed: [0, 1] },
  ],
  [
    'leaves alone an event within the window of a day that has its one event',
    { days: ['2024-01-15', '2024-01-16'], withdrawn: [0], listed: [] },
  ],
  [
    'leaves alone an event within the window of a day that has two events',
    { days: ['2024-01-15', '2024-01-16', '2024-01-15'], withdrawn: [], listed: [0, 2] },
  ],
  [
    'leaves alone the events a day beyond the window on either side',
    { days: ['2024-01-12', '2024-01-18'], withdrawn: [], listed: [] },
  ],
  [
    'lists an event within the window that the restore loaded, wider than the default',
    { gap: 5, days: ['2024-01-19', '2024-01-21'], withdrawn: [], listed: [0] },
  ],
  [
    'withdraws the one event on that day with the window at 0',
    { gap: 0, days: ['2024-01-15'], withdrawn: [0], listed: [] },
  ],
  [
    'leaves alone the events of the days beside with the window at 0',
    { gap: 0, days: ['2024-01-14', '2024-01-16'], withdrawn: [], listed: [] },
  ],
  [
    'lists for no other fingerprint an event withdrawn under one',
    {
      fingerprints: ['2024-01-15', '2024-01-16'],
      days: ['2024-01-15', '2024-01-18'],
      withdrawn: [0],
      listed: [1],
    },
  ],
  [
    'lists once an event that two fingerprints reach, in ascending order of identifier',
    {
      fingerprints: ['2024-01-15', '2024-01-16', '2024-02-15'],
      days: ['2024-01-14', '2024-02-14', '2024-01-17'],
      withdrawn: [],
      listed: [0, 1, 2],
    },
  ],
];

describe('reapplyLedger', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each(RULE)(
    '[CL-TRV-06] [CL-DSN-06] %s',
    async (_what, { fingerprints = [DAY], gap = 2, days, withdrawn, listed }) => {
      const restored = await world();
      await setOwnerParam(restored.db, 'imports.duplicateMaxDateGapDays', gap);
      const { player, historicalOn } = await followed(restored.db, 'p01');
      const ids: number[] = [];
      for (const day of days) {
        const { id } = await historicalOn(day);
        ids.push(id);
      }
      for (const day of fingerprints) {
        await fingerprint(restored.db, player, day);
      }

      const answer = await reapplied(restored);

      expect(answer).toStrictEqual({
        playersDeletedAgain: 0,
        eventsWithdrawnAgain: withdrawn.length,
        eventsToCheck: at(ids, listed),
      });
      const gone = at(ids, withdrawn);
      await expect(heldBy(restored.db)).resolves.toStrictEqual({
        players: [player.id],
        events: ids.filter((id) => !gone.includes(id)),
      });
    },
  );

  it.each([
    [
      'leaves alone the events of another type and of another player on the day of a fingerprint',
      1,
    ],
    ['judges the events of one day by the fingerprint of their own player and type', 3],
  ])('[CL-TRV-06] [CL-DSN-06] %s', async (_what, fingerprints) => {
    const restored = await world();
    const named = await followed(restored.db, 'p01');
    const other = await followed(restored.db, 'p02');
    const onDay = [
      await named.historicalOn(DAY),
      await named.historicalOn(DAY, CONTRACT),
      await other.historicalOn(DAY),
    ];
    const reference = toIsoDate(DAY);
    for (const { playerId, eventTypeId } of onDay.slice(0, fingerprints)) {
      await insertWithdrawalFingerprint(restored.db, { playerId, eventTypeId, reference });
    }

    await expect(reapplied(restored)).resolves.toStrictEqual({
      ...NOTHING,
      eventsWithdrawnAgain: fingerprints,
    });

    const held = await heldBy(restored.db);
    expect(held.events).toStrictEqual(onDay.slice(fingerprints).map(({ id }) => id));
  });

  it('[CL-TRV-06] [CL-DSN-06] takes the day of an instant in the zone that the restore loaded', async () => {
    const restored = await world();
    const { player } = await followed(restored.db, 'p01');
    await setOwnerParam(restored.db, 'display.timeZone', 'America/New_York');
    // 22:00 on 15 January in New York.
    await insertDetectedEvent(restored.db, {
      playerId: player.id,
      overrides: { referenceAt: new Date(Date.UTC(2024, 0, 16, 3)) },
    });
    await fingerprint(restored.db, player, DAY);

    await expect(reapplied(restored)).resolves.toStrictEqual({
      ...NOTHING,
      eventsWithdrawnAgain: 1,
    });

    await expect(heldBy(restored.db)).resolves.toStrictEqual({ players: [player.id], events: [] });
  });

  it('[CL-TRV-06] [CL-DSN-06] withdraws again a calendar-derived event on the day of its game, with its case', async () => {
    const restored = await world();
    const { player, type } = await birthdayOnNextGameDay(restored.db);
    await insertWithdrawalFingerprint(restored.db, {
      playerId: player.id,
      eventTypeId: type.id,
      reference: toIsoDate('2026-10-26'),
    });

    await expect(reapplied(restored)).resolves.toStrictEqual({
      ...NOTHING,
      eventsWithdrawnAgain: 1,
    });

    await expect(heldBy(restored.db)).resolves.toStrictEqual({ players: [player.id], events: [] });
    await expect(restored.db.select().from(cases)).resolves.toStrictEqual([]);
  });

  it.each(['active', 'paused', 'withdrawn'] as const)(
    '[CL-TRV-06] deletes again a player who was %s in the backup, with their events of every origin and their requests, and nobody without an entry',
    async (status) => {
      const restored = await world();
      const { db } = restored;
      const deleted = await followed(db, 'p01', status);
      const kept = await followed(db, 'p02');
      const { player } = await birthdayOnNextGameDay(db);
      await deleted.historicalOn(DAY);
      await insertDetectedEvent(db, { playerId: player.id });
      const [historical, detected] = [
        await kept.historicalOn(DAY),
        await insertDetectedEvent(db, { playerId: kept.player.id }),
      ];
      await insertDeletedPlayerEntry(db, deleted.player.id);
      // Their event of the day of a fingerprint goes with them, and counts once.
      await fingerprint(db, deleted.player, DAY);
      await insertWithdrawnEventCount(db, 4);

      const answer = await reapplied(restored);

      expect([player.id, answer]).toStrictEqual([
        deleted.player.id,
        { ...NOTHING, playersDeletedAgain: 1 },
      ]);
      await expect(heldBy(db)).resolves.toStrictEqual({
        players: [kept.player.id],
        events: [historical.id, detected.id],
      });
      const [requests, results, held] = [
        await db.select({ playerId: backtestRequests.playerId }).from(backtestRequests),
        await db.select({ playerId: imports.playerId }).from(imports),
        await db.select().from(cases),
      ];
      const ofKept = [{ playerId: kept.player.id }];
      expect([requests, results, held]).toStrictEqual([ofKept, ofKept, []]);
      await expect(counterOf(db)).resolves.toBe(4);
    },
  );

  it.each([
    ['5 of the ledger over 3 of the backup', { inLedger: [5], inBackup: 3, kept: 5 }],
    ['5 of the backup over 3 of the ledger', { inLedger: [3], inBackup: 5, kept: 5 }],
    ['4 of the backup when the ledger has no counter', { inLedger: [], inBackup: 4, kept: 4 }],
  ])(
    '[CL-TRV-06] [CL-DSN-04] [CL-DSN-08] keeps the larger counter, %s, whatever it withdraws again',
    async (_what, { inLedger, inBackup, kept }) => {
      const restored = await world();
      const { player, historicalOn } = await followed(restored.db, 'p01');
      await historicalOn(DAY);
      await fingerprint(restored.db, player, DAY);
      for (const value of inLedger) {
        await insertWithdrawnEventCount(restored.db, value);
      }

      const { eventsWithdrawnAgain } = await reapplied(restored, inBackup);

      expect(eventsWithdrawnAgain).toBe(1);
      await expect(counterOf(restored.db)).resolves.toBe(kept);
    },
  );

  it.each([
    ['that deleted a player and withdrew an event again', DAY, 1],
    ['that found nothing', '2025-01-15', 0],
  ])(
    '[CL-SEN-18] [CL-TRV-06] records one full recalculation, and no journal entry, after a call %s',
    async (_what, day, found) => {
      const restored = await world();
      const { db } = restored;
      const { player, historicalOn } = await followed(db, 'p01');
      const { player: second } = await followed(db, 'p02');
      await historicalOn(day);
      await fingerprint(db, player, DAY);
      const entryOf = found === 1 ? second.id : 'a player that the backup never held';
      await insertDeletedPlayerEntry(db, entryOf);

      const answer = await reapplied(restored);

      expect(answer).toStrictEqual({
        playersDeletedAgain: found,
        eventsWithdrawnAgain: found,
        eventsToCheck: [],
      });
      await expect(jobsOf(db)).resolves.toStrictEqual([FULL_JOB]);
      await expect(db.select().from(journalEntries)).resolves.toStrictEqual([]);
    },
  );

  it('[CL-TRV-06] locks every event row that it erases in one statement, in ascending id, before it erases anything', async () => {
    const { db } = await world();
    const deleted = await followed(db, 'p01');
    const kept = await followed(db, 'p02');
    await deleted.historicalOn('2024-03-01');
    const again = await kept.historicalOn(DAY);
    await deleted.historicalOn('2024-05-01');
    await insertDeletedPlayerEntry(db, deleted.player.id);
    await fingerprint(db, kept.player, DAY);

    const statements = await statementsOf(db);

    const first = statements.find(
      (text) => !text.startsWith('select') || text.includes(' for update'),
    );
    expect(first).toBe(
      `select "id" from "events" where ("events"."player_id" in ($1) or "events"."id" in ($2)) order by "events"."id" asc for update ["${deleted.player.id}",${String(again.id)}]`,
    );
    await expect(db.$count(events)).resolves.toBe(0);
  });

  it('[CL-TRV-06] judges 30 events in as many statements as 3', async () => {
    const { db } = await world();
    const { player, historicalOn } = await followed(db, 'p01');
    await fingerprint(db, player, DAY);
    const add = async (count: number) => {
      for (let added = 0; added < count; added += 1) {
        await historicalOn('2024-01-14');
      }
    };

    await add(3);
    const forThree = await statementsOf(db);
    await add(27);
    const forThirty = await statementsOf(db);

    expect(forThirty).toHaveLength(forThree.length);
    await expect(db.$count(events)).resolves.toBe(30);
  });

  it.each([
    ['player', 'A restored player to delete again was refused: no_longer_exists.'],
    ['event', 'A restored event to withdraw again was refused: no_longer_exists.'],
  ] as const)(
    '[CL-TRV-06] throws when the erasure of the %s is refused, and leaves nothing of what it did in its transaction',
    async (which, message) => {
      const restored = await world();
      const { db } = restored;
      const [first, second, third] = [
        await followed(db, 'p01'),
        await followed(db, 'p02'),
        await followed(db, 'p03'),
      ];
      await first.historicalOn(DAY);
      const again = await third.historicalOn(DAY);
      await insertDeletedPlayerEntry(db, first.player.id);
      await insertDeletedPlayerEntry(db, second.player.id);
      await fingerprint(db, third.player, DAY);
      await insertWithdrawnEventCount(db, 2);
      const before = await heldBy(db);
      onTestFinished(() => {
        refused.clear();
      });
      // The first player is erased before either refusal.
      refused.add({ player: second.player.id, event: again.id }[which]);

      await expect(reapplied(restored, 7)).rejects.toThrow(message);

      await expect(heldBy(db)).resolves.toStrictEqual(before);
      await expect(jobsOf(db)).resolves.toStrictEqual([]);
      await expect(counterOf(db)).resolves.toBe(2);
    },
  );

  it('[TRV-53] [CL-TRV-06] [CL-DSN-04] [CL-DSN-08] [CL-SEN-18] after a backup, withdrawals, the deletion of a player and the restore of that backup, all are gone again but the event it cannot tell from its twin', async () => {
    const { db, close, clock } = await world();
    onTestFinished(serveTestDatabase({ db, close }));
    await db.insert(accounts).values({
      passwordHash: 'scrypt$hash',
      passwordStatus: 'chosen',
      initialPasswordFingerprint: 'scrypt$fingerprint',
    });
    const deleted = await followed(db, 'p01');
    const kept = await followed(db, 'p02');
    await deleted.historicalOn(DAY);
    const alone = await kept.historicalOn(DAY);
    const [twin, other] = [
      await kept.historicalOn('2024-03-15'),
      await kept.historicalOn('2024-03-15'),
    ];
    const download = await exportAll();
    const body = download.ok ? download.value.body : null;
    const file = new Uint8Array(await new Response(body).arrayBuffer());

    clock.advance(DAY_MS);
    await withdrawEvent(db, alone.id);
    await withdrawEvent(db, twin.id);
    const { id, rowVersion } = deleted.player;
    await db.transaction(async (tx) => withdraw(tx, id, { expectedVersion: rowVersion }));
    await deletePlayerData(db, id, rowVersion + 1);
    const left = await heldBy(db);
    const entries = await entriesOf(db);
    clock.advance(DAY_MS);
    const done = await restore(db, file, { previous: null, copyLedger, reapplyLedger });

    expect([left, done]).toStrictEqual([
      { players: [kept.player.id], events: [other.id] },
      ok({ accountCreated: false, failedChecks: [] }),
    ]);
    await expect(heldBy(db)).resolves.toStrictEqual({
      players: [kept.player.id],
      events: [twin.id, other.id],
    });
    await expect(restoreSummary(db)).resolves.toMatchObject({
      playersDeletedAgain: 1,
      eventsWithdrawnAgain: 1,
      eventsToCheck: [twin.id, other.id],
      consistencyCheckPassed: true,
    });
    expect([await entriesOf(db), await counterOf(db)]).toStrictEqual([entries, 3]);
    await expect(jobsOf(db)).resolves.toStrictEqual([FULL_JOB]);
  });
});
