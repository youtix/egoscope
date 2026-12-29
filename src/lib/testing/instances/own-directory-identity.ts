import { asc, eq } from 'drizzle-orm';

import {
  playerDirectoryEntries,
  playerDirectoryTeams,
  seasons,
  statsSourceVersions,
  teamSeasons,
} from '@/lib/db';
import { gameDay, now } from '@/lib/time';

import { insertLeagueSeason } from '../factories/games';
import { firstRow } from '../rows';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownDirectoryIdentity` wrote under one key: the identity to find and confirm, and its team. */
export type OwnDirectoryIdentity = Readonly<{
  identity: Readonly<{ sourcePlayerRef: string; name: string; season: string }>;
  team: Readonly<{ id: number; name: string }>;
}>;

const STATS_SOURCE = 'sportsdataverse_espn';
// The first season that the fake source covers, written here because the fake is served to
// the hermetic server alone: elsewhere `firstCoveredSeason()` answers another season.
const FIRST_COVERED_SEASON = '2024-25';
// The one season of the identity, before the first covered one, so that confirming him
// leaves no season of his to fetch.
const IDENTITY_SEASON = '2023-24';
const FIRST_GAME_ON = '2023-10-24';
const LAST_GAME_ON = '2024-04-07';
// The two files of a season that the installation reads (CL-STA-29).
const INSTALLATION_FILES = ['season_games', 'season_players'] as const;
// A date and a season both start with a year of four digits; a season ends with two.
const YEAR_LENGTH = 4;
const CENTURY = 100;

/** The source's reference of the identity of the instance `key`. */
const referenceOf = (key: InstanceKey): string => `own-directory-identity-${key}`;

/** The year that a date or a season starts with. */
const yearOf = (text: string): number => Number(text.slice(0, YEAR_LENGTH));

/** The season that starts in `year`: 2024 gives 2024-25. */
const seasonStartingIn = (year: number): string =>
  `${String(year)}-${String((year + 1) % CENTURY).padStart(2, '0')}`;

/** The seasons from the first covered one to the one before the season that starts this calendar year. */
function pastSeasons(): string[] {
  const first = yearOf(FIRST_COVERED_SEASON);
  const count = yearOf(gameDay(now())) - first;
  return Array.from({ length: count }, (_, index) => seasonStartingIn(first + index));
}

/** Whether the directory entry of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const entries = await db
    .select({ id: playerDirectoryEntries.id })
    .from(playerDirectoryEntries)
    .where(eq(playerDirectoryEntries.sourcePlayerRef, referenceOf(key)));
  return entries.length > 0;
}

/** The first team of the first covered season, by location then name: Granite Falls Bison, whose name no season changes. */
async function firstTeam(db: Database): Promise<OwnDirectoryIdentity['team']> {
  const { id, location, name } = firstRow(
    await db
      .select({ id: teamSeasons.teamId, location: teamSeasons.location, name: teamSeasons.name })
      .from(teamSeasons)
      .where(eq(teamSeasons.season, FIRST_COVERED_SEASON))
      .orderBy(asc(teamSeasons.location), asc(teamSeasons.name))
      .limit(1),
    `a team of ${FIRST_COVERED_SEASON}`,
  );
  return { id, name: `${location} ${name}` };
}

/** Writes the directory entry of the instance `key`, and its one line, for the team `teamId`. */
async function writeIdentity(
  db: Database,
  key: InstanceKey,
  teamId: number,
): Promise<OwnDirectoryIdentity['identity']> {
  const sourcePlayerRef = referenceOf(key);
  const name = `Merrit Eskdale ${key}`;
  const entries = await db
    .insert(playerDirectoryEntries)
    .values({
      statsSource: STATS_SOURCE,
      season: IDENTITY_SEASON,
      sourcePlayerRef,
      displayName: name,
      searchNames: [name.toLowerCase()],
      fetchedAt: new Date(now()),
    })
    .returning({ id: playerDirectoryEntries.id });
  const entry = firstRow(entries, 'the directory entry written');
  await db.insert(playerDirectoryTeams).values({
    entryId: entry.id,
    teamId,
    firstGameOn: FIRST_GAME_ON,
    lastGameOn: LAST_GAME_ON,
  });
  return { sourcePlayerRef, name, season: IDENTITY_SEASON };
}

/** Records the two files of every past season as read, with no version, unless a read recorded them already. */
async function recordInstallationRead(db: Database): Promise<void> {
  const fetchedAt = new Date(now());
  const files = pastSeasons().flatMap((season) =>
    INSTALLATION_FILES.map(
      (resource) =>
        ({
          statsSource: STATS_SOURCE,
          resource,
          season,
          version: null,
          fetchedAt,
        }) as const,
    ),
  );
  await db.insert(statsSourceVersions).values(files).onConflictDoNothing();
}

/**
 * Writes the instance `key`: the shared season 2024-25 of the invented league, whose teams
 * it needs, the shared season 2023-24, the identity `Merrit Eskdale <key>` of its directory,
 * with one team, and the installation's read as finished. A shared row that exists already
 * stays as it is. Answers the identity and its team.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnDirectoryIdentity> {
  await insertLeagueSeason(db, FIRST_COVERED_SEASON);
  await db
    .insert(seasons)
    .values({ season: IDENTITY_SEASON, statsSource: STATS_SOURCE })
    .onConflictDoNothing();
  const team = await firstTeam(db);
  const identity = await writeIdentity(db, key, team.id);
  await recordInstallationRead(db);
  return { identity, team };
}

/**
 * The per-caller scenario of a player to add (TRV-76, JOU-10, CL-STA-29): an identity of the
 * stored directory that nobody follows, which a journey finds by its name and confirms. His
 * only season is before the first covered one, so confirming him gives his history nothing to
 * fetch. The candidate search is offered once the installation's read has finished, so the
 * instance records that read itself: on a server that holds it, a statistics pass no longer
 * fills the seasons by itself. The season that starts in the calendar year gets no row, since
 * a row says that its file was published once, and a source that does not list it yet would
 * then look at fault; the read is finished without it (CL-STA-30).
 */
export const ownDirectoryIdentity: InstanceScenario<OwnDirectoryIdentity> = {
  exists: isWritten,
  write,
};
