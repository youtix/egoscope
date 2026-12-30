// The statistics of the followed players as a finished update leaves them (STA-32, JOU-13,
// STA-46), and the sources and calculations as a recalculation leaves them (SEN-19, SEN-28):
// what a seed writes so that a pass which any journey starts on the shared server finds
// nothing to change. Internal to the module, for the registered scenarios and the
// per-caller ones that map a player to the source.
import { and, desc, eq, isNull, ne, or } from 'drizzle-orm';

import {
  playerDirectoryEntries,
  profileValueVersions,
  statsSourceMappings,
  statsSourceVersions,
  teams,
  teamSeasons,
} from '@/lib/db';
import {
  applyPlayerRecord,
  establishedMappings,
  markUnavailable,
  refreshIndicators,
  storeDirectory,
  updateTeamFromGames,
} from '@/lib/games';
import { getParams } from '@/lib/params';
import { now } from '@/lib/time';
import world from '@data/fixtures/stats-source/world/scenario.json';

import { insertEventSource } from './factories/events';
import { insertBoxScores, insertLeagueSeason, league } from './factories/games';
import { insertProfile, insertTrend, insertValueVersion } from './factories/profiles';
import { firstRow, present, readData } from './rows';

import type { EventRow } from './factories/events';
import type { LeaguePlayer } from './factories/players';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** The covered seasons of the invented league, oldest first, the last one in progress (CL-STA-29). */
export const COVERED_SEASONS = ['2024-25', '2025-26', '2026-27'] as const;
const CURRENT_SEASON = '2026-27';
const STATS_SOURCE = 'sportsdataverse_espn';

/** Whether the invented league knows the player that the source names `ref`: the player of an instance has a reference of his own. */
const isLeaguePlayer = (ref: string): ref is LeaguePlayer =>
  world.players.some(({ id }) => id === ref);

/** Fails when production code refused what the seed wrote, a bug of the seed. */
function expectDone(outcome: Result<unknown, unknown>, what: string): void {
  if (!outcome.ok) {
    throw new Error(`${what} was refused: ${JSON.stringify(outcome.error)}`);
  }
}

/** Gives each team the names of its latest stored season, as an update does (JOU-08, STA-26). */
async function followLatestNames(tx: Transaction): Promise<void> {
  const latest = await tx
    .selectDistinctOn([teamSeasons.teamId])
    .from(teamSeasons)
    .orderBy(teamSeasons.teamId, desc(teamSeasons.season));
  for (const { teamId, location, name: nickname, abbreviation } of latest) {
    const name = `${location} ${nickname}`;
    const formerNames = or(ne(teams.name, name), ne(teams.abbreviation, abbreviation));
    await tx
      .update(teams)
      .set({ name, abbreviation })
      .where(and(eq(teams.id, teamId), formerNames));
  }
}

/** Stores the player directory of `season`, unless an earlier seed or update did (STA-03). */
async function storeSeasonDirectory(tx: Transaction, season: string): Promise<void> {
  const held = await tx.$count(playerDirectoryEntries, eq(playerDirectoryEntries.season, season));
  if (held > 0) {
    return;
  }
  const { source, ctx } = league();
  const read = await source.getSeasonPlayers(ctx, { season, knownVersion: null });
  const entries = readData(read, `the player directory of ${season}`);
  expectDone(await storeDirectory(tx, { season, entries }), `The directory of ${season}`);
}

/**
 * Says that the box scores of `season` were read now, for every player mapped so far
 * (CL-STA-12), without a version, so that the next read of an update takes the whole file.
 * It replaces what an earlier seed or update said: that read asked for none of the players
 * mapped since.
 */
async function markBoxScoresRead(tx: Transaction, season: string): Promise<void> {
  const read = { version: null, fetchedAt: new Date(now()) };
  const { statsSource, resource, season: ofSeason } = statsSourceVersions;
  await tx
    .insert(statsSourceVersions)
    .values({ statsSource: STATS_SOURCE, resource: 'season_box_scores', season, ...read })
    .onConflictDoUpdate({ target: [statsSource, resource, ofSeason], set: read });
}

/** Stores the games of `season`, its directory and the lines of each mapped player of the league, all read now. */
async function storeSeason(
  tx: Transaction,
  season: string,
  mappings: Awaited<ReturnType<typeof establishedMappings>>,
): Promise<void> {
  await insertLeagueSeason(tx, season, { phases: 'every' });
  await storeSeasonDirectory(tx, season);
  for (const [playerId, ref] of mappings) {
    if (isLeaguePlayer(ref)) {
      await insertBoxScores(tx, { playerId, source: ref, season });
    }
  }
  await markBoxScoresRead(tx, season);
}

/** Applies the player file to each mapped player of the league whom no read of it has listed yet (CL-JOU-25). */
async function applyRecords(tx: Transaction): Promise<void> {
  const mappings = await tx
    .select({ playerId: statsSourceMappings.playerId, ref: statsSourceMappings.sourcePlayerRef })
    .from(statsSourceMappings)
    .where(
      and(
        eq(statsSourceMappings.status, 'established'),
        isNull(statsSourceMappings.playerFileReadAt),
      ),
    );
  const unread = mappings.flatMap(({ playerId, ref }) =>
    ref !== null && isLeaguePlayer(ref) ? { playerId, ref } : [],
  );
  if (unread.length === 0) {
    return;
  }
  const { source, ctx } = league();
  const request = { season: CURRENT_SEASON, players: unread.map(({ ref }) => ref) };
  const read = await source.getPlayerRecords(ctx, { ...request, knownVersion: null });
  const records = new Map(readData(read, 'the player file').map((one) => [one.player, one]));
  for (const { playerId, ref } of unread) {
    const record = firstRow(
      [records.get(ref)].filter((one) => one !== undefined),
      ref,
    );
    const applied = { playerId, record, readAt: now(), identityChanged: true };
    expectDone(await applyPlayerRecord(tx, applied), `The record of ${ref}`);
  }
}

/**
 * Leaves the statistics of every player with an established mapping as a finished update
 * leaves them (STA-32, JOU-13, STA-46): the covered seasons of the invented league with
 * every game that counts, the player directory, and the lines of each player whom the
 * league knows, each season's box scores said to be read now; then, through the production
 * functions of `games`, his current team and his team history, from his games and from the
 * player file, the box scores that the source never published marked unavailable, and the
 * indicators of each. The player of an instance, whose source reference the league does
 * not know, keeps the lines that his instance wrote. Runs in the seed's transaction `db`,
 * calls the fake alone, and queues nothing: applied twice, or after a real update, it
 * changes only when the box scores were read, and forgets the version of that read. It
 * leaves to the update the playoff series, which no screen that the guard reads shows. A
 * registered scenario that maps a player to the source ends with it, so that a pass which
 * any journey starts leaves what the others read as it is.
 */
export async function settleStatistics(db: Database): Promise<void> {
  const mappings = await establishedMappings(db);
  await db.transaction(async (tx) => {
    for (const season of COVERED_SEASONS) {
      await storeSeason(tx, season, mappings);
    }
    await followLatestNames(tx);
    for (const playerId of mappings.keys()) {
      expectDone(await updateTeamFromGames(tx, playerId), `The team of ${playerId}`);
    }
    await applyRecords(tx);
    const params = await getParams(tx);
    const at = now();
    await markUnavailable(tx, { now: at, timeZone: params.get('display.timeZone') });
    const firstCoveredSeason = league().source.firstCoveredSeason();
    await refreshIndicators(tx, { now: at, firstCoveredSeason });
  });
}

/** `scenario`, then `settleStatistics`: how a scenario that maps a player to the source is registered, since the tests that call its function for its rows need no statistics. */
export function withSettledStatistics(
  scenario: (db: Database) => Promise<unknown>,
): (db: Database) => Promise<void> {
  return async (db) => {
    await scenario(db);
    await settleStatistics(db);
  };
}

/** The one source of `event`, a press article published on its day, brought by its import, whose link was checked now (IMP-17, IMP-18): without a source, a recalculation finds its precedence not established. */
export async function citeEvent(db: Database, event: EventRow): Promise<void> {
  const publicationDateOn = present(event.referenceDateOn, 'the day of the event');
  const url = `https://news.example.com/${event.eventTypeId}/${publicationDateOn}`;
  await insertEventSource(db, {
    playerEventId: event.id,
    overrides: {
      url,
      cleanedUrl: url,
      publicationDateOn,
      addedByImportId: event.originImportId,
      linkCheckedAt: new Date(now()),
    },
  });
}

/** What `settleCalculations` computes: a player's profile of a type and the type's trend, in force from `effectiveAt`, now by default. */
export type SettledCalculations = Readonly<{
  playerId: string;
  eventTypeId: string;
  effectiveAt?: EpochMs;
}>;

/**
 * Leaves the calculations of a player and a type as a recalculation leaves them (SEN-19,
 * SEN-28, SEN-31, CL-SEN-19): his profile and the type's trend in the three views, each
 * from the cases stored now, and one value version of each historical-only view, the one
 * in force, in place of any earlier one. A scenario that adds a case ends with it, since
 * the case changes both. Gives the identifiers of the default profile and trend.
 */
export async function settleCalculations(
  db: Database,
  { playerId, eventTypeId, effectiveAt = now() }: SettledCalculations,
): Promise<Readonly<{ profileId: number; trendId: number }>> {
  const historicalProfile = await insertProfile(db, {
    playerId,
    eventTypeId,
    view: 'historical_only',
  });
  const historicalTrend = await insertTrend(db, { eventTypeId, view: 'historical_only' });
  await db
    .delete(profileValueVersions)
    .where(
      or(
        eq(profileValueVersions.sensitivityProfileId, historicalProfile.id),
        eq(profileValueVersions.generalTrendId, historicalTrend.id),
      ),
    );
  for (const subject of [{ profileId: historicalProfile.id }, { trendId: historicalTrend.id }]) {
    await insertValueVersion(db, { subject, effectiveAt });
  }
  await insertProfile(db, { playerId, eventTypeId, view: 'tracked_only' });
  await insertTrend(db, { eventTypeId, view: 'tracked_only' });
  const profile = await insertProfile(db, { playerId, eventTypeId });
  const trend = await insertTrend(db, { eventTypeId });
  return { profileId: profile.id, trendId: trend.id };
}
