import { and, asc, eq, or } from 'drizzle-orm';

import {
  boxScores,
  cases,
  events,
  followedPlayers,
  games,
  playerTeamChanges,
  statsSourceMappings,
  teamSourceRefs,
} from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { withdrawnEventCount } from '@/lib/events';
import { gameDay, gameDayStart, now, toEpochMs, toIsoDate } from '@/lib/time';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertHistoricalEvent } from '../factories/events';
import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertUnmappedPlayer } from '../factories/players';
import { insertValidCase } from '../factories/sensitivity';
import { BIRTHDAY, insertCalendarType, insertEventType } from '../factories/taxonomy';
import { firstRow, present } from '../rows';
import { citeEvent, settleCalculations, settleStatistics } from '../settled-statistics';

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
// season of the game that his birthday event is derived from.
const MEASURED_SEASON = '2024-25';
const CALENDAR_SEASON = '2026-27';
// The invented player whose lines, birthday and team he takes: born on 26 October, he
// plays for the team that the source calls 1, whose game of 26 October 2026 is his
// birthday game. His source reference is his own, so that no two instances map to one
// source player.
const SOURCE_PLAYER = 'p01';
const BIRTHDAY_MONTH = 10;
const BIRTHDAY_DAY = 26;
const BIRTHDAY_TEAM = '1';
const BIRTHDAY_GAME_DAY = toIsoDate('2026-10-26');
// When the derivation recorded the birthday event and its case: the start of 24 October
// 2026, US Eastern, two days before the game.
const BIRTHDAY_RECORDED_AT = new Date(gameDayStart(toIsoDate('2026-10-24')));
// The games of his team that season before that one, which he missed too, and the playing
// time threshold of a season without a line of his, its minimum.
const TEAM_GAMES_BEFORE_BIRTHDAY = 2;
const PLAYING_TIME_THRESHOLD_MINUTES = 15;
const DAY_MS = 86_400_000;
// The period that his request asks and its import covers, those of the factories' default.
const REQUEST_START_ON = '2023-10-24';
const REQUEST_END_ON = '2026-11-08';
// The pasted text that his request to do holds as a draft, and the device that typed it.
const DRAFT_TEXT = 'A research result pasted but not imported yet.';
const DRAFT_DEVICE = 'device-of-the-instance';

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Corwin Tallis ${key}`;

/**
 * The identifier of the research type of his request, import, valid case and historical
 * event: a validated type of the instance's own, so that no trend that a shared scenario
 * computes across every player's cases of a type, the media storm's, ever reads his case.
 */
const typeId = (key: InstanceKey): string => `own-type-${key}`;

/** The research types that his request asks and its import covers. */
const periodsOf = (key: InstanceKey) => [
  { eventTypeId: typeId(key), startOn: REQUEST_START_ON, endOn: REQUEST_END_ON },
];

/** The source reference of the player of the instance `key`. */
const sourceRef = (key: InstanceKey): string => `own-player-${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/**
 * Establishes his mapping as a confirmation leaves it (JOU-10): his source reference, the
 * birthday and the team that the source gives, and the instant of the read. Only then does
 * the source give him statistics, which it writes. He follows that team as `players.add`
 * leaves a player (CL-JOU-20): the current team and the first row of his team history,
 * entered when he was added, which the first read of his player file leaves as it is, since
 * it gives the same team. Gives his team.
 */
async function establishMapping(
  db: Database,
  { id: playerId, addedAt }: Readonly<{ id: string; addedAt: Date }>,
  key: InstanceKey,
) {
  const team = firstRow(
    await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, BIRTHDAY_TEAM)),
    'the team of his birthday game',
  );
  const establishedAt = new Date(now());
  await db
    .update(followedPlayers)
    .set({
      birthdayMonth: BIRTHDAY_MONTH,
      birthdayDay: BIRTHDAY_DAY,
      birthdayOrigin: 'stats_source',
      currentTeamId: team.id,
    })
    .where(eq(followedPlayers.id, playerId));
  await db.insert(playerTeamChanges).values({
    playerId,
    changedAt: addedAt,
    previousTeamId: null,
    newTeamId: team.id,
    origin: 'entered',
    gameId: null,
  });
  await db
    .update(statsSourceMappings)
    .set({
      status: 'established',
      sourcePlayerRef: sourceRef(key),
      establishedAt,
      playerFileTeamId: team.id,
      playerFileReadAt: establishedAt,
    })
    .where(eq(statsSourceMappings.playerId, playerId));
  // His lines are those of the invented player, under his own source reference.
  await insertBoxScores(db, { playerId, source: SOURCE_PLAYER, season: MEASURED_SEASON });
  await db
    .update(boxScores)
    .set({ sourcePlayerRef: sourceRef(key) })
    .where(eq(boxScores.playerId, playerId));
  return team.id;
}

/** His valid case and its historical event, measured at the first game of his copied lines (SEN-01, SEN-07). */
async function measureFirstGame(
  db: Database,
  { playerId, importId, key }: Readonly<{ playerId: string; importId: number; key: InstanceKey }>,
) {
  const measured = firstRow(
    await db
      .select({ id: games.id, tipOff: games.scheduledStartAt })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(eq(boxScores.playerId, playerId))
      .orderBy(asc(games.scheduledStartAt))
      .limit(1),
    'his first game',
  );
  const eventOn = gameDay(toEpochMs(measured.tipOff.getTime() - DAY_MS));
  const validCase = await insertValidCase(db, {
    playerId,
    measuredGameId: measured.id,
    eventOn,
    overrides: { eventTypeId: typeId(key), teamGamesMissedBefore: 0 },
  });
  const historicalEvent = await insertHistoricalEvent(db, {
    playerId,
    originImportId: importId,
    overrides: {
      eventTypeId: typeId(key),
      sheetEventTypeId: typeId(key),
      referenceDateOn: eventOn,
      caseId: validCase.id,
      description: `Every outlet covered the player on the same day, instance ${key}.`,
    },
  });
  await citeEvent(db, historicalEvent);
  await settleCalculations(db, { playerId, eventTypeId: typeId(key) });
  return { validCase, historicalEvent };
}

/** The game of his team on his birthday, which his birthday event is derived from. */
async function birthdayGame(db: Database, teamId: number) {
  const playsIn = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const rows = await db
    .select({ id: games.id, gameDayOn: games.gameDayOn })
    .from(games)
    .where(and(eq(games.season, CALENDAR_SEASON), eq(games.gameDayOn, BIRTHDAY_GAME_DAY), playsIn));
  return firstRow(rows, 'the game of his team on his birthday');
}

/**
 * His birthday event, derived from the calendar for his team's game of his birthday, and its
 * tracked case (ADR 0015, SEN-02), as a recalculation leaves it now that the game was played
 * without him: the lines of 2026-27 are published and none is his (CL-SEN-05).
 */
async function deriveBirthday(db: Database, playerId: string, teamId: number) {
  const type = await insertCalendarType(db);
  const missed = await birthdayGame(db, teamId);
  const computedAt = new Date(now());
  const trackedCase = firstRow(
    await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId: BIRTHDAY,
        origin: 'tracked',
        status: 'not_measurable',
        statusReason: 'derived_game_missed',
        referenceInstantOrigin: 'known_in_advance',
        measuredGameId: missed.id,
        teamGamesMissedBefore: TEAM_GAMES_BEFORE_BIRTHDAY,
        playingTimeThresholdMinutes: PLAYING_TIME_THRESHOLD_MINUTES,
        createdAt: BIRTHDAY_RECORDED_AT,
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
        referenceDateOn: missed.gameDayOn,
        description: 'The player plays on his birthday.',
        derivedGameId: missed.id,
        caseId: trackedCase.id,
        createdAt: BIRTHDAY_RECORDED_AT,
        updatedAt: BIRTHDAY_RECORDED_AT,
      })
      .returning(),
    'the calendar event written',
  );
  await settleCalculations(db, { playerId, eventTypeId: BIRTHDAY });
  return { trackedCase, calendarEvent };
}

/**
 * Writes the instance `key`: a validated research type of its own, `own-type-<key>`, which
 * every research row below names and which no shared scenario computes across players (the
 * media storm's trend does), the paused player `Corwin Tallis <key>`, mapped to a source
 * player of his own reference, born on 26 October and following the team of his lines,
 * his request imported with one valid case and its historical event, his birthday event
 * derived from the calendar for his team's game of 26 October 2026 with its tracked case,
 * and a request to do with the draft of its pasted result, his statistics and his
 * calculations as a pass of the scheduled tasks leaves them. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnPlayerToDelete> {
  await insertEventType(db, { id: typeId(key), name: `Type of the deletion player ${key}` });
  await insertLeagueSeason(db, MEASURED_SEASON);
  await insertLeagueSeason(db, CALENDAR_SEASON);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const teamId = await establishMapping(db, player, key);
  const request = await insertRequest(db, { playerId: player.id, types: periodsOf(key) });
  const imported = await insertImport(db, { request, covered: periodsOf(key) });
  const { validCase, historicalEvent } = await measureFirstGame(db, {
    playerId: player.id,
    importId: imported.id,
    key,
  });
  const { trackedCase, calendarEvent } = await deriveBirthday(db, player.id, teamId);
  const requestToDo = await insertRequest(db, {
    playerId: player.id,
    types: periodsOf(key),
    overrides: { kind: 'supplement' },
  });
  const saved = await saveDraft(db, {
    target: { kind: 'research_result', requestId: requestToDo.id },
    text: DRAFT_TEXT,
    updatedAt: toEpochMs(now()),
    knownWithdrawnEventCount: await withdrawnEventCount(db),
    originDevice: DRAFT_DEVICE,
  });
  if (!saved.ok) {
    throw new Error(`The draft of his request was refused: ${JSON.stringify(saved.error)}`);
  }
  await settleStatistics(db);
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
 * and a request to do with an import draft. His mapping is established, since only a
 * mapped player has statistics and a birthday (JOU-10). His player is paused, so that an instance
 * takes no place under `players.maxActive`, and a journey withdraws him from his page.
 */
export const ownPlayerToDelete: InstanceScenario<OwnPlayerToDelete> = {
  exists: isWritten,
  write,
};
