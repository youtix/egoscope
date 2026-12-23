// The forecast that a regrouping exit keeps (tracking data model 1.6, CL-SUI-16): the one that
// the freeze rule gives at the measured game's start for a tracked case that goes. Apart from
// `references.ts` only to keep each file and its tests within the size limits.

import { asc, eq } from 'drizzle-orm';

import { forecastVersions } from '@/lib/db';

import { followVersions, forecastAtStart, isFollowed } from './forecasts';
import { runReads } from './late-forecast';
import { versionOf } from './stored-forecast';

import type { FollowedSubject } from './forecasts';
import type { TrackedCaseRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Forecast } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** A tracked case that goes: its row, with what the refresh reads of its case to follow it. */
type LeavingForecast = FollowedSubject & Readonly<{ tracked: TrackedCaseRow }>;

/**
 * The forecast that the case had at its measured game's start by the freeze rule (SUI-09,
 * CL-SUI-16): its stored frozen or late forecast, which reads no history; otherwise that of its
 * stored versions, brought up to the history in force at `at` in memory as the refresh would,
 * when the refresh follows it.
 */
export async function forecastAtExit(
  tx: Transaction,
  leaving: LeavingForecast,
  { startAt, at }: Readonly<{ startAt: EpochMs; at: EpochMs }>,
): Promise<Forecast | null> {
  const { tracked } = leaving;
  if (tracked.forecastState !== null) {
    return forecastAtStart(tracked, [], startAt);
  }
  const rows = await tx
    .select()
    .from(forecastVersions)
    .where(eq(forecastVersions.trackedCaseId, tracked.id))
    .orderBy(asc(forecastVersions.effectiveAt));
  const stored = rows.map((row) => versionOf(row));
  if (!isFollowed(leaving)) {
    return forecastAtStart(tracked, stored, startAt);
  }
  const run = { reads: runReads(tx, at), at };
  const { versions } = await followVersions(leaving, { stored, startAt }, run);
  return forecastAtStart(tracked, versions, startAt);
}
