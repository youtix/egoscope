import { eq } from 'drizzle-orm';

import { backtestRequestEvents, followedPlayers, games, playerTeamChanges, teams } from '@/lib/db';
import { gameDay, now, toEpochMs, userDay } from '@/lib/time';

import { insertRequest } from '../factories/backtests';
import { insertDetectedEvent } from '../factories/events';
import { insertLeagueSeason } from '../factories/games';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType, MEDIA_STORM } from '../factories/taxonomy';
import { firstRow } from '../rows';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

type OwnPlayer = Readonly<{ id: string; name: string; status: 'paused' }>;
type OwnRequest = Readonly<{ id: number; reference: string }>;
type OwnEvent = Readonly<{ id: number; description: string }>;

/** What `ownDetectionRequest` wrote under one key: two requests to do born of a detection. */
export type OwnDetectionRequest = Readonly<{
  eventType: Readonly<{ id: string; name: string }>;
  /** The urgent request: an event whose game was played and one whose game is upcoming. */
  urgent: Readonly<{
    player: OwnPlayer;
    request: OwnRequest;
    playedEvent: OwnEvent;
    upcomingEvent: OwnEvent;
  }>;
  /** The request that is not urgent: its one event's game was played. */
  settled: Readonly<{ player: OwnPlayer; request: OwnRequest; playedEvent: OwnEvent }>;
}>;

// The season of the games, which the league's scenarios store too: its row is written once.
const SEASON = '2026-27';
// The first day of the period that each request asks: it ends on the day of the seed, so that
// a result pasted for the request may hold an event of these last days.
const PERIOD_START = '2023-10-24';
// The ages and leads of the rows before and after the clock of the seed: the players joined
// their team a month ago; the first game started a day ago and the second starts in three;
// the event of the played game became public before the first game, that of the upcoming one
// between the two.
const HOUR_MS = 3_600_000;
const HOURS_PER_DAY = 24;
const DAY_MS = HOURS_PER_DAY * HOUR_MS;
const TEAM_JOINED_AGE_DAYS = 30;
const UPCOMING_GAME_LEAD_DAYS = 3;
const PLAYED_REFERENCE_AGE_DAYS = 2;
const UPCOMING_REFERENCE_AGE_HOURS = 12;
const TEAM_JOINED_AGE_MS = TEAM_JOINED_AGE_DAYS * DAY_MS;
const PLAYED_GAME_AGE_MS = DAY_MS;
const UPCOMING_GAME_LEAD_MS = UPCOMING_GAME_LEAD_DAYS * DAY_MS;
const PLAYED_REFERENCE_AGE_MS = PLAYED_REFERENCE_AGE_DAYS * DAY_MS;
const UPCOMING_REFERENCE_AGE_MS = UPCOMING_REFERENCE_AGE_HOURS * HOUR_MS;

/** The names of the two invented players of the instance `key`. */
const urgentName = (key: InstanceKey): string => `Elias Fenwick ${key}`;
const settledName = (key: InstanceKey): string => `Jonas Wetherby ${key}`;

/** Whether the players of the instance `key` are in `db`: one transaction writes both. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, urgentName(key)));
  return players.length > 0;
}

/** A team of the instance's own, with no season row, so that no list of teams offers it. */
async function insertTeam(db: Database, abbreviation: string, name: string): Promise<number> {
  const rows = await db.insert(teams).values({ abbreviation, name }).returning({ id: teams.id });
  return firstRow(rows, `the team ${abbreviation}`).id;
}

/**
 * The two games of the instance `key` between the players' team and another of their own,
 * the first started a day before the seed and the second three days after it, neither final,
 * once the season is written; gives the players' team.
 */
async function insertTeamAndGames(db: Database, key: InstanceKey): Promise<number> {
  await insertLeagueSeason(db, SEASON);
  const teamId = await insertTeam(db, `H${key}`, `Gullhaven Otters ${key}`);
  const opponentId = await insertTeam(db, `A${key}`, `Marrow Bay Kestrels ${key}`);
  const at = now();
  const starts = [at - PLAYED_GAME_AGE_MS, at + UPCOMING_GAME_LEAD_MS];
  await db.insert(games).values(
    starts.map((start, index) => ({
      statsSource: 'sportsdataverse_espn' as const,
      sourceGameRef: `own-detection-${key}-${String(index + 1)}`,
      season: SEASON,
      phase: 'regular_season' as const,
      status: 'scheduled' as const,
      scheduledStartAt: new Date(start),
      gameDayOn: gameDay(toEpochMs(start)),
      homeTeamId: teamId,
      awayTeamId: opponentId,
      lastFetchedAt: new Date(at),
      scheduleChangedAt: new Date(at),
    })),
  );
  return teamId;
}

/** A paused player of the team, with his request to do born of a detection. */
async function insertPlayerRequest(
  db: Database,
  { name, teamId }: Readonly<{ name: string; teamId: number }>,
): Promise<Readonly<{ player: OwnPlayer; request: OwnRequest }>> {
  const player = await insertUnmappedPlayer(db, { displayName: name, status: 'paused' });
  await db.insert(playerTeamChanges).values({
    playerId: player.id,
    changedAt: new Date(now() - TEAM_JOINED_AGE_MS),
    previousTeamId: null,
    newTeamId: teamId,
    origin: 'entered',
  });
  const request = await insertRequest(db, {
    playerId: player.id,
    types: [{ eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: userDay(now(), 'UTC') }],
    overrides: { trigger: 'detection' },
  });
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    request: { id: request.id, reference: request.reference },
  };
}

/** A detected media storm of the request's player, public `age` before the seed, attached to it. */
async function attachEvent(
  db: Database,
  { player, request }: Readonly<{ player: OwnPlayer; request: OwnRequest }>,
  { age, description }: Readonly<{ age: number; description: string }>,
): Promise<OwnEvent> {
  const event = await insertDetectedEvent(db, {
    playerId: player.id,
    overrides: { referenceAt: new Date(now() - age), description },
  });
  await db
    .insert(backtestRequestEvents)
    .values({ backtestRequestId: request.id, playerEventId: event.id });
  return { id: event.id, description };
}

/**
 * Writes the instance `key`: the shared media storm, two teams and two games of its own,
 * and two paused players of one team, each with a request to do born of a detection. The
 * first request carries an event whose game was played and one whose game is upcoming, so it
 * is urgent; the second carries a single event whose game was played, so it is not. A player
 * has one request to do at most, and one upcoming event makes a request urgent. Answers what
 * a journey reads and opens.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnDetectionRequest> {
  const eventType = await insertEventType(db);
  const teamId = await insertTeamAndGames(db, key);
  const urgent = await insertPlayerRequest(db, { name: urgentName(key), teamId });
  const playedEvent = await attachEvent(db, urgent, {
    age: PLAYED_REFERENCE_AGE_MS,
    description: `Local papers reported a quarrel at practice (${key}).`,
  });
  const upcomingEvent = await attachEvent(db, urgent, {
    age: UPCOMING_REFERENCE_AGE_MS,
    description: `A trade rumor filled the sports pages (${key}).`,
  });
  const settled = await insertPlayerRequest(db, { name: settledName(key), teamId });
  const settledEvent = await attachEvent(db, settled, {
    age: PLAYED_REFERENCE_AGE_MS,
    description: `Reporters questioned his fitness all week (${key}).`,
  });
  return {
    eventType: { id: eventType.id, name: eventType.name },
    urgent: { ...urgent, playedEvent, upcomingEvent },
    settled: { ...settled, playedEvent: settledEvent },
  };
}

/**
 * A per-caller scenario (TRV-76, BKT-18, CA-BKT-11, IMP-27): requests to do born of a
 * detection, with the events attached to them, which a journey reads, or imports a result
 * for, without touching any other journey's rows. Its players are paused, so that an instance
 * takes no place under `players.maxActive`, and its teams have no season row, so that no list
 * of teams offers them and no other world's game is theirs.
 */
export const ownDetectionRequest: InstanceScenario<OwnDetectionRequest> = {
  exists: isWritten,
  write,
};
