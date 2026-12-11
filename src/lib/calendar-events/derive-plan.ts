// The plan of a player's calendar derivation (CL-TAX-19, data model events-and-cases
// section 2.3): for one calendar-derived type and one run, the events to create and those
// to drop with their reasons, read from stored data and writing nothing, which the run and
// the birthday-change preview share.
import 'server-only';

import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';

import { events, eventTypes, followedPlayers, games as storedGames } from '@/lib/db';
import { coveredSeasons, firstCoveredSeason, seasonSpans, team } from '@/lib/games';
import { birthdayGames, formerTeamGames, gamesToDerive, teamGames } from '@/lib/stats-engine';
import { toEpochMs, toIsoDate } from '@/lib/time';

import type { DerivationDropReason } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { CalendarDescription } from '@/lib/events';
import type { CalendarInputs } from '@/lib/games';
import type {
  Birthday,
  CaseId,
  DerivedGame,
  FormerTeamGame,
  GameId,
  SeasonSpan,
} from '@/lib/stats-engine';
import type { EpochMs, IsoDate } from '@/lib/time';

type Reader = Database | Transaction;

/** A calendar-derived type's mark: the rule that derives its games (CL-TAX-18, CL-TAX-20). */
type CalendarMark = NonNullable<(typeof eventTypes.$inferSelect)['calendarDerivation']>;

/** A validated calendar-derived type, with its sheet version in force (CL-TAX-20, CL-TAX-22). */
export type DerivedType = Readonly<{ id: string; mark: CalendarMark; versionNumber: number }>;

/**
 * What a derivation reads of the stored seasons (CL-STA-22, STA-48): the span of each, and
 * those whose coverage is not "not covered", which lists the season in progress and the
 * coming one.
 */
export type ScheduleFrame = Readonly<{
  seasons: readonly SeasonSpan[];
  coveredSeasons: readonly string[];
}>;

/** A followed player as the plan reads him: his name, his birthday and his inputs. */
type PlanPlayer = Readonly<{
  id: string;
  displayName: string;
  birthday: Birthday | null;
  inputs: CalendarInputs;
}>;

/**
 * A run of one player as the plan reads it (CL-TAX-19): a full run, or a regular one with
 * the instant of his previous run, null when he was never derived, and his next game,
 * null when none is scheduled; `hasMappingChanged` when its request holds that cause.
 */
export type PlanRun = Readonly<{ at: EpochMs; hasMappingChanged: boolean }> &
  (
    | Readonly<{ kind: 'full' }>
    | Readonly<{ kind: 'regular'; previousRunAt: EpochMs | null; nextGameId: GameId | null }>
  );

/** What a plan is drawn for: a player, a type, a run and the seasons. */
type PlanQuery = Readonly<{
  player: PlanPlayer;
  type: DerivedType;
  run: PlanRun;
  frame: ScheduleFrame;
}>;

/** An event to create, on the day of its derived game, with its template description (CL-DSN-20). */
export type Creation = Readonly<{
  gameId: GameId;
  gameDayOn: IsoDate;
  description: CalendarDescription;
}>;

/** An event to drop with its case, why, and whether its game had started (CL-SEN-25). */
export type Drop = Readonly<{
  eventId: number;
  caseId: CaseId | null;
  reason: DerivationDropReason;
  hasStarted: boolean;
}>;

/**
 * The plan of one player and type: a wait while the stored spans cannot tell the season
 * of a game the rule needs, or a former team's name is not stored for the season of its
 * game; otherwise the events to create, those to drop, and those to give the type's
 * version in force (CL-TAX-19, CL-TAX-22).
 */
type TypePlan =
  | Readonly<{ kind: 'wait' }>
  | Readonly<{
      kind: 'ready';
      creations: readonly Creation[];
      drops: readonly Drop[];
      restamps: readonly number[];
    }>;

/** The columns of his row that a derivation reads (CL-JOU-05, CL-JOU-16, CL-TAX-19). */
export const PLAYER_FACTS = {
  status: followedPlayers.status,
  displayName: followedPlayers.displayName,
  birthdayMonth: followedPlayers.birthdayMonth,
  birthdayDay: followedPlayers.birthdayDay,
  lastDerivedAt: followedPlayers.lastCalendarDerivationAt,
};

const WAIT: TypePlan = { kind: 'wait' };

/** His birthday from the two columns that the schema sets or clears together (CL-JOU-16). */
export function birthdayOf(
  row: Readonly<{ birthdayMonth: number | null; birthdayDay: number | null }>,
): Birthday | null {
  return row.birthdayMonth === null || row.birthdayDay === null
    ? null
    : { month: row.birthdayMonth, day: row.birthdayDay };
}

/**
 * The validated calendar-derived types, or only `typeId` when it is one (CL-TAX-19,
 * CL-TAX-20): a proposed or withdrawn type derives nothing and drops nothing. Their rows
 * are locked for share, so that in a transaction a withdrawal or a change of the type
 * waits for it, and it reads the type as a change committed meanwhile leaves it. The lock
 * order of a derivation: the player's row, then the types' rows in ascending id, then the
 * events' rows, then the cases' rows; a write of a type locks its own row first and no
 * player's row, so the two cannot wait for each other.
 */
export async function derivedTypes(
  db: Reader,
  typeId: string | null,
): Promise<readonly DerivedType[]> {
  return db
    .select({
      id: eventTypes.id,
      mark: sql<CalendarMark>`${eventTypes.calendarDerivation}`,
      // A validated type has its sheet's version (event_types_validated_sheet_check).
      versionNumber: sql<number>`${eventTypes.currentVersionNumber}`,
    })
    .from(eventTypes)
    .where(
      and(
        isNotNull(eventTypes.calendarDerivation),
        eq(eventTypes.status, 'validated'),
        typeId === null ? undefined : eq(eventTypes.id, typeId),
      ),
    )
    .orderBy(eventTypes.id)
    .for('share');
}

/**
 * The seasons as a derivation at `at` reads them (CL-STA-22, CL-STA-24, STA-48), or null
 * while the statistics source is not configured, when no coverage can be read.
 */
export async function scheduleFrame(db: Reader, at: EpochMs): Promise<ScheduleFrame | null> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return null;
  }
  const stored = await coveredSeasons(db, { at, firstCoveredSeason: first.value });
  return {
    seasons: await seasonSpans(db),
    coveredSeasons: stored
      .filter(({ coverage }) => coverage !== 'not_covered')
      .map(({ season }) => season),
  };
}

/** His calendar-derived events of the type, in ascending id, each with its derived game as stored now. */
async function derivedEvents(db: Reader, query: PlanQuery) {
  return db
    .select({
      id: events.id,
      caseId: events.caseId,
      referenceDateOn: events.referenceDateOn,
      createdAt: events.createdAt,
      versionNumber: events.sheetVersionNumber,
      gameId: storedGames.id,
      status: storedGames.status,
      gameDayOn: storedGames.gameDayOn,
      startAt: storedGames.scheduledStartAt,
      scheduleChangedAt: storedGames.scheduleChangedAt,
    })
    .from(events)
    .innerJoin(storedGames, eq(storedGames.id, events.derivedGameId))
    .where(
      and(
        eq(events.playerId, query.player.id),
        eq(events.eventTypeId, query.type.id),
        eq(events.origin, 'calendar'),
      ),
    )
    .orderBy(asc(events.id));
}

type DerivedEvent = Awaited<ReturnType<typeof derivedEvents>>[number];

/**
 * The qualifying games that `run` derives (CL-TAX-19): a player that a regular run meets
 * before he was ever derived gets every started game, as in a full run, and his next game
 * when it qualifies, so that it is not left to a run after its tip-off (CL-SUI-14).
 */
function toDerive<Game extends DerivedGame>(qualifying: readonly Game[], run: PlanRun) {
  const { at } = run;
  if (run.kind === 'full') {
    return gamesToDerive(qualifying, { kind: 'full', at });
  }
  const { previousRunAt, nextGameId } = run;
  return previousRunAt === null
    ? [
        ...gamesToDerive(qualifying, { kind: 'full', at }),
        ...gamesToDerive(qualifying, { kind: 'regular', at, previousRunAt: at, nextGameId }),
      ]
    : gamesToDerive(qualifying, { kind: 'regular', at, previousRunAt, nextGameId });
}

/**
 * Whether the derived game of `event` is still one of his team games, the team he belongs
 * to at its start playing it (CL-STA-05, CL-JOU-03).
 */
function isTeamGame(inputs: CalendarInputs, event: DerivedEvent): boolean {
  const game = inputs.games.filter(({ id }) => id === event.gameId);
  return teamGames(inputs, game, toEpochMs(event.startAt.getTime() - 1)).length > 0;
}

/**
 * Why the game of `event` no longer qualifies (CL-TAX-19, CL-TEL-21): the changed mapping
 * whenever the run's request holds that cause; else the game canceled; postponed, or moved
 * to another day; no longer his team's at its start; and else, the game still his team's
 * on its day, for a birthday his corrected birthday, and for a former team a change of its
 * opponent when its schedule changed since the event was derived, his corrected team
 * history otherwise.
 */
function reasonOf(event: DerivedEvent, query: PlanQuery): DerivationDropReason {
  if (query.run.hasMappingChanged) {
    return 'mapping_changed';
  }
  if (event.status === 'canceled') {
    return 'game_canceled';
  }
  if (event.status === 'postponed' || event.gameDayOn !== event.referenceDateOn) {
    return 'date_changed';
  }
  if (!isTeamGame(query.player.inputs, event)) {
    return 'player_left_team';
  }
  if (query.type.mark === 'birthday') {
    return 'birthday_corrected';
  }
  return event.scheduleChangedAt.getTime() > event.createdAt.getTime()
    ? 'opponent_changed'
    : 'team_history_corrected';
}

/**
 * The description of the event of `derived` (CL-DSN-20): his name, and for a reunion the
 * former team's name in the season of its game, or null while that season lists none.
 */
async function descriptionOf(
  db: Reader,
  player: PlanPlayer,
  derived: DerivedGame | FormerTeamGame,
): Promise<CalendarDescription | null> {
  if (!('formerTeamId' in derived)) {
    return { template: 'birthday', player: player.displayName };
  }
  // Every derived game is one of his stored games, which carry their season.
  const season = player.inputs.games.find(({ id }) => id === derived.game.id)?.season ?? '';
  const former = await team(db, derived.formerTeamId, season);
  return former === null
    ? null
    : {
        template: 'former_team',
        player: player.displayName,
        team: `${former.location} ${former.name}`,
      };
}

/** The events to create for `derived`, or null when a description cannot be written. */
async function creationsOf(
  db: Reader,
  player: PlanPlayer,
  derived: readonly (DerivedGame | FormerTeamGame)[],
): Promise<readonly Creation[] | null> {
  const creations: Creation[] = [];
  for (const game of derived) {
    const description = await descriptionOf(db, player, game);
    if (description === null) {
      return null;
    }
    creations.push({
      gameId: game.game.id,
      gameDayOn: toIsoDate(game.game.gameDayOn),
      description,
    });
  }
  return creations;
}

/**
 * What `query.run` changes of his `stored` events (CL-TAX-19, CL-SEN-25, CL-TAX-22): it
 * drops those whose game is not among the `qualifying`, when the game has not started
 * and, for a full run only, when it has; a full run gives those it keeps the type's
 * version in force.
 */
function changesOf(
  stored: readonly DerivedEvent[],
  qualifying: ReadonlySet<GameId>,
  query: PlanQuery,
): Pick<Extract<TypePlan, { kind: 'ready' }>, 'drops' | 'restamps'> {
  const { run, type } = query;
  const hasStarted = (event: DerivedEvent) => event.startAt.getTime() <= run.at;
  const isKept = (event: DerivedEvent) =>
    qualifying.has(event.gameId) || (run.kind === 'regular' && hasStarted(event));
  const drops = stored
    .filter((event) => !isKept(event))
    .map((event) => ({
      eventId: event.id,
      caseId: event.caseId,
      reason: reasonOf(event, query),
      hasStarted: hasStarted(event),
    }));
  const restamps = stored
    .filter((event) => run.kind === 'full' && isKept(event))
    .filter(({ versionNumber }) => versionNumber !== type.versionNumber)
    .map(({ id }) => id);
  return { drops, restamps };
}

/**
 * The plan of `query.run` for `query.player` and `query.type` (CL-TAX-19, CL-SUI-14,
 * CL-SEN-25, data model events-and-cases section 2.3): his qualifying games under the
 * rule of the type, from his stored games and seasons; the games that the run derives and
 * that have no event yet; his events whose game no longer qualifies, dropped when the game
 * has not started, and, by a full run only, when it has; and, for a full run, his kept
 * events whose sheet version is not the type's in force, which a substantive change of
 * the type leaves.
 */
export async function planType(db: Reader, query: PlanQuery): Promise<TypePlan> {
  const { player, type, run } = query;
  const schedule = { ...query.frame, games: player.inputs.games };
  const qualifying =
    type.mark === 'birthday'
      ? birthdayGames({ ...player.inputs, birthday: player.birthday }, schedule)
      : formerTeamGames(player.inputs, schedule);
  if (!qualifying.ok) {
    return WAIT;
  }
  const stored = await derivedEvents(db, query);
  const derived = new Set(stored.map(({ gameId }) => gameId));
  const fresh = toDerive(qualifying.games, run).filter(({ game }) => !derived.has(game.id));
  const creations = await creationsOf(db, player, fresh);
  if (creations === null) {
    return WAIT;
  }
  const qualifies = new Set(qualifying.games.map(({ game }) => game.id));
  return { kind: 'ready', creations, ...changesOf(stored, qualifies, query) };
}
