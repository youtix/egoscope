import assert from 'node:assert/strict';

import { PGlite } from '@electric-sql/pglite';
import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, games } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetSection,
  insertSheetSnapshot,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { readAlertsScreen } from './queries';

import type { AlertsScreen } from './queries';
import type { AlertsAddress, AlertsQuery } from './schema';
import type { alertSheets, Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const SEASON = '2024-25';
const ROOKIE_WALL = { id: 'rookie-wall', name: 'A rookie wall' };
// Two invented players: the first by name follows the other in the order of the sheets.
const ANSEL = leaguePlayerId('p01');
const CORWIN = leaguePlayerId('p04');
// A few sheets of each state, then ten times as many, read with as many statements.
const FEW_SHEETS = 3;
const MANY_SHEETS = 30;

const NO_FILTER: AlertsQuery = {
  playerId: null,
  eventTypeId: null,
  verdict: null,
  period: { from: null, to: null },
  lateOnly: false,
};

/** An instant `hours` after AT, as a column takes it. */
const at = (hours: number): Date => new Date(AT + hours * HOUR_MS);

/** A sheet produced on 20 November 2026 at `hour`:`minute` UTC, an hour past 23 falling on the 21st. */
const producedAt = (hour: number, minute = 0) => ({
  columns: { producedAt: new Date(Date.UTC(2026, 10, 20, hour, minute)) },
});

/** The address that applies `query` and refuses nothing. */
const addressOf = (query: Partial<AlertsQuery>): AlertsAddress => ({
  query: { ...NO_FILTER, ...query },
  days: { from: '', to: '' },
  errors: {},
});

/** The days from `from` to `to`, both included. */
const days = (from: string | null, to: string | null): AlertsQuery['period'] => ({
  from: from === null ? null : toIsoDate(from),
  to: to === null ? null : toIsoDate(to),
});

/** The numbers of the sheets of each section, in their order. */
const sectionsOf = ({ history }: AlertsScreen) => ({
  open: history.open.map((line) => line.number),
  closed: history.closed.map((line) => line.number),
  canceled: history.canceled.map((line) => line.number),
});

/** The numbers of every sheet shown, in ascending order. */
const shownIn = (screen: AlertsScreen): readonly number[] =>
  Object.values(sectionsOf(screen))
    .flat()
    .toSorted((first, second) => first - second);

/** The names that the filters offer. */
const optionsOf = ({ players, types }: AlertsScreen) => ({
  players: players.map(({ name }) => name),
  types: types.map(({ name }) => name),
});

/** Counts the statements that `db` sends from now on. */
function statementCounter(db: Database): () => number {
  const client: unknown = Reflect.get(db, '$client');
  assert.ok(client instanceof PGlite);
  const query = vi.spyOn(client, 'query');
  onTestFinished(() => {
    query.mockRestore();
  });
  return () => query.mock.calls.length;
}

describe('readAlertsScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  type SheetShape = Readonly<{
    eventTypeId?: string;
    gameId?: number;
    verdict?: 'possible' | 'probable';
    columns?: Partial<typeof alertSheets.$inferInsert>;
  }>;

  /** A sheet of the player, open and of a media storm with a possible increase unless `shape` says otherwise. */
  async function sheet(playerId: string, shape: SheetShape = {}): Promise<number> {
    const { eventTypeId = MEDIA_STORM, gameId, verdict = 'possible', columns = {} } = shape;
    const { id } = await insertAlertSheet(db, { playerId, overrides: columns });
    const section = await insertSheetSection(db, { alertSheetId: id, overrides: { eventTypeId } });
    await insertSheetSnapshot(db, {
      owner: { sectionId: section.id },
      overrides: { verdictLevel: verdict },
    });
    await insertExpectedGame(db, { alertSheetId: id, gameId: gameId ?? null });
    return id;
  }

  /** What the screen shows under `query`. */
  const shownUnder = async (query: Partial<AlertsQuery>): Promise<readonly number[]> =>
    shownIn(await readAlertsScreen(db, addressOf(query)));

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, ROOKIE_WALL);
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p04' });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-33] [ALE-28] gives every sheet in its section without a filter, and offers each player and each type once, by name', async () => {
    const open = await sheet(CORWIN);
    const closed = await sheet(ANSEL, { columns: { status: 'closed' } });
    const canceled = await sheet(CORWIN, {
      eventTypeId: ROOKIE_WALL.id,
      columns: { status: 'canceled', cancellationReason: 'all_events_dismissed' },
    });
    const asked = addressOf({});

    const screen = await readAlertsScreen(db, asked);

    expect(sectionsOf(screen)).toStrictEqual({
      open: [open],
      closed: [closed],
      canceled: [canceled],
    });
    expect({ ...screen, history: null }).toStrictEqual({
      address: asked,
      isFiltered: false,
      history: null,
      total: 3,
      players: [
        { id: ANSEL, name: 'Ansel Varga' },
        { id: CORWIN, name: 'Corwin Ashgrove' },
      ],
      types: [ROOKIE_WALL, { id: MEDIA_STORM, name: 'Media storm' }],
      zone: 'Europe/Paris',
    });
  });

  it('[IHM-33] offers a player or a type for each identifier, those of a later section included, in the order that a person reads', async () => {
    const accented = await insertPlayer(db, {
      source: 'p02',
      overrides: { displayName: 'Águeda Marsh' },
    });
    const namesake = await insertPlayer(db, {
      source: 'p03',
      overrides: { displayName: 'Ansel Varga' },
    });
    const id = await sheet(ANSEL);
    await insertSheetSection(db, {
      alertSheetId: id,
      overrides: { kind: 'later_event', eventTypeId: ROOKIE_WALL.id },
    });
    await sheet(namesake.id);
    await sheet(accented.id);

    const { players, types } = await readAlertsScreen(db, addressOf({}));

    expect(players.map(({ name }) => name)).toStrictEqual([
      'Águeda Marsh',
      'Ansel Varga',
      'Ansel Varga',
    ]);
    expect(new Set(players.slice(1).map((player) => player.id))).toStrictEqual(
      new Set([ANSEL, namesake.id]),
    );
    expect(types).toStrictEqual([ROOKIE_WALL, { id: MEDIA_STORM, name: 'Media storm' }]);
  });

  it('[IHM-33] [IHM-49] keeps the sheets of each filter, alone and together, with the total and every option of the history', async () => {
    const plain = await sheet(ANSEL);
    const late = await sheet(CORWIN, { columns: { isLate: true } });
    const probable = await sheet(CORWIN, { verdict: 'probable', columns: { status: 'closed' } });
    const rookie = await sheet(ANSEL, { eventTypeId: ROOKIE_WALL.id });

    expect({
      player: await shownUnder({ playerId: CORWIN }),
      type: await shownUnder({ eventTypeId: ROOKIE_WALL.id }),
      verdict: await shownUnder({ verdict: 'probable' }),
      late: await shownUnder({ lateOnly: true }),
      together: await shownUnder({ playerId: CORWIN, verdict: 'possible' }),
    }).toStrictEqual({
      player: [late, probable],
      type: [rookie],
      verdict: [probable],
      late: [late],
      together: [late],
    });
    const asked = addressOf({ playerId: ANSEL, eventTypeId: MEDIA_STORM });
    const screen = await readAlertsScreen(db, asked);
    expect([shownIn(screen), screen.address, screen.isFiltered, screen.total]).toStrictEqual([
      [plain],
      asked,
      true,
      4,
    ]);
    expect(optionsOf(screen)).toStrictEqual({
      players: ['Ansel Varga', 'Corwin Ashgrove'],
      types: ['A rookie wall', 'Media storm'],
    });
  });

  it("[IHM-33] [TRV-72] filters by the production instant over the owner's days, both included, each bound open when not given", async () => {
    // In New York, five hours behind UTC, the 20th runs from 05:00 UTC to 05:00 UTC the next day.
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    const lastOfThe19th = await sheet(ANSEL, producedAt(4, 59));
    const firstOfThe20th = await sheet(ANSEL, producedAt(5));
    const lastOfThe20th = await sheet(ANSEL, producedAt(28, 59));
    const firstOfThe21st = await sheet(ANSEL, producedAt(29));

    expect({
      day: await shownUnder({ period: days('2026-11-20', '2026-11-20') }),
      from: await shownUnder({ period: days('2026-11-20', null) }),
      to: await shownUnder({ period: days(null, '2026-11-20') }),
    }).toStrictEqual({
      day: [firstOfThe20th, lastOfThe20th],
      from: [firstOfThe20th, lastOfThe20th, firstOfThe21st],
      to: [lastOfThe19th, firstOfThe20th, lastOfThe20th],
    });
    const { zone } = await readAlertsScreen(db, addressOf({}));
    expect(zone).toBe('America/New_York');
  });

  it('[IHM-33] applies no filter for a player or a type that no sheet names, and keeps the rest of the address', async () => {
    const only = await sheet(ANSEL);
    const refused = {
      ...addressOf({ playerId: 'no-uuid', eventTypeId: ROOKIE_WALL.id }),
      days: { from: 'yesterday', to: '' },
      errors: { from: 'This date cannot be read: choose a day in the field.' },
    };

    const screen = await readAlertsScreen(db, refused);

    expect([shownIn(screen), screen.isFiltered]).toStrictEqual([[only], false]);
    expect(screen.address).toStrictEqual({ ...refused, query: NO_FILTER });
    // A player followed since, whose sheets are none, is no choice either.
    await expect(shownUnder({ playerId: CORWIN })).resolves.toStrictEqual([only]);
  });

  it('[IHM-33] [CL-IHM-22] [CL-IHM-27] keeps the order of the read, its ties by number included', async () => {
    await insertLeagueSeason(db, SEASON);
    const rows = await db.select({ id: games.id }).from(games).orderBy(asc(games.scheduledStartAt));
    const [first, last] = [rows.at(0)?.id, rows.at(-1)?.id];
    assert.ok(first !== undefined && last !== undefined);
    // In each section, a sheet that is neither its first nor its last is late, and the oldest
    // sheet has the highest number. The oldest closed or canceled one has the earliest game,
    // and the sheets of one game were not produced in the order of their numbers.
    const late = { isLate: true };
    const closed = { status: 'closed' } as const;
    const canceled = {
      status: 'canceled',
      cancellationReason: 'attachment_corrected',
    } as const;
    const old = { producedAt: at(-1) };
    const unknown = [await sheet(ANSEL), await sheet(CORWIN)];
    const later = await sheet(ANSEL, { gameId: last, columns: { ...late, producedAt: at(1) } });
    const soon = [
      await sheet(ANSEL, { gameId: first, columns: old }),
      await sheet(CORWIN, { gameId: first, columns: { producedAt: at(1) } }),
      await sheet(ANSEL, { gameId: first }),
    ];
    const unknownOld = await sheet(ANSEL, { columns: old });
    const closedNew = [
      await sheet(ANSEL, { gameId: last, columns: { ...closed, ...late } }),
      await sheet(CORWIN, { columns: closed }),
    ];
    const closedOld = await sheet(ANSEL, { gameId: first, columns: { ...closed, ...old } });
    const canceledNew = [
      await sheet(ANSEL, { gameId: last, columns: { ...canceled, ...late } }),
      await sheet(CORWIN, { columns: canceled }),
    ];
    const canceledOld = await sheet(ANSEL, { gameId: first, columns: { ...canceled, ...old } });
    const expected = {
      open: [...soon, later, ...unknown.toReversed(), unknownOld],
      closed: [...closedNew.toReversed(), closedOld],
      canceled: [...canceledNew.toReversed(), canceledOld],
    };

    const every = await readAlertsScreen(db, addressOf({}));
    const filtered = await readAlertsScreen(db, addressOf({ eventTypeId: MEDIA_STORM }));

    expect([sectionsOf(every), sectionsOf(filtered)]).toStrictEqual([expected, expected]);
  });

  it('reads the history a second time only while a filter applies, with as many statements for thirty sheets of each state as for three', async () => {
    const addSheets = async (count: number) => {
      for (let index = 0; index < count; index += 1) {
        await sheet(ANSEL);
        await sheet(CORWIN, { columns: { status: 'closed' } });
      }
    };
    await addSheets(FEW_SHEETS);
    const statements = statementCounter(db);
    const countOf = async (query: Partial<AlertsQuery>): Promise<number> => {
      const before = statements();
      await readAlertsScreen(db, addressOf(query));
      return statements() - before;
    };
    // The list takes three statements, and the zone of the owner one.
    const forFew = [await countOf({}), await countOf({ playerId: CORWIN })];
    await addSheets(MANY_SHEETS - FEW_SHEETS);

    const forMany = [await countOf({}), await countOf({ playerId: CORWIN })];

    expect(forFew).toStrictEqual([4, 7]);
    expect(forMany).toStrictEqual(forFew);
  });
});
