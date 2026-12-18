import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { acceptSupplement } from '@/lib/backtests';
import {
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  followedPlayers,
  playerIndicators,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { supplementItems } from './supplements';
import { todoList } from './todo-list';

import type { Database } from '@/lib/db';
import type { EventTypeRow, LeaguePlayer, PlayerRow, RequestRow, TypePeriod } from '@/lib/testing';

// 10:00 UTC on 11 November 2026 is the 11th in Paris, the owner's zone by default.
const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
const TODAY = '2026-11-11';
const FIRST_GAME_ON = '2019-10-23';
const SEASON_END = '2022-06-30';
const AFTER_SEASON = '2022-07-01';
const FEUD = 'public-feud';
const RECORD = 'record-approach';
const NAMES = { [FEUD]: 'Public feud', [RECORD]: 'Record approach' };
const SEP_1 = new Date(Date.UTC(2026, 8, 1));
const OCT_1 = new Date(Date.UTC(2026, 9, 1));
const NOV_5 = new Date(Date.UTC(2026, 10, 5));
const NOV_8 = new Date(Date.UTC(2026, 10, 8));
const CREATE = { action: 'create' } as const;
const SECTION_QUERIES = 8;

/** Records every statement that `db` sends from now on, as its query logger receives them. */
function recordStatements(db: Database, statements: string[]): void {
  const logQuery = (query: string) => {
    statements.push(query);
  };
  Object.assign(db._.session, { logger: { logQuery } });
}

const covers = (eventTypeId: string, endOn: string): TypePeriod => ({
  eventTypeId,
  startOn: FIRST_GAME_ON,
  endOn,
});
const ref = ({ id, name }: EventTypeRow) => ({ id, name });
const named = ({ id, displayName }: PlayerRow) => ({ id, displayName });

/** What a supplement item of the player holds besides its proposal: his page, his name, the offer. */
const itemOf = (player: PlayerRow, offer: object = CREATE) => ({
  ref: { kind: 'player', id: player.id },
  player: named(player),
  offer,
});

describe(
  'the proposed supplements of the to-do list',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let storm: EventTypeRow;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(NOW));
      storm = await insertEventType(db);
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** A profiled player: one request created on 2 November 2026, imported over what it planned. */
    async function profile(
      source: LeaguePlayer,
      displayName: string,
      given: Readonly<{
        planned?: readonly TypePeriod[];
        covered?: readonly TypePeriod[];
        createdOn?: string;
      }> = {},
    ) {
      const { createdOn = '2026-11-02' } = given;
      const covered = given.covered ?? [covers(MEDIA_STORM, createdOn)];
      const player = await insertPlayer(db, { source, overrides: { displayName } });
      const request = await insertRequest(db, {
        playerId: player.id,
        types: given.planned ?? covered,
        overrides: { createdOn, createdAt: SEP_1 },
      });
      const imported = await insertImport(db, { request, covered, importedAt: new Date(NOW) });
      return { player, request, imported };
    }

    const addType = async (id: typeof FEUD | typeof RECORD) =>
      insertEventType(db, { id, name: NAMES[id] });

    async function moveToValidated(eventTypeId: string, at: Date, from: 'proposed' | 'withdrawn') {
      await db
        .insert(eventTypeStatusChanges)
        .values({ eventTypeId, changedAt: at, fromStatus: from, toStatus: 'validated' });
    }

    /** Gives the media storm a broadening version 2 on 1 October, in force. */
    async function broaden() {
      await db.insert(typeSheetVersions).values({
        eventTypeId: MEDIA_STORM,
        versionNumber: 2,
        createdAt: OCT_1,
        kind: 'substantive_change',
        substantiveScope: 'broadens',
        isBroadening: true,
        content: { name: MEDIA_STORM },
      });
      await db
        .update(eventTypes)
        .set({ currentVersionNumber: 2 })
        .where(eq(eventTypes.id, MEDIA_STORM));
    }

    /** Stores the first NBA game of the player, from which an incomplete import's gap starts. */
    async function knowFirstGame(player: PlayerRow) {
      const games = await insertLeagueSeason(db, '2024-25');
      const [gameId = 0] = games.values();
      await db.insert(playerIndicators).values({
        playerId: player.id,
        indicatorSeason: '2024-25',
        gamesPlayedThisSeason: 0,
        firstNbaGameId: gameId,
        firstNbaGameOn: FIRST_GAME_ON,
        computedAt: new Date(NOW),
      });
    }

    it('[IHM-20] [BKT-05] [BKT-06] holds one item per proposal that the owner can act on, by player name, each referring to the player page, the type proposals before the incomplete import', async () => {
      const { player: b } = await profile('p02', 'Abel Quinto');
      const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
        covered: [covers(MEDIA_STORM, SEASON_END)],
        createdOn: TODAY,
      });
      await knowFirstGame(a);
      const feud = await addType(FEUD);
      await moveToValidated(FEUD, OCT_1, 'proposed');

      expect(await supplementItems(db)).toStrictEqual([
        { ...itemOf(b), proposal: 'type', eventType: ref(feud) },
        { ...itemOf(a), proposal: 'type', eventType: ref(feud) },
        {
          ...itemOf(a),
          proposal: 'incomplete_import',
          importId: imported.id,
          types: [{ eventType: ref(storm), firstUncoveredOn: AFTER_SEASON }],
        },
      ]);
    });

    it('[IHM-20] [BKT-07] [BKT-15] offers the update of the request to do for a type that it would add, and lists no proposal that waits for that request', async () => {
      const feud = await addType(FEUD);
      const record = await addType(RECORD);
      const stormAndFeud = [MEDIA_STORM, FEUD].map((id) => covers(id, '2026-11-02'));
      const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
        planned: stormAndFeud,
      });
      const { player: b } = await profile('p02', 'Abel Quinto', { covered: stormAndFeud });
      // His request to do plans the storm alone.
      const toDo: RequestRow = await insertRequest(db, {
        playerId: a.id,
        overrides: { createdAt: NOV_5 },
      });
      // The feud was reactivated after the request's creation; the record was validated as
      // it was created; the storm, broadened, is held by the request.
      await moveToValidated(FEUD, NOV_8, 'withdrawn');
      await moveToValidated(FEUD, SEP_1, 'proposed');
      await moveToValidated(RECORD, NOV_5, 'proposed');
      await broaden();
      await moveToValidated(MEDIA_STORM, NOV_8, 'withdrawn');
      const update = { action: 'update', request: { id: toDo.id, reference: toDo.reference } };

      const items = await supplementItems(db);

      // Abel Quinto has no request to do: the broadened storm and the record are offered to him.
      expect(items).toStrictEqual([
        { ...itemOf(b), proposal: 'type', eventType: ref(storm) },
        { ...itemOf(b), proposal: 'type', eventType: ref(record) },
        { ...itemOf(a, update), proposal: 'type', eventType: ref(feud) },
        {
          ...itemOf(a, update),
          proposal: 'incomplete_import',
          importId: imported.id,
          types: [storm, feud].map((type) => ({ eventType: ref(type), firstUncoveredOn: null })),
        },
      ]);
    });

    it('[IHM-20] [BKT-05] [TAX-20] counts what the owner can accept and drops a proposal once accepted, since it then waits for the request it created', async () => {
      const { player: a } = await profile('p01', 'Zeke Marlow');
      await addType(FEUD);
      await moveToValidated(FEUD, OCT_1, 'proposed');
      await setOwnerParam(db, 'players.indicativeMin', 0);
      const shape = async () => {
        const { sections, count } = await todoList(db, 1);
        return { sections: sections.map((section) => section.section), count };
      };
      expect(await shape()).toStrictEqual({ sections: ['proposed_supplements'], count: 1 });

      const accepted = await db.transaction(async (tx) =>
        acceptSupplement(tx, { proposal: 'type', eventTypeId: FEUD, playerId: a.id }),
      );

      expect(accepted).toMatchObject({ ok: true });
      expect(await supplementItems(db)).toStrictEqual([]);
      expect(await shape()).toStrictEqual({ sections: ['requests_to_do'], count: 1 });
    });

    it('[IHM-20] [BKT-05] [CL-BKT-03] [CL-JOU-05] never lists a calendar-derived type nor a withdrawn player', async () => {
      const { player: a } = await profile('p01', 'Zeke Marlow');
      await insertCalendarType(db);
      expect(await supplementItems(db)).toStrictEqual([]);

      await addType(FEUD);
      await db
        .update(followedPlayers)
        .set({ status: 'withdrawn' })
        .where(eq(followedPlayers.id, a.id));

      expect(await supplementItems(db)).toStrictEqual([]);
    });

    it('[IHM-20] reads the section in eight queries, whatever the number of players', async () => {
      await profile('p01', 'Zeke Marlow');
      await addType(FEUD);
      const forOne: string[] = [];
      recordStatements(db, forOne);
      await supplementItems(db);
      recordStatements(db, []);
      await profile('p02', 'Abel Quinto');
      await profile('p03', 'Milo Danvers');
      const forThree: string[] = [];
      recordStatements(db, forThree);

      const items = await supplementItems(db);

      expect(items).toHaveLength(3);
      expect([forOne.length, forThree.length]).toStrictEqual([SECTION_QUERIES, SECTION_QUERIES]);
    });
  },
);
