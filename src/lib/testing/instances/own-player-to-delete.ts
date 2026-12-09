import { asc, eq } from 'drizzle-orm';

import { boxScores, cases, events, followedPlayers, games } from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { gameDay, now, toEpochMs } from '@/lib/time';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertHistoricalEvent } from '../factories/events';
import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertUnmappedPlayer } from '../factories/players';
import { insertValidCase } from '../factories/sensitivity';
import { BIRTHDAY, insertCalendarType, insertEventType } from '../factories/taxonomy';
import { firstRow, present } from '../rows';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownPlayerToDelete` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnPlayerToDelete = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  request: Readonly<{ id: number; reference: string }>;
  imported: Readonly<{ id: number; sequenceNumber: number }>;
  requestToDo: Readonly<{ id: number; reference: string }>;
  historicalEvent: Readonly<{ id: number; description: string }>;
  calendarEvent: Readonly<{ id: number; description: string }>;
  validCase: Readonly<{ id: number }>;
  trackedCase: Readonly<{ id: number }>;
}>;

// The season of his valid case, copied from the first invented player's lines, and the
// season of the game that his birthday event awaits.
const MEASURED_SEASON = '2024-25';
const CALENDAR_SEASON = '2026-27';
const DAY_MS = 86_400_000;
// The pasted text that his request to do holds as a draft, and the device that typed it.
const DRAFT_TEXT = 'A research result pasted but not imported yet.';
const DRAFT_DEVICE = 'device-of-the-instance';

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Corwin Tallis ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/** His valid case and its historical event, measured at the first game of his copied lines (SEN-01, SEN-07). */
async function measureFirstGame(
  db: Database,
  { playerId, importId, key }: Readonly<{ playerId: string; importId: number; key: InstanceKey }>,
) {
  const [first] = await db
    .select({ id: games.id, tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(eq(boxScores.playerId, playerId))
    .orderBy(asc(games.scheduledStartAt))
    .limit(1);
  const measured = present(first ?? null, 'his first game');
  const eventOn = gameDay(toEpochMs(measured.tipOff.getTime() - DAY_MS));
  const validCase = await insertValidCase(db, { playerId, measuredGameId: measured.id, eventOn });
  const historicalEvent = await insertHistoricalEvent(db, {
    playerId,
    originImportId: importId,
    overrides: {
      referenceDateOn: eventOn,
      caseId: validCase.id,
      description: `Every outlet covered the player on the same day, instance ${key}.`,
    },
  });
  return { validCase, historicalEvent };
}

/** His birthday event, derived from the calendar, and its tracked case awaiting the first game of the calendar season (ADR 0015). */
async function deriveBirthday(db: Database, playerId: string) {
  const type = await insertCalendarType(db);
  const [first] = await db
    .select({ id: games.id, gameDayOn: games.gameDayOn })
    .from(games)
    .where(eq(games.season, CALENDAR_SEASON))
    .orderBy(asc(games.scheduledStartAt))
    .limit(1);
  const awaited = present(first ?? null, 'the first game of the calendar season');
  const computedAt = new Date(now());
  const trackedCase = firstRow(
    await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId: BIRTHDAY,
        origin: 'tracked',
        status: 'awaiting_game',
        statusReason: 'game_not_played_yet',
        referenceInstantOrigin: 'known_in_advance',
        measuredGameId: awaited.id,
        computedAt,
      })
      .returning(),
    'the tracked case written',
  );
  const calendarEvent = firstRow(
    await db
      .insert(events)
      .values({
        playerId,
        eventTypeId: BIRTHDAY,
        sheetEventTypeId: BIRTHDAY,
        sheetVersionNumber: present(type.currentVersionNumber, 'the version of the birthday sheet'),
        origin: 'calendar',
        referenceDateOn: awaited.gameDayOn,
        description: 'The player plays on his birthday.',
        derivedGameId: awaited.id,
        caseId: trackedCase.id,
      })
      .returning(),
    'the calendar event written',
  );
  return { trackedCase, calendarEvent };
}

/**
 * Writes the instance `key`: the paused player `Corwin Tallis <key>`, his request imported
 * with one valid case and its historical event, his birthday event derived from the
 * calendar with its tracked case, and a request to do with the draft of its pasted result.
 * Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnPlayerToDelete> {
  await insertEventType(db);
  await insertLeagueSeason(db, MEASURED_SEASON);
  await insertLeagueSeason(db, CALENDAR_SEASON);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  await insertBoxScores(db, { playerId: player.id, source: 'p01', season: MEASURED_SEASON });
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  const { validCase, historicalEvent } = await measureFirstGame(db, {
    playerId: player.id,
    importId: imported.id,
    key,
  });
  const { trackedCase, calendarEvent } = await deriveBirthday(db, player.id);
  const requestToDo = await insertRequest(db, {
    playerId: player.id,
    overrides: { kind: 'supplement' },
  });
  const saved = await saveDraft(db, {
    target: { kind: 'research_result', requestId: requestToDo.id },
    text: DRAFT_TEXT,
    updatedAt: toEpochMs(now()),
    knownWithdrawnEventCount: null,
    originDevice: DRAFT_DEVICE,
  });
  if (!saved.ok) {
    throw new Error(`The draft of his request was refused: ${JSON.stringify(saved.error)}`);
  }
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    request: { id: request.id, reference: request.reference },
    imported: { id: imported.id, sequenceNumber: imported.sequenceNumber },
    requestToDo: { id: requestToDo.id, reference: requestToDo.reference },
    historicalEvent: { id: historicalEvent.id, description: historicalEvent.description },
    calendarEvent: { id: calendarEvent.id, description: calendarEvent.description },
    validCase: { id: validCase.id },
    trackedCase: { id: trackedCase.id },
  };
}

/**
 * A per-caller scenario (TRV-76, JOU-24, CA-JOU-16): a paused player with rows of every
 * kind, which a journey withdraws from his page and deletes after two confirmations
 * without touching any other journey or device: a historical event and its valid case,
 * a birthday event derived from the calendar with its tracked case, a request imported
 * and a request to do with an import draft. His player is paused, so that an instance
 * takes no place under `players.maxActive`, and a journey withdraws him from his page.
 */
export const ownPlayerToDelete: InstanceScenario<OwnPlayerToDelete> = {
  exists: isWritten,
  write,
};
