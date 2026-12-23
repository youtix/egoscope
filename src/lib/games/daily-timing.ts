// When the daily statistics update may fetch (module map §2.4, games; STA-32, CL-TRV-23): its
// competition day, the refresh threshold of that day, the database-free probe of the source's
// refresh that a tick makes while the run waits and the check that a database pass makes; the
// series of late competition days that opens "Stats source unavailable" is in
// daily-late-days.ts. The scheduler's wiring of the task binds them
// (SS-task-statistics-update); games imports no scheduler code.
//
// A probe cannot store what it saw, so the pass that a probe's find starts confirms it: the
// check reads the publication again, at most once a probe interval, and stores it in the
// `publication` row of `stats_source_versions`, whose refresh instant then lets the run go.
import { and, eq, isNull, lt, max, notInArray } from 'drizzle-orm';

import { games, statsSourceVersions } from '@/lib/db';
import { getParams } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import { addDays, gameDay, toEpochMs, toIsoDate } from '@/lib/time';
import { bumpCounter } from '@/lib/wake-plan';

import { STATS_SOURCE } from './directory';
import { instant } from './stored-schedule';

import type { Database, Transaction } from '@/lib/db';
import type { SourceVersion, StatsSource } from '@/lib/stats-source';
import type { EpochMs, IsoDate } from '@/lib/time';
import type { WakeProbe } from '@/lib/wake-plan';

/** What a probe found (CL-TRV-23): a refresh past its threshold, or its next call. */
export type RefreshProbeOutcome =
  Readonly<{ found: true }> | Readonly<{ found: false; next: WakeProbe }>;

/** A run of the update that waits for the refresh, as a database pass sees it. */
export type WaitingUpdate = Readonly<{ id: number; dueAt: EpochMs; startedAt: EpochMs }>;

/** Whether a waiting run may fetch, or the probe that a tick makes next. */
export type Readiness = Readonly<{ ready: true }> | Readonly<{ ready: false; probe: WakeProbe }>;

/** A run of the update as the series of late days reads it, newest first (CL-TRV-23). */
export type RecentRun = Readonly<{
  competitionDayOn: IsoDate | null;
  trigger: 'scheduled' | 'on_demand';
  result: 'succeeded' | 'failed' | 'interrupted' | 'source_late' | null;
}>;

/** What a run found: a refresh past its threshold, none by its fetch, or a day without games. */
export type RefreshFinding = 'refresh' | 'no_refresh' | 'no_competition_day';

/** The publication as last stored: its refresh instant, its version and when it was read. */
type SeenPublication = Readonly<{
  refreshedAt: EpochMs | null;
  version: SourceVersion | null;
  readAt: EpochMs | null;
}>;

/** What a probe keeps between its calls: the threshold, the interval and the version last read. */
type ProbeReading = Readonly<{
  threshold: EpochMs;
  intervalMs: number;
  version: SourceVersion | null;
}>;

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
// A call for a file of a few dozen bytes: it ends well within a tick and a pass.
const PUBLICATION_CALL_MS = 10_000;
// One conditional request, which the source's ceilings count whether it answers 200 or 304.
const ONE_REQUEST = { requests: 1 };
const READY = { ready: true } as const;
const FOUND = { found: true } as const;
/** The games played on their day: a postponed or canceled game sets no tip-off to wait for (STA-32). */
export const PLAYED = notInArray(games.status, ['postponed', 'canceled']);
const PUBLICATION_ROW = and(
  eq(statsSourceVersions.statsSource, STATS_SOURCE),
  eq(statsSourceVersions.resource, 'publication'),
  isNull(statsSourceVersions.season),
);

/**
 * The competition day of an update due at `at`: the US Eastern date before that of `at`,
 * whose games the update fetches, every day of the league being a US Eastern date
 * (CL-TRV-03, CL-TRV-23, STA-32).
 */
export function competitionDayOf(at: EpochMs): IsoDate {
  return addDays(gameDay(at), -1);
}

/** The instant after which a refresh holds a day's games: last tip-off plus a delay (STA-32). */
export function refreshThreshold(lastTipOff: EpochMs, delayHours: number): EpochMs {
  return toEpochMs(lastTipOff + delayHours * HOUR_MS);
}

/**
 * The first probe after `at` on the grid of `intervalMs` from `from`, one interval after
 * `from` at the earliest (CL-TRV-23).
 */
export function nextProbeAt(from: EpochMs, at: EpochMs, intervalMs: number): EpochMs {
  const steps = Math.max(1, Math.floor((at - from) / intervalMs) + 1);
  return toEpochMs(from + steps * intervalMs);
}

/** Whether `refreshedAt` is a refresh made after `threshold`, holding a day's games (CL-TRV-23). */
export const isPast = (refreshedAt: EpochMs | null, threshold: EpochMs | null): boolean =>
  refreshedAt !== null && threshold !== null && refreshedAt > threshold;

/** The context of one call of the publication: a short deadline, and a signal of its own. */
const callContext = (at: EpochMs) => ({
  deadline: toEpochMs(at + PUBLICATION_CALL_MS),
  signal: new AbortController().signal,
});

/** A probe due at `dueAt` that compares the refresh with `threshold`, conditional on `version`. */
function probeOf(dueAt: EpochMs, state: ProbeReading): WakeProbe {
  const { threshold, intervalMs, version } = state;
  const intervalMinutes = intervalMs / MINUTE_MS;
  const known = version === null ? {} : { version };
  return { kind: 'stats-source-refresh', dueAt, state: { threshold, intervalMinutes, ...known } };
}

/** The state of `probe`, or null when the plan holds no state this module wrote. */
function stateOf({ state }: WakeProbe): ProbeReading | null {
  const { threshold, intervalMinutes, version } = state;
  if (typeof threshold !== 'number' || typeof intervalMinutes !== 'number' || intervalMinutes < 1) {
    return null;
  }
  const known = typeof version === 'string' ? version : null;
  return {
    threshold: toEpochMs(threshold),
    intervalMs: intervalMinutes * MINUTE_MS,
    version: known,
  };
}

/**
 * The probe of a tick while the update waits (CL-TRV-23, CL-TRV-25): one conditional read of
 * the source's publication with the version it holds, counted through `bumpCounter` for the
 * next pass to hand to the quotas, and no database. It finds work when the refresh is later
 * than its threshold, or when its state is not one it wrote, for the pass to write it again;
 * otherwise, the read failed included, its next call comes on its interval.
 */
export function publicationProbe(
  source: StatsSource,
): (probe: WakeProbe, at: EpochMs) => Promise<RefreshProbeOutcome> {
  return async (probe, at) => {
    const state = stateOf(probe);
    if (state === null) {
      return FOUND;
    }
    await bumpCounter({ probeCall: 'statsSource' }, at)();
    const outcome = await source.getPublication(callContext(at), { knownVersion: state.version });
    const read = outcome.ok && outcome.value.kind === 'read' ? outcome.value : null;
    if (read !== null && isPast(read.data.refreshedAt, state.threshold)) {
      return FOUND;
    }
    const version = read === null ? state.version : read.version;
    return {
      found: false,
      next: probeOf(nextProbeAt(probe.dueAt, at, state.intervalMs), { ...state, version }),
    };
  };
}

/**
 * The last scheduled tip-off of `day` among its games played, a TBD game at its deemed start
 * as stored; null for a day without games (STA-32).
 */
async function lastTipOffOf(db: Database | Transaction, day: IsoDate): Promise<EpochMs | null> {
  const [row] = await db
    .select({ at: max(games.scheduledStartAt) })
    .from(games)
    .where(and(eq(games.gameDayOn, day), PLAYED));
  return row === undefined || row.at === null ? null : instant(row.at);
}

/** The refresh threshold of `day`, null without games, and the probe interval (STA-32). */
export async function dayTiming(
  db: Database | Transaction,
  day: IsoDate,
): Promise<Readonly<{ threshold: EpochMs | null; intervalMs: number }>> {
  const params = await getParams(db);
  const tipOff = await lastTipOffOf(db, day);
  const delayHours = params.get('games.dailyUpdateDelayHours');
  return {
    threshold: tipOff === null ? null : refreshThreshold(tipOff, delayHours),
    intervalMs: params.get('scheduler.statsProbeIntervalMinutes') * MINUTE_MS,
  };
}

/**
 * The refresh threshold of the latest day with games before `day`, which a refresh must pass
 * to hold its games; null before any (STA-32, CL-TRV-23).
 */
export async function thresholdBefore(
  db: Database | Transaction,
  day: IsoDate,
): Promise<EpochMs | null> {
  const [row] = await db
    .select({ on: max(games.gameDayOn) })
    .from(games)
    .where(and(lt(games.gameDayOn, day), PLAYED));
  if (row === undefined || row.on === null) {
    return null;
  }
  const { threshold } = await dayTiming(db, toIsoDate(row.on));
  return threshold;
}

/** The publication as the `publication` row stores it, or nothing read yet. */
export async function storedPublication(db: Database | Transaction): Promise<SeenPublication> {
  const [row] = await db.select().from(statsSourceVersions).where(PUBLICATION_ROW);
  if (row === undefined) {
    return { refreshedAt: null, version: null, readAt: null };
  }
  const { sourceRefreshedAt: refreshed, version, fetchedAt } = row;
  const refreshedAt = refreshed === null ? null : instant(refreshed);
  return { refreshedAt, version, readAt: instant(fetchedAt) };
}

/**
 * Reads the publication through the quota guard, conditional on the stored version, and
 * stores what it answered (STA-42, CL-TRV-23): a new version with its refresh instant, or, for
 * "not modified", the instant of the read. A call deferred or failed stores nothing and gives
 * the stored publication: it opens no incident and writes no journal entry.
 */
export async function readPublication(
  db: Database,
  source: StatsSource,
  { at, stored }: Readonly<{ at: EpochMs; stored: SeenPublication }>,
): Promise<SeenPublication> {
  const guarded = await withQuota(
    db,
    { service: 'statsSource', estimate: ONE_REQUEST, priority: true },
    async () => source.getPublication(callContext(at), { knownVersion: stored.version }),
  );
  if (!guarded.ok || !guarded.value.ok) {
    return stored;
  }
  const answer = guarded.value.value;
  const fetchedAt = new Date(at);
  if (answer.kind === 'not_modified') {
    await db.update(statsSourceVersions).set({ fetchedAt }).where(PUBLICATION_ROW);
    return { ...stored, readAt: at };
  }
  const { version, data } = answer;
  const row = { version, sourceRefreshedAt: new Date(data.refreshedAt), fetchedAt };
  await db
    .insert(statsSourceVersions)
    .values({ statsSource: STATS_SOURCE, resource: 'publication', season: null, ...row })
    .onConflictDoUpdate({
      target: [
        statsSourceVersions.statsSource,
        statsSourceVersions.resource,
        statsSourceVersions.season,
      ],
      set: row,
    });
  return { refreshedAt: data.refreshedAt, version, readAt: at };
}

/**
 * The check of a database pass while the update waits (CL-TRV-23): ready at once after a
 * competition day without games, or once the stored publication holds a refresh past the
 * day's threshold; otherwise it reads the publication again when the last read is a probe
 * interval old, and gives the probe of the next tick, on the grid of that read, or of the
 * run's due instant before any read, as the status line counts it.
 */
export function refreshReadiness(
  source: StatsSource,
): (db: Database, run: WaitingUpdate, at: EpochMs) => Promise<Readiness> {
  return async (db, run, at) => {
    const { threshold, intervalMs } = await dayTiming(db, competitionDayOf(run.dueAt));
    if (threshold === null) {
      return READY;
    }
    const stored = await storedPublication(db);
    const isReadDue = stored.readAt === null || stored.readAt + intervalMs <= at;
    const seen =
      !isReadDue || isPast(stored.refreshedAt, threshold)
        ? stored
        : await readPublication(db, source, { at, stored });
    if (isPast(seen.refreshedAt, threshold)) {
      return READY;
    }
    const dueAt = nextProbeAt(seen.readAt ?? run.dueAt, at, intervalMs);
    return {
      ready: false,
      probe: probeOf(dueAt, { threshold, intervalMs, version: seen.version }),
    };
  };
}
