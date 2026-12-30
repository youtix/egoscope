// The history requests of the game statistics (module map §2.4, games): a followed player's
// career from the stored directory (STA-42, IMP-34), the installation read of every covered
// season's teams and directory (CL-STA-29), and what each says is stored, read from the
// stored data alone (coordinator decision C-5). Every request is a need of the fetch queue.
import { and, desc, eq, exists, gte, inArray, sql } from 'drizzle-orm';

import {
  boxScores,
  fetchQueueItems,
  games,
  playerDirectoryEntries,
  statsSourceMappings,
  statsSourceVersions,
} from '@/lib/db';
import { mapResult, ok } from '@/lib/result';
import { seasonOfDate } from '@/lib/stats-engine';
import { now } from '@/lib/time';

import { holdsData } from './fetch-ingest';
import { currentSeason } from './fetch-lease';
import { enqueueAll } from './fetch-queue';
import { firstCoveredSeason } from './first-covered-season';
import { seasonFrom, seasonSpans } from './stored-schedule';

import type { FetchNeed } from './fetch-queue';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { PlayerId } from '@/lib/stats-engine';
import type { Season } from '@/lib/stats-source';
import type { EpochMs, IsoDate } from '@/lib/time';

/** The statistics source is not configured, so that no season can be read. */
export type SourceNotConfigured = Readonly<{ kind: 'not_configured' }>;

/** What `requestHistory` takes: the player, and the days of his pending historical cases (IMP-34). */
export type HistoryRequest = Readonly<{ playerId: PlayerId; pendingCaseDays: readonly IsoDate[] }>;

// STA-40: the seasons of a pending historical case's measured game, then the rest of a career.
const CASE_LEVEL = 4;
const CAREER_LEVEL = 5;

/**
 * A season of a career requested, at level 4 for a pending historical case, 5 otherwise
 * (STA-40): the level asked for, which a unit queued already at a more urgent level keeps.
 */
export type RequestedSeason = Readonly<{
  season: Season;
  priority: typeof CASE_LEVEL | typeof CAREER_LEVEL;
}>;

/** How many seasons a read holds, how many of them are read, and whether it is finished (STA-41). */
export type SeasonCounts = Readonly<{
  seasonsRead: number;
  seasonsTotal: number;
  isFinished: boolean;
}>;

/**
 * A season where the directory lists the player: whether it is stored, a line of that player
 * in it holding data or its box scores read since the player's mapping was established
 * (CL-STA-35, CL-STA-12), and whether a unit of it is pending.
 */
type CareerSeason = Readonly<{ season: Season; isStored: boolean; isPending: boolean }>;

// The two files of a season that the installation reads: its games, with its teams, and its directory.
const INSTALLATION_FILES = ['season_games', 'season_players'] as const;

/** A file of a season that the installation reads. */
type InstallationFile = Readonly<{ kind: (typeof INSTALLATION_FILES)[number]; season: Season }>;

/**
 * How far the installation read is: its seasons, newest first, those whose two files are
 * stored, and the files of its seasons that are not stored yet, newest season first.
 */
type InstallationRead = Readonly<{
  seasons: readonly Season[];
  read: ReadonlySet<Season>;
  missing: readonly InstallationFile[];
  isFinished: boolean;
}>;

/**
 * The seasons, newest first, where the stored directory lists the player under his
 * established identity, from the first covered season (CL-STA-22): each stored once a line
 * of that player in it holds data, the test of the hook `onHistoryStored` (CL-STA-25), or
 * once its box scores were read since the mapping was established (CL-STA-35, CL-STA-12),
 * so that a season in which that player played no game is read once, and pending while a
 * unit of it waits in the queue. None for a player whose mapping is not established, which
 * alone has a source identity (STA-03).
 */
export async function careerSeasons(
  db: Database | Transaction,
  { playerId, firstCovered }: Readonly<{ playerId: PlayerId; firstCovered: Season }>,
): Promise<readonly CareerSeason[]> {
  const season = playerDirectoryEntries.season;
  const hisLines = db
    .select({ one: sql`1` })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, playerId), eq(games.season, season), holdsData()));
  const readSinceMapping = db
    .select({ one: sql`1` })
    .from(statsSourceVersions)
    .where(
      and(
        eq(statsSourceVersions.statsSource, playerDirectoryEntries.statsSource),
        eq(statsSourceVersions.resource, 'season_box_scores'),
        eq(statsSourceVersions.season, season),
        gte(statsSourceVersions.fetchedAt, statsSourceMappings.establishedAt),
      ),
    );
  const pending = db
    .select({ one: sql`1` })
    .from(fetchQueueItems)
    .where(eq(fetchQueueItems.season, season));
  return db
    .select({
      season,
      isStored: sql`${exists(hisLines)} or ${exists(readSinceMapping)}`.mapWith(Boolean),
      isPending: exists(pending).mapWith(Boolean),
    })
    .from(playerDirectoryEntries)
    .innerJoin(
      statsSourceMappings,
      and(
        eq(statsSourceMappings.statsSource, playerDirectoryEntries.statsSource),
        eq(statsSourceMappings.sourcePlayerRef, playerDirectoryEntries.sourcePlayerRef),
      ),
    )
    .where(and(eq(statsSourceMappings.playerId, playerId), gte(season, firstCovered)))
    .orderBy(desc(season));
}

/** The seasons of the pending historical cases' days, both candidates of a day whose season is not read. */
async function caseSeasons(
  db: Database | Transaction,
  days: readonly IsoDate[],
): Promise<ReadonlySet<Season>> {
  if (days.length === 0) {
    return new Set();
  }
  const spans = await seasonSpans(db);
  return new Set(
    days.flatMap((day) => {
      const found = seasonOfDate(day, spans);
      return found.ok ? found.season : found.error.candidates;
    }),
  );
}

/**
 * Requests the player's career (STA-42, IMP-34, CA-STA-18): the box scores, with the
 * directory, of every season where the stored directory lists that player and that is not
 * stored, neither a line of theirs in it holding data nor its box scores read since their
 * mapping was established (CL-STA-35), newest first, those of their pending historical cases
 * at level 4 and the others at level 5, a unit already queued raised to its level.
 * Idempotent, so that every import save calls it again; a season stored is never requested
 * again, and no season is requested for a case alone (07 « Cas limites »). Gives the seasons
 * requested.
 */
export async function requestHistory(
  db: Database | Transaction,
  request: HistoryRequest,
): Promise<Result<readonly RequestedSeason[], SourceNotConfigured>> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return first;
  }
  const career = await careerSeasons(db, { playerId: request.playerId, firstCovered: first.value });
  const forCases = await caseSeasons(db, request.pendingCaseDays);
  const requested = career
    .filter(({ isStored }) => !isStored)
    .map(({ season }): RequestedSeason => {
      const priority = forCases.has(season) ? CASE_LEVEL : CAREER_LEVEL;
      return { season, priority };
    });
  await enqueueAll(
    db,
    requested.map((need): FetchNeed => ({
      ...need,
      kind: 'season_box_scores',
      isManualRefetch: false,
    })),
  );
  return ok(requested);
}

/**
 * How far the player's history is (STA-41, coordinator decision C-5): the seasons where the
 * directory lists that player, from the first covered season, and those read, which are
 * stored with no unit of the season pending: a line of that player in it holds data, or its
 * box scores were read since the mapping was established (CL-STA-35); finished once every
 * one is read.
 */
export async function careerProgress(
  db: Database | Transaction,
  playerId: PlayerId,
): Promise<Result<SeasonCounts, SourceNotConfigured>> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return first;
  }
  const career = await careerSeasons(db, { playerId, firstCovered: first.value });
  const seasonsRead = career.filter(({ isStored, isPending }) => isStored && !isPending).length;
  const seasonsTotal = career.length;
  return ok({ seasonsRead, seasonsTotal, isFinished: seasonsRead === seasonsTotal });
}

/**
 * Whether every season requested for the player is stored (coordinator decision C-5): in
 * every season where the directory lists that player, from the first covered season, a line
 * of theirs holds data or the box scores were read since their mapping was established
 * (CL-STA-35), and no unit of the season is pending.
 */
export async function seasonsComplete(
  db: Database | Transaction,
  playerId: PlayerId,
): Promise<Result<boolean, SourceNotConfigured>> {
  return mapResult(await careerProgress(db, playerId), ({ isFinished }) => isFinished);
}

/**
 * The installation read of CL-STA-29: the seasons from the first covered one to the current
 * one, newest first, each read once its games file and its directory are stored. It is
 * finished once every season before the current one is read: the current season may not be
 * published yet (CL-STA-30), and the daily update reads it every day anyway.
 */
export async function installationRead(
  db: Database | Transaction,
): Promise<Result<InstallationRead, SourceNotConfigured>> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return first;
  }
  const current = await currentSeason(db, now());
  const seasons: Season[] = [];
  for (let season = current; season >= first.value; season = seasonFrom(season, -1)) {
    seasons.push(season);
  }
  const rows = await db
    .select({ season: statsSourceVersions.season, resource: statsSourceVersions.resource })
    .from(statsSourceVersions)
    .where(
      and(
        inArray(statsSourceVersions.resource, INSTALLATION_FILES),
        inArray(statsSourceVersions.season, seasons),
      ),
    );
  const missing = seasons.flatMap((season) =>
    INSTALLATION_FILES.filter((kind) =>
      rows.every((row) => row.season !== season || row.resource !== kind),
    ).map((kind) => ({ kind, season })),
  );
  const read = new Set(seasons.filter((season) => missing.every((file) => file.season !== season)));
  const isFinished = seasons.every((season) => season === current || read.has(season));
  return ok({ seasons, read, missing, isFinished });
}

/**
 * Queues the installation read of CL-STA-29 (STA-42): the games, with the teams, and the
 * directory of every covered season not read yet, newest first, at level 5, each file only
 * while it is not stored, so that a stored file is never asked again. Idempotent: one unit
 * per scope, and a finished read queues nothing. Gives the earliest next attempt of its
 * units, or null once the read is finished.
 */
export async function requestInstallationRead(
  db: Database | Transaction,
): Promise<Result<EpochMs | null, SourceNotConfigured>> {
  const state = await installationRead(db);
  if (!state.ok) {
    return state;
  }
  const { missing, isFinished } = state.value;
  if (isFinished) {
    return ok(null);
  }
  const needs: readonly FetchNeed[] = missing.map((file) => ({
    ...file,
    isManualRefetch: false,
    priority: CAREER_LEVEL,
  }));
  return ok(await enqueueAll(db, needs));
}
