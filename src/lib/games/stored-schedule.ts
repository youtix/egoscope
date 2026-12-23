// What the reads of queries.ts and expected-games.ts and the indicators share: the stored
// games and box-score lines as the statistics core reads them, the season spans read from a
// few aggregates, and the pure steps that turn stored rows into the core's inputs (STA-43:
// stored data only, the statistics source is never asked).
import 'server-only';

import { and, asc, eq, gt, inArray, or, sql } from 'drizzle-orm';

import { boxScores, games, playerTeamChanges, series } from '@/lib/db';
import { err, ok } from '@/lib/result';
import {
  classifyGame,
  performanceIndex,
  phaseState,
  seasonOfDate,
  seasonSpan,
  teamMembership,
  teamRecord,
  verifyBoxScore,
} from '@/lib/stats-engine';
import { gameDay, toEpochMs } from '@/lib/time';

import type { BoxScoreRow, GameRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  BaselineGame,
  BoxScoreLine,
  GameId,
  IndicatorLine,
  LinesGame,
  NextGameCandidate,
  PhaseSeries,
  PhaseState,
  PlayerGame,
  PlayerId,
  PlayerLine,
  SeasonSchedule,
  SeasonSpan,
  SeasonSpanInput,
  TeamGame,
  TeamId,
  TeamStint,
  TeamWinLossRecord,
} from '@/lib/stats-engine';
import type { EpochMs, IsoDate } from '@/lib/time';

/** A connection or the caller's transaction, to read through. */
export type Reader = Database | Transaction;

/**
 * A stored game as the statistics core reads it (STA-05, STA-31, CL-STA-14): its season,
 * its overtimes, null when unknown, and the last instant its schedule changed (STA-28).
 */
export type StoredGame = NextGameCandidate &
  LinesGame &
  Readonly<{ season: string; overtimeCount: number | null; scheduleChangedAt: EpochMs }>;

/** One season's stored schedule as phaseState reads it, its games as stored games (CL-STA-18). */
export type StoredSchedule = Readonly<{
  games: readonly StoredGame[];
  series: readonly PhaseSeries[];
  hasLaterSeasonGame: boolean;
}>;

/** His box-score lines and his stints with teams (CL-STA-05). */
export type Membership = Readonly<{ stints: readonly TeamStint[]; lines: readonly PlayerLine[] }>;

/** His membership, each line with the US day and the overtimes of its game (CL-STA-05). */
export type IndicatorMembership = Membership & Readonly<{ lines: readonly IndicatorLine[] }>;

/** The stored spans cannot tell the season of a day, whose two candidate seasons these are (CL-STA-28). */
type ScheduleNotRead = Readonly<{
  kind: 'schedule_not_read';
  candidates: readonly [string, string];
}>;

/** A season's coverage by the source (STA-45, CL-STA-22): pending while its games are not read. */
export type SeasonCoverage = 'covered' | 'not_covered' | 'pending';

/** What a coverage read needs: the instant asked about and the first season the source covers. */
export type CoverageQuery = Readonly<{ at: EpochMs; firstCoveredSeason: string }>;

/** What the coverage of one stored season is read from (CL-STA-22). */
export type SeasonRead = Readonly<{
  season: string;
  phasesWithLines: readonly string[];
  coverageFetchedAt: Date | null;
}>;

/**
 * The frame of a coverage read: the spans, the day asked about and, between seasons while
 * its schedule is not stored, the coming season (CL-STA-30).
 */
export type CoverageContext = CoverageQuery &
  Readonly<{ spans: readonly SeasonSpan[]; todayOn: IsoDate; coming: string | null }>;

// Neither postponed games without a make-up nor canceled games count (CL-STA-17).
const COUNTED = sql`${games.status} NOT IN ('postponed', 'canceled')`;
// A season is named by its first year, then the last two digits of the next: 2024-25.
const YEAR_LENGTH = 4;
const CENTURY = 100;
const SHORT_YEAR_DIGITS = 2;

/** The instant of a `timestamptz` read back, in epoch milliseconds (TRV-68). */
export const instant = (at: Date): EpochMs => toEpochMs(at.getTime());

/** The season `offset` seasons after `season` (STA-48): 2025-26 for 2024-25 and 1, 2023-24 for -1. */
export function seasonFrom(season: string, offset: number): string {
  const year = Number(season.slice(0, YEAR_LENGTH)) + offset;
  return `${String(year)}-${String((year + 1) % CENTURY).padStart(SHORT_YEAR_DIGITS, '0')}`;
}

/** A stored game row as the core reads it, its instants in epoch milliseconds (STA-05, STA-31). */
export function storedGame(row: GameRow): StoredGame {
  const { homeScore: home, awayScore: away, consolidatedAt } = row;
  return {
    ...row,
    finalScore: home === null || away === null ? null : { home, away },
    scheduledStartAt: instant(row.scheduledStartAt),
    consolidatedAt: consolidatedAt === null ? null : instant(consolidatedAt),
    scheduleChangedAt: instant(row.scheduleChangedAt),
  };
}

/** Every stored game of `ofSeasons`, of every phase and status (STA-05, STA-43). */
export async function gamesOf(
  db: Reader,
  ofSeasons: readonly string[],
): Promise<readonly StoredGame[]> {
  const rows = await db.select().from(games).where(inArray(games.season, ofSeasons));
  return rows.map((row) => storedGame(row));
}

/** One season's stored schedule, with whether a game of a later season is stored (CL-STA-18). */
export async function scheduleOf(db: Reader, season: string): Promise<StoredSchedule> {
  const later = await db
    .select({ id: games.id })
    .from(games)
    .where(gt(games.season, season))
    .limit(1);
  return {
    games: await gamesOf(db, [season]),
    series: await db.select().from(series).where(eq(series.season, season)),
    hasLaterSeasonGame: later.length > 0,
  };
}

/**
 * The days that frame each stored season, in season order, from one grouped read (STA-48,
 * CL-STA-17): its first regular-season game and its last game over the games that count,
 * and its last final playoff game.
 */
async function seasonDays(db: Reader): Promise<readonly Omit<SeasonSpanInput, 'isFinalsOver'>[]> {
  const day = games.gameDayOn;
  const firstRegular = sql`min(${day}) FILTER (WHERE ${games.phase} = 'regular_season' AND ${COUNTED})`;
  const lastPlayoff = sql`max(${day}) FILTER (WHERE ${games.phase} = 'playoffs' AND ${games.status} = 'final')`;
  return db
    .select({
      season: games.season,
      firstRegularSeasonGameOn: sql<string | null>`(${firstRegular})::text`,
      lastPlayoffGameOn: sql<string | null>`(${lastPlayoff})::text`,
      // Every stored season has a game: one that counts unless all are canceled or postponed.
      lastGameOn: sql<string>`coalesce(max(${day}) FILTER (WHERE ${COUNTED}), max(${day}))::text`,
    })
    .from(games)
    .groupBy(games.season)
    .orderBy(asc(games.season));
}

/** The Finals of each season whose Finals games are stored, with those games (CL-STA-18). */
async function finalsOf(
  db: Reader,
): Promise<ReadonlyMap<string, Readonly<{ finals: PhaseSeries; games: StoredGame[] }>>> {
  const rows = await db
    .select({ finals: series, game: games })
    .from(series)
    .innerJoin(games, eq(games.seriesId, series.id))
    .where(eq(series.round, 'finals'));
  const bySeason = new Map<string, { finals: PhaseSeries; games: StoredGame[] }>();
  for (const { finals, game } of rows) {
    const entry = bySeason.get(finals.season) ?? { finals, games: [] };
    entry.games.push(storedGame(game));
    bySeason.set(finals.season, entry);
  }
  return bySeason;
}

/**
 * The span of every stored season, a season counting as stored once its schedule is read
 * (STA-48, CL-STA-18, CL-STA-28, CL-STA-30): seasonSpan over one grouped read of the games
 * and one read of the Finals, never every game. Its Finals are over once a game of a later
 * season is stored, or once phaseState says a team of its Finals finished its postseason.
 */
export async function seasonSpans(db: Reader): Promise<readonly SeasonSpan[]> {
  const days = await seasonDays(db);
  const finals = await finalsOf(db);
  return days.flatMap((row, index) => {
    const hasLaterSeasonGame = index < days.length - 1;
    const ofFinals = finals.get(row.season);
    const schedule = ofFinals && { ...ofFinals, series: [ofFinals.finals], hasLaterSeasonGame };
    const isFinalsOver =
      hasLaterSeasonGame ||
      (schedule !== undefined &&
        phaseState(schedule, { postseasonTeamId: schedule.finals.teamAId })?.finished === true);
    return seasonSpan({ ...row, isFinalsOver }) ?? [];
  });
}

/**
 * The season in progress on `todayOn` or, between seasons, the one that ended last
 * (CL-STA-21), once the spans tell the season of that day (CL-STA-28): the reads of the next
 * game take it.
 */
export function currentSeasonOf(
  spans: readonly SeasonSpan[],
  todayOn: IsoDate,
): Result<string, ScheduleNotRead> {
  const today = seasonOfDate(todayOn, spans);
  if (!today.ok) {
    return err({ kind: 'schedule_not_read', candidates: today.error.candidates });
  }
  const hasBegun = spans.some(
    ({ season, firstGameOn }) => season === today.season && firstGameOn <= todayOn,
  );
  return ok(hasBegun ? today.season : seasonFrom(today.season, -1));
}

function boxScoreLine(row: BoxScoreRow): BoxScoreLine {
  const { minutes, seconds, hasRoundedMinutes, ...counts } = row;
  return hasRoundedMinutes
    ? { ...counts, minutesPrecision: 'whole_minutes', minutes, seconds: null }
    : { ...counts, minutesPrecision: 'seconds', minutes, seconds };
}

// What a line takes of its game: its start, its US day and its overtimes (CL-STA-03, CL-TRV-03).
const LINE_GAME = {
  scheduledStartAt: games.scheduledStartAt,
  gameDayOn: games.gameDayOn,
  overtimeCount: games.overtimeCount,
};

/** The stored box-score rows of some players, each with what its line takes of its game, and their team-history rows (CL-STA-05). */
export type MembershipRows = Readonly<{
  lines: readonly Readonly<{ row: BoxScoreRow; game: Pick<GameRow, keyof typeof LINE_GAME> }>[];
  history: readonly (typeof playerTeamChanges.$inferSelect)[];
}>;

/**
 * The stored box-score rows of `playerIds`, each with what its line takes of its game, and
 * their team-history rows (CL-STA-05): two reads, whatever the number of players.
 */
export async function membershipRowsOf(
  db: Reader,
  playerIds: readonly PlayerId[],
): Promise<MembershipRows> {
  return {
    lines: await db
      .select({ row: boxScores, game: LINE_GAME })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(inArray(boxScores.playerId, playerIds)),
    history: await db
      .select()
      .from(playerTeamChanges)
      .where(inArray(playerTeamChanges.playerId, playerIds)),
  };
}

/**
 * His box-score lines among `rows`, the placeholder of an unavailable sheet being none, each
 * with the US day and the overtimes of its game, and his stints from them and from his team
 * history (STA-08, CL-STA-05, CL-JOU-03): what the reads and the indicators both build.
 */
export function membershipFrom(rows: MembershipRows, playerId: PlayerId): IndicatorMembership {
  const lines = rows.lines.flatMap(({ row, game }) =>
    row.playerId !== playerId || row.teamId === null
      ? []
      : {
          gameId: row.gameId,
          scheduledStartAt: instant(game.scheduledStartAt),
          teamId: row.teamId,
          gameDayOn: game.gameDayOn,
          overtimeCount: game.overtimeCount,
          line: boxScoreLine(row),
        },
  );
  const changes = rows.history
    .filter((change) => change.playerId === playerId)
    .map((change) => ({ ...change, changedAt: instant(change.changedAt) }));
  return { stints: teamMembership(lines, changes), lines };
}

/**
 * His box-score lines, the placeholder of an unavailable sheet being none, and his stints
 * from them and from his team history (STA-08, CL-STA-05, CL-JOU-03).
 */
export async function membershipOf(db: Reader, playerId: PlayerId): Promise<Membership> {
  return membershipFrom(await membershipRowsOf(db, [playerId]), playerId);
}

/**
 * His membership and the stored games of his teams that start strictly after `after`
 * (STA-27, CL-STA-05): one read of his lines, one of his team history, one of the games.
 */
export async function teamScheduleAfter(
  db: Reader,
  playerId: PlayerId,
  after: EpochMs,
): Promise<Readonly<{ player: Membership; games: readonly StoredGame[] }>> {
  const player = await membershipOf(db, playerId);
  const teamIds = [...new Set(player.stints.map(({ teamId }) => teamId))];
  const ofTeams = or(inArray(games.homeTeamId, teamIds), inArray(games.awayTeamId, teamIds));
  const startsAfter = gt(games.scheduledStartAt, new Date(after));
  const rows = await db.select().from(games).where(and(startsAfter, ofTeams));
  return { player, games: rows.map((row) => storedGame(row)) };
}

/** A final team game as the threshold reads it: the check of his line when he played (STA-14). */
export function playerGameOf(
  { game, participation }: TeamGame<StoredGame>,
  line: BoxScoreLine | undefined,
): PlayerGame {
  const boxScore =
    participation === 'played' && line !== undefined
      ? verifyBoxScore(line, game.overtimeCount)
      : null;
  return { gameId: game.id, scheduledStartAt: game.scheduledStartAt, phase: game.phase, boxScore };
}

/**
 * A final team game as a baseline reads it (STA-12 to STA-14, CL-STA-04): no class while his
 * participation is unknown; not played; played, usable with its index once complete and at
 * the threshold, not usable otherwise, with its index only when complete.
 */
export function baselineGameOf(
  participation: TeamGame['participation'],
  played: PlayerGame,
  threshold: number,
): BaselineGame {
  const { gameId, scheduledStartAt, phase, boxScore } = played;
  const of = { gameId, scheduledStartAt, phase };
  if (participation === 'unknown') {
    return { ...of, classification: null, performanceIndex: null };
  }
  if (boxScore === null) {
    return { ...of, classification: 'not_played', performanceIndex: null };
  }
  if (boxScore.status !== 'complete') {
    return { ...of, classification: 'played_not_usable', performanceIndex: null };
  }
  const index = performanceIndex(boxScore);
  return classifyGame(played, threshold) === 'usable'
    ? { ...of, classification: 'usable', performanceIndex: index }
    : { ...of, classification: 'played_not_usable', performanceIndex: index };
}

/** Each team's regular-season record over `ofSeason`, `excludedGameId` left out (STA-06). */
export function recordsOf(
  ofSeason: readonly StoredGame[],
  excludedGameId: GameId | undefined,
): ReadonlyMap<TeamId, TeamWinLossRecord> {
  const teamIds = new Set(ofSeason.flatMap((game) => [game.homeTeamId, game.awayTeamId]));
  const records = [...teamIds]
    .filter((teamId) => teamId !== null)
    .map((teamId) => [teamId, teamRecord(ofSeason, teamId, excludedGameId)] as const);
  return new Map(records);
}

// Once the Finals are played, a team that never entered the postseason has finished it with
// no game, so with no last game to consolidate.
const NOT_ENTERED_FINISHED: PhaseState = { finished: true, lastGameConsolidated: false };
const NOT_ENTERED_UNFINISHED: PhaseState = { finished: false, lastGameConsolidated: false };

/**
 * A team's postseason state (STA-20, STA-22, CL-STA-02): what phaseState says of it, a
 * postseason that the team never entered being finished once the Finals are played, as
 * phaseState says of a team of the Finals, and unfinished before.
 */
export function postseasonStateOf(schedule: SeasonSchedule, teamId: TeamId): PhaseState {
  const state = phaseState(schedule, { postseasonTeamId: teamId });
  if (state !== null) {
    return state;
  }
  const finals = schedule.series.find(({ round }) => round === 'finals');
  const ofFinals = finals && phaseState(schedule, { postseasonTeamId: finals.teamAId });
  return ofFinals?.finished === true ? NOT_ENTERED_FINISHED : NOT_ENTERED_UNFINISHED;
}

/**
 * The frame of a coverage read at `query.at` (STA-45, CL-STA-30): today's season is the
 * coming season between seasons only while no span of it is stored, that is while its
 * schedule is not published; in progress, or with its schedule stored, it is not.
 */
export function coverageContext(
  query: CoverageQuery,
  spans: readonly SeasonSpan[],
): CoverageContext {
  const todayOn = gameDay(query.at);
  const today = seasonOfDate(todayOn, spans);
  const coming =
    today.ok && spans.every(({ season }) => season !== today.season) ? today.season : null;
  return { ...query, spans, todayOn, coming };
}

/**
 * A season's coverage (STA-45, CL-STA-22, CL-STA-30): not covered before the first covered
 * season, or once it has ended, from the day after its last game, its games read and none
 * with player lines; pending while its games are not read, in progress or with its
 * schedule stored, but for the coming season between seasons while its schedule is not
 * published, which is covered; covered otherwise.
 */
export function coverageOf(row: SeasonRead, context: CoverageContext): SeasonCoverage {
  if (row.season < context.firstCoveredSeason) {
    return 'not_covered';
  }
  if (row.coverageFetchedAt === null) {
    return row.season === context.coming ? 'covered' : 'pending';
  }
  const lastOn = context.spans.find(({ season }) => season === row.season)?.lastGameOn ?? null;
  const hasEnded = lastOn !== null && context.todayOn > lastOn;
  return hasEnded && row.phasesWithLines.length === 0 ? 'not_covered' : 'covered';
}
