import { asc, eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { cancelRequestToDo, list as listRequests } from '@/lib/backtests';
import {
  backtestRequests,
  calendarDerivationRequests,
  cases,
  createTestDatabase,
  events,
  eventTypes,
  fetchQueueItems,
  followedPlayers,
  journalEntries,
  playerStatusChanges,
  recalculationJobs,
  statsSourceMappings,
} from '@/lib/db';
import { hiddenCount, listOpen, open } from '@/lib/incidents';
import { getParams } from '@/lib/params';
import { list as listPlayers, withdraw } from '@/lib/players';
import { listByStatus } from '@/lib/taxonomy';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { insertRequest } from '../factories/backtests';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { firstRow } from '../rows';
import { applyScenarios, scenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { interfaceLot1 } from './interface-lot1';

import type { BacktestRequestStatus } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { PlayerStatus } from '@/lib/players';

const NAME = 'interface-lot1-world';
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
// The thirteen players of the world, all invented.
const FIRST_TEN = [
  'Aldous Wickfen',
  'Benno Farrowdale',
  'Caspar Thornmere',
  'Dunstan Pellwick',
  'Edric Larkmoor',
  'Fenwick Stonebeck',
  'Garrick Oldwater',
  'Hollis Crowmere',
  'Isidor Windholt',
  'Jorvik Marshgrove',
];
const ELEVENTH = 'Kester Eldenbrook';
const ACTIVE = [...FIRST_TEN, ELEVENTH];
const PAUSED = 'Leopold Harrowgate';
const WITHDRAWN = 'Magnus Wexcombe';
const ALL = [...ACTIVE, PAUSED, WITHDRAWN];
// Each player with his status and that of his request, by name.
const STATUSES = [
  ...ACTIVE.map((name) => [name, 'active', 'to_do']),
  [PAUSED, 'paused', 'imported'],
  [WITHDRAWN, 'withdrawn', 'canceled'],
];

const tableName = z.object({ name: z.string() });
const tables = z.object({ rows: z.array(tableName) });
const writtenRow = z.object({ row: z.string() });
const writtenRows = z.object({ rows: z.array(writtenRow) });

/** Every row of every table of `db`, with the transaction that last wrote it, so that any write shows. */
async function everyRow(db: Database): Promise<readonly string[]> {
  const listed = tables.parse(
    await db.execute(
      sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    ),
  );
  const read = await db.execute(
    sql.join(
      listed.rows.map(
        ({ name }) =>
          sql`select concat(${name}::text, ' ', t.xmin::text, ' ', row_to_json(t)::text) as row from ${sql.identifier(name)} t`,
      ),
      sql` union all `,
    ),
  );
  return writtenRows
    .parse(read)
    .rows.map(({ row }) => row)
    .toSorted((a, b) => a.localeCompare(b, 'en'));
}

/** The names of one page of the players of `status`, and whether another page follows. */
async function playerPage(db: Database, status: PlayerStatus, page = 1) {
  const listed = await listPlayers(db, { status, page });
  return {
    names: listed.players.map((player) => player.displayName),
    hasNextPage: listed.hasNextPage,
  };
}

/** The names of the players of one page of the requests of `status`, and whether another follows. */
async function requestPage(db: Database, status: BacktestRequestStatus, page = 1) {
  const listed = await listRequests(db, now(), { status, page });
  return {
    names: listed.requests.map((request) => request.player.displayName),
    hasNextPage: listed.hasNextPage,
  };
}

/** The name, status and request status of each player of the world, by name. */
async function worldStatuses(db: Database) {
  const rows = await db
    .select({
      name: followedPlayers.displayName,
      player: followedPlayers.status,
      request: backtestRequests.status,
    })
    .from(followedPlayers)
    .innerJoin(backtestRequests, eq(backtestRequests.playerId, followedPlayers.id))
    .where(inArray(followedPlayers.displayName, ALL))
    .orderBy(asc(followedPlayers.displayName));
  return rows.map(({ name, player, request }) => [name, player, request]);
}

/** What the database holds of the withdrawal of the player `name`, his identifiers left out. */
async function withdrawalOf(db: Database, name: string) {
  const players = await db
    .select()
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, name));
  const { id: playerId, status, rowVersion } = firstRow(players, `the player ${name}`);
  const changes = await db
    .select({
      from: playerStatusChanges.fromStatus,
      to: playerStatusChanges.toStatus,
      reason: playerStatusChanges.reason,
      changedAt: playerStatusChanges.changedAt,
    })
    .from(playerStatusChanges)
    .where(eq(playerStatusChanges.playerId, playerId));
  const entries = await db
    .select({ messageKey: journalEntries.messageKey, level: journalEntries.level })
    .from(journalEntries)
    .where(eq(journalEntries.playerId, playerId))
    .orderBy(asc(journalEntries.id));
  const requests = await db
    .select({
      status: backtestRequests.status,
      reason: backtestRequests.cancellationReasonCode,
      canceledAt: backtestRequests.canceledAt,
    })
    .from(backtestRequests)
    .where(eq(backtestRequests.playerId, playerId));
  return { status, rowVersion, changes, entries, requests };
}

/** The open incidents, as their kind, cause and the instant they were hidden. */
async function openIncidents(db: Database) {
  const incidents = await listOpen(db);
  return incidents.map(({ kind, causeKey, hiddenAt }) => ({ kind, causeKey, hiddenAt }));
}

describe('the world of the interface area, Lot 1', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let restoreClock: () => void;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Seeds the world as `/api/test/seed` does. */
  const seed = async () => {
    await expect(applyScenarios(db, [NAME])).resolves.toStrictEqual({ ok: true, value: [NAME] });
  };

  it('holds the one scenario, which the registry gives the hermetic server by its name', () => {
    expect(Object.keys(interfaceLot1)).toStrictEqual([NAME]);
    expect(scenarios.get(NAME)).toBe(interfaceLot1[NAME]);
  });

  it('[IHM-18] sets ten rows a page, so that the eleven active players take two pages, beside one paused and one withdrawn', async () => {
    await seed();

    const params = await getParams(db);
    expect(params.get('display.listPageSize')).toBe(10);
    await expect(playerPage(db, 'active')).resolves.toStrictEqual({
      names: FIRST_TEN,
      hasNextPage: true,
    });
    await expect(playerPage(db, 'active', 2)).resolves.toStrictEqual({
      names: [ELEVENTH],
      hasNextPage: false,
    });
    await expect(playerPage(db, 'paused')).resolves.toStrictEqual({
      names: [PAUSED],
      hasNextPage: false,
    });
    await expect(playerPage(db, 'withdrawn')).resolves.toStrictEqual({
      names: [WITHDRAWN],
      hasNextPage: false,
    });
  });

  it('[IHM-18] gives eleven requests to do in two pages, the newest first', async () => {
    await seed();

    await expect(requestPage(db, 'to_do')).resolves.toStrictEqual({
      names: ACTIVE.toReversed().slice(0, 10),
      hasNextPage: true,
    });
    await expect(requestPage(db, 'to_do', 2)).resolves.toStrictEqual({
      names: ['Aldous Wickfen'],
      hasNextPage: false,
    });
  });

  it('[BKT-14] gives one request imported and one canceled by a withdrawal, each of its player', async () => {
    await seed();

    await expect(requestPage(db, 'imported')).resolves.toStrictEqual({
      names: [PAUSED],
      hasNextPage: false,
    });
    await expect(requestPage(db, 'canceled')).resolves.toStrictEqual({
      names: [WITHDRAWN],
      hasNextPage: false,
    });
    await expect(worldStatuses(db)).resolves.toStrictEqual(STATUSES);
    await expect(
      db
        .select({ reason: backtestRequests.cancellationReasonCode })
        .from(backtestRequests)
        .where(eq(backtestRequests.status, 'canceled')),
    ).resolves.toStrictEqual([{ reason: 'player_withdrawn' }]);
  });

  it('[JOU-15] leaves the withdrawn player with the rows that the action of his page writes', async () => {
    const reference = await insertUnmappedPlayer(db, { displayName: 'Norbert Quillfeather' });
    await insertEventType(db);
    await insertRequest(db, { playerId: reference.id });
    await db.transaction(async (tx) => {
      await withdraw(tx, reference.id, { expectedVersion: reference.rowVersion });
      await cancelRequestToDo(tx, reference.id, 'player_withdrawn');
    });

    await seed();

    const written = await withdrawalOf(db, WITHDRAWN);
    expect(written).toStrictEqual(await withdrawalOf(db, reference.displayName));
    expect(written.changes).toStrictEqual([
      { from: 'active', to: 'withdrawn', reason: null, changedAt: new Date(AT) },
    ]);
  });

  it('gives a rejected type and a withdrawn one, each with its sheet and reason, beside the validated media storm', async () => {
    await seed();

    const groups = await listByStatus(db);
    const named = groups.map(({ status, types }) => [
      status,
      types.map(({ id, name }) => [id, name]),
    ]);
    expect(named).toStrictEqual(
      expect.arrayContaining([
        ['validated', [['media-storm', 'Media storm']]],
        ['rejected', [['pregame-outfit', 'Pregame outfit']]],
        ['withdrawn', [['travel-delay', 'Team travel delay']]],
      ]),
    );
    await expect(
      db
        .select({
          id: eventTypes.id,
          definition: eventTypes.definition,
          rejected: eventTypes.rejectionReason,
          withdrawn: eventTypes.withdrawalReason,
        })
        .from(eventTypes)
        .where(inArray(eventTypes.status, ['rejected', 'withdrawn']))
        .orderBy(asc(eventTypes.id)),
    ).resolves.toStrictEqual([
      {
        id: 'pregame-outfit',
        definition:
          'The clothes that a player wears on the way to a game draw the attention of the press.',
        rejected: 'out_of_scope',
        withdrawn: null,
      },
      {
        id: 'travel-delay',
        definition: 'The team of the player reaches the city of a game later than planned.',
        rejected: null,
        withdrawn: 'A delayed trip touches the whole team and not one followed player.',
      },
    ]);
  });

  it('[IHM-20] opens one incident that stays shown and one that is hidden', async () => {
    await seed();

    await expect(openIncidents(db)).resolves.toStrictEqual([
      { kind: 'backup_failed', causeKey: 'missing_key', hiddenAt: null },
      { kind: 'export_reminder', causeKey: '', hiddenAt: AT },
    ]);
    await expect(hiddenCount(db)).resolves.toBe(1);
  });

  it('[IHM-20] hides the export reminder that was open already, and opens no second one', async () => {
    await db.transaction(async (tx) => open(tx, { kind: 'export_reminder' }));

    await seed();

    await expect(openIncidents(db)).resolves.toStrictEqual([
      { kind: 'export_reminder', causeKey: '', hiddenAt: AT },
      { kind: 'backup_failed', causeKey: 'missing_key', hiddenAt: null },
    ]);
  });

  it('maps no player to the statistics source and writes no event, case or queued job', async () => {
    await seed();

    const mappings = await db
      .select({ status: statsSourceMappings.status, ref: statsSourceMappings.sourcePlayerRef })
      .from(statsSourceMappings);
    expect(mappings).toStrictEqual(ALL.map(() => ({ status: 'to_establish', ref: null })));
    const counted = [events, cases, recalculationJobs, calendarDerivationRequests, fetchQueueItems];
    await expect(Promise.all(counted.map((table) => db.$count(table)))).resolves.toStrictEqual(
      counted.map(() => 0),
    );
  });

  it('writes nothing when seeded again, the journal of fewer than eleven entries included', async () => {
    await seed();
    const once = await everyRow(db);
    await expect(db.$count(journalEntries)).resolves.toBeLessThan(11);

    await seed();

    await expect(everyRow(db)).resolves.toStrictEqual(once);
  });

  it.each([
    ['after them', ['request-to-do', 'profiled-player', NAME]],
    ['before them', [NAME, 'request-to-do', 'profiled-player']],
  ])(
    'applies beside the request to do and the profiled player, %s, and keeps its own rows',
    async (_order, names) => {
      await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });

      await expect(worldStatuses(db)).resolves.toStrictEqual(STATUSES);
      await expect(hiddenCount(db)).resolves.toBe(1);
      const params = await getParams(db);
      expect(params.get('display.listPageSize')).toBe(10);
    },
  );
});
