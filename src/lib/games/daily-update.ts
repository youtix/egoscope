// The daily statistics update (module map §2.4, games; STA-32, STA-42, CL-TRV-23, CL-STA-29,
// CL-STA-30): what one run asks of the fetch queue, which the task's handler then drains, and
// what it found of the source's refresh. The scheduler's wiring of the task calls it
// (SS-task-statistics-update); the status lines and the home screen read daily-status.ts.
import { and, eq, gte, isNull, not, or } from 'drizzle-orm';

import { games } from '@/lib/db';
import { getParams } from '@/lib/params';
import { ok } from '@/lib/result';
import { seasonOfDate } from '@/lib/stats-engine';
import { gameDay } from '@/lib/time';

import { awaitedFrom } from './completeness';
import { settleLateDays } from './daily-late-days';
import {
  dayTiming,
  isPast,
  readPublication,
  storedPublication,
  thresholdBefore,
} from './daily-timing';
import { enqueueAll } from './fetch-queue';
import { requestHistory, requestInstallationRead } from './history';
import { establishedMappings } from './mapping';
import { seasonFrom, seasonSpans } from './stored-schedule';

import type { RecentRun, RefreshFinding } from './daily-timing';
import type { FetchNeed } from './fetch-queue';
import type { SourceNotConfigured } from './history';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { PlayerId } from '@/lib/stats-engine';
import type { Season, StatsSource } from '@/lib/stats-source';
import type { EpochMs, IsoDate } from '@/lib/time';

/**
 * What a run of the update gives its database pass: its instant, its trigger, its
 * competition day, the task's runs before it, newest first, and the days of each followed
 * player's pending historical cases, a player absent from the map having none.
 */
export type DailyUpdateRun = Readonly<{
  at: EpochMs;
  trigger: RecentRun['trigger'];
  competitionDay: IsoDate;
  recentRuns: readonly RecentRun[];
  pendingCaseDays: ReadonlyMap<PlayerId, readonly IsoDate[]>;
  passId?: string;
}>;

/** What the run found of the source's refresh, and the last refresh instant it knows. */
export type DailyUpdateFinding = Readonly<{
  found: RefreshFinding;
  lastRefreshAt: EpochMs | null;
}>;

// STA-40: the season's games, with its teams and coverage, and the players' records come
// at level 2, its box scores, with the player directory, at level 3.
const GAMES_LEVEL = 2;
const BOX_SCORES_LEVEL = 3;
const FINAL = eq(games.status, 'final');
// A final game for which the source has not published the lines of one of its teams (CL-STA-04).
const WITHOUT_LINES = and(FINAL, or(not(games.homeLinesPublished), not(games.awayLinesPublished)));

/** What a run found, from the refresh it knows and its day's threshold. */
function findingOf(refreshedAt: EpochMs | null, threshold: EpochMs | null): RefreshFinding {
  if (threshold === null) {
    return 'no_competition_day';
  }
  return isPast(refreshedAt, threshold) ? 'refresh' : 'no_refresh';
}

/**
 * Whether the box scores of `season`, a finished one, are still read (CL-STA-30, STA-33,
 * STA-35): while one of its final games is not consolidated, and beyond while one still lacks
 * the lines of a team and is not yet past the delay that makes its box scores unavailable.
 */
async function isStillRead(db: Database, season: Season, at: EpochMs): Promise<boolean> {
  const params = await getParams(db);
  const from = await awaitedFrom(db, { now: at, timeZone: params.get('display.timeZone') });
  const awaited = and(WITHOUT_LINES, gte(games.gameDayOn, from));
  const stillRead = or(isNull(games.consolidatedAt), awaited);
  const [read] = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.season, season), FINAL, stillRead))
    .limit(1);
  return read !== undefined;
}

/**
 * The needs of one update (STA-32, STA-40, CL-STA-30): the current season's games at level 2
 * and box scores at level 3, those of both candidate seasons while the stored spans cannot
 * tell it, the finished season's box scores at level 3 while they are still read, and the
 * followed players' records at level 2. None asks for one game.
 */
async function dailyNeeds(db: Database, at: EpochMs): Promise<readonly FetchNeed[]> {
  const found = seasonOfDate(gameDay(at), await seasonSpans(db));
  const current = found.ok ? [found.season] : found.error.candidates;
  const finished = found.ok ? seasonFrom(found.season, -1) : null;
  const read = finished !== null && (await isStillRead(db, finished, at)) ? [finished] : [];
  const scope = { isManualRefetch: false } as const;
  return [
    ...current.map(
      (season) => ({ ...scope, kind: 'season_games', season, priority: GAMES_LEVEL }) as const,
    ),
    ...[...current, ...read].map(
      (season) =>
        ({ ...scope, kind: 'season_box_scores', season, priority: BOX_SCORES_LEVEL }) as const,
    ),
    { ...scope, kind: 'player_records', priority: GAMES_LEVEL },
  ];
}

/**
 * The installation read of CL-STA-29 until it is finished, then each followed player's
 * history, the seasons of his pending historical cases first (STA-42, IMP-34).
 */
async function requestHistories(
  db: Database,
  pendingCaseDays: DailyUpdateRun['pendingCaseDays'],
): Promise<Result<null, SourceNotConfigured>> {
  const installation = await requestInstallationRead(db);
  if (!installation.ok) {
    return installation;
  }
  if (installation.value !== null) {
    return ok(null);
  }
  const mappings = await establishedMappings(db);
  for (const playerId of mappings.keys()) {
    await requestHistory(db, { playerId, pendingCaseDays: pendingCaseDays.get(playerId) ?? [] });
  }
  return ok(null);
}

/**
 * The database pass of one run of the daily update (STA-32, STA-42, CL-TRV-23, CL-TRV-30,
 * CA-STA-11): it reads the source's publication unless the stored one already holds a refresh
 * past the threshold of the competition day, or after a day without games that of the latest
 * day with games, queues the update's needs and the history requests, settles the series of
 * late days, and gives what it found. It never waits: a scheduled run calls it once its guard
 * lets it go, a manual run at once, and the handler drains the queue after it.
 */
export async function planDailyUpdate(
  db: Database,
  source: StatsSource,
  run: DailyUpdateRun,
): Promise<Result<DailyUpdateFinding, SourceNotConfigured>> {
  const { threshold } = await dayTiming(db, run.competitionDay);
  const target = threshold ?? (await thresholdBefore(db, run.competitionDay));
  const stored = await storedPublication(db);
  const seen = isPast(stored.refreshedAt, target)
    ? stored
    : await readPublication(db, source, { at: run.at, stored });
  await enqueueAll(db, await dailyNeeds(db, run.at));
  const histories = await requestHistories(db, run.pendingCaseDays);
  if (!histories.ok) {
    return histories;
  }
  const finding = {
    found: findingOf(seen.refreshedAt, threshold),
    lastRefreshAt: seen.refreshedAt,
  };
  const hasLanded = isPast(seen.refreshedAt, target);
  await db.transaction(async (tx) => settleLateDays(tx, { ...run, ...finding, hasLanded }));
  return ok(finding);
}
