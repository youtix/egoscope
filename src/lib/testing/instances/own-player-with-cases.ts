import { and, eq } from 'drizzle-orm';

import { boxScores, followedPlayers, games, statsSourceMappings } from '@/lib/db';
import { addDays, now, toIsoDate } from '@/lib/time';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertEventSource, insertHistoricalEvent } from '../factories/events';
import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertUnmappedPlayer } from '../factories/players';
import { insertValidCase } from '../factories/sensitivity';
import { insertEventType } from '../factories/taxonomy';
import { firstRow } from '../rows';
import { settleCalculations, settleStatistics } from '../settled-statistics';

import type { ImportRow } from '../factories/backtests';
import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';
import type { IsoDate } from '@/lib/time';

/** What `ownPlayerWithCases` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnPlayerWithCases = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  eventType: Readonly<{ id: string; name: string }>;
  cases: readonly Readonly<{ id: number; gameDay: string }>[];
}>;

const SEASON = '2024-25';
// The invented player whose lines he takes, under a source reference of his own, so that no
// two instances map to one source player.
const SOURCE_PLAYER = 'p02';
// The US dates of the games that the cases are measured at, in their order. His first game
// of the season is left out: with these five, his verdict is "possible", and "inconclusive"
// once one of them is excluded.
const GAME_DAYS = ['2024-10-28', '2024-11-03', '2024-11-09', '2024-11-12', '2024-11-18'].map(
  (day) => toIsoDate(day),
);
// The period that his request asks and its import covers.
const REQUEST_START_ON = '2023-10-24';
const REQUEST_END_ON = '2026-11-08';

// The birthday that the source gives him, on which no league plays: while the birthday type
// is validated, a player without a recorded birthday has an empty profile of it (SEN-33),
// and with one he has none before a game of his birthday.
const BIRTHDAY_MONTH = 8;
const BIRTHDAY_DAY = 14;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Alaric Penhale ${key}`;

/**
 * The identifier of the research type of the instance `key`, of its own: a shared trend
 * never reads his cases, and `own-type-<key>` is taken by the player to delete.
 */
const typeId = (key: InstanceKey): string => `own-cases-${key}`;

/** The source reference of the player of the instance `key`. */
const sourceRef = (key: InstanceKey): string => `own-player-with-cases-${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/** Establishes his mapping under his own reference, with his birthday, and writes the lines of the invented player under it. */
async function establishMapping(db: Database, playerId: string, key: InstanceKey): Promise<void> {
  await db
    .update(followedPlayers)
    .set({
      birthdayMonth: BIRTHDAY_MONTH,
      birthdayDay: BIRTHDAY_DAY,
      birthdayOrigin: 'stats_source',
    })
    .where(eq(followedPlayers.id, playerId));
  await db
    .update(statsSourceMappings)
    .set({ status: 'established', sourcePlayerRef: sourceRef(key), establishedAt: new Date(now()) })
    .where(eq(statsSourceMappings.playerId, playerId));
  await insertBoxScores(db, { playerId, source: SOURCE_PLAYER, season: SEASON });
  await db
    .update(boxScores)
    .set({ sourcePlayerRef: sourceRef(key) })
    .where(eq(boxScores.playerId, playerId));
}

/** The game of his lines on the US date `day`. */
async function gameOfDay(db: Database, playerId: string, day: IsoDate): Promise<number> {
  const rows = await db
    .select({ id: games.id })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, playerId), eq(games.gameDayOn, day)));
  return firstRow(rows, `his game of ${day}`).id;
}

/** What a case of his is measured at, and the import that recorded its event. */
type Measured = Readonly<{
  imported: ImportRow;
  key: InstanceKey;
  gameId: number;
  gameDay: IsoDate;
}>;

/**
 * His valid case at one game, with the historical event of the day before it and the event's
 * one source, published that day. The team games missed before are 0, as a recalculation
 * writes them, since he played the game before.
 */
async function measureCase(db: Database, { imported, key, gameId, gameDay }: Measured) {
  const { playerId } = imported;
  const eventOn = addDays(gameDay, -1);
  const validCase = await insertValidCase(db, {
    playerId,
    measuredGameId: gameId,
    eventOn,
    overrides: { eventTypeId: typeId(key), teamGamesMissedBefore: 0 },
  });
  const event = await insertHistoricalEvent(db, {
    playerId,
    originImportId: imported.id,
    overrides: {
      eventTypeId: typeId(key),
      sheetEventTypeId: typeId(key),
      referenceDateOn: eventOn,
      caseId: validCase.id,
    },
  });
  const url = `https://news.example.com/own-player-with-cases/${key}/${eventOn}`;
  await insertEventSource(db, {
    playerEventId: event.id,
    overrides: { url, cleanedUrl: url, publicationDateOn: eventOn, addedByImportId: imported.id },
  });
  return { id: validCase.id, gameDay };
}

/**
 * Writes the instance `key`: a validated research type of its own, `own-cases-<key>`, the
 * paused player `Alaric Penhale <key>`, mapped to a source player of his own reference with
 * the lines of an invented player of 2024-25, his request imported, five historical events
 * with their sources and the valid case of each, the profile and trend of the type as a
 * calculation would leave them, with no recalculation job, and his statistics as a finished
 * update leaves them. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnPlayerWithCases> {
  const eventType = await insertEventType(db, {
    id: typeId(key),
    name: `Type of the player with cases ${key}`,
  });
  await insertLeagueSeason(db, SEASON);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  await establishMapping(db, player.id, key);
  const periods = [{ eventTypeId: eventType.id, startOn: REQUEST_START_ON, endOn: REQUEST_END_ON }];
  const request = await insertRequest(db, { playerId: player.id, types: periods });
  const imported = await insertImport(db, { request, covered: periods });
  const written: OwnPlayerWithCases['cases'][number][] = [];
  for (const gameDay of GAME_DAYS) {
    const gameId = await gameOfDay(db, player.id, gameDay);
    written.push(await measureCase(db, { imported, key, gameId, gameDay }));
  }
  await settleCalculations(db, { playerId: player.id, eventTypeId: eventType.id });
  await settleStatistics(db);
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    eventType: { id: eventType.id, name: eventType.name },
    cases: written,
  };
}

/**
 * A per-caller scenario (TRV-76, SEN-17): a paused player with five valid cases of one type
 * of his own, whose "possible" verdict a journey turns "inconclusive" by excluding one,
 * without touching any other journey or device. His player is paused, so that an instance
 * takes no place under `players.maxActive`.
 */
export const ownPlayerWithCases: InstanceScenario<OwnPlayerWithCases> = {
  exists: isWritten,
  write,
};
