// The change that the historical-only value history gives the stored forecast versions of a
// tracked case (SUI-09, CL-SUI-03, CL-SUI-17, CL-SEN-18): which stored versions go and which
// come, compared version by version. Apart from forecasts.ts only to keep each file within the
// size limits.

import type { StoredForecastVersion } from './stored-forecast';
import type { Forecast, ForecastVersion } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** A change of a case's stored versions: the rows that go and the versions that come. */
export type VersionChange = Readonly<{
  removed: readonly StoredForecastVersion[];
  added: readonly ForecastVersion[];
}>;

const NO_CHANGE: VersionChange = { removed: [], added: [] };

/**
 * When a change of a case's versions is judged: the start of its game, null while none is
 * known; the job's instant; the forecast in force then; and the start of the last game-tracking
 * run that succeeded, null before the first.
 */
export type ChangeTiming = Readonly<{
  startAt: EpochMs | null;
  at: EpochMs;
  inForce: Forecast | null;
  seenAt: EpochMs | null;
}>;

/** A forecast written field by field, `none` without one, to compare stored and derived versions. */
function forecastKey(forecast: Forecast | null): string {
  if (forecast === null) {
    return 'none';
  }
  const { source, level, direction, announcedMeanGap, caseCount, profileConfidence } = forecast;
  return [source, level, direction, announcedMeanGap, caseCount, profileConfidence].join(' ');
}

/** A version written with its instant and its forecast. */
function versionKey(version: ForecastVersion): string {
  return `${String(version.effectiveAt)} ${forecastKey(version.forecast)}`;
}

/** Whether two lists hold the same versions, in the same order. */
function isSameList(left: readonly ForecastVersion[], right: readonly ForecastVersion[]): boolean {
  const keys = (versions: readonly ForecastVersion[]) =>
    versions.map((version) => versionKey(version)).join('\n');
  return keys(left) === keys(right);
}

/**
 * The stored versions made equal to those the history derives, for a case whose game has not
 * started or is not known (SUI-09, CL-SEN-18, CL-SUI-17): in the ordinary case only the new
 * versions come, since value versions are never updated; after a replacement of the values,
 * the versions that the new history no longer gives go.
 */
function rederived(
  stored: readonly StoredForecastVersion[],
  derived: readonly ForecastVersion[],
): VersionChange {
  const storedKeys = new Set(stored.map((version) => versionKey(version)));
  const derivedKeys = new Set(derived.map((version) => versionKey(version)));
  return {
    removed: stored.filter((version) => !derivedKeys.has(versionKey(version))),
    added: derived.filter((version) => !storedKeys.has(versionKey(version))),
  };
}

/**
 * The versions that a case whose game has started gets, its stored ones kept since the freeze
 * reads the last one before that start (SUI-09, CL-SUI-03, CL-SEN-18, CL-SUI-17). A value
 * version appended takes effect when it is written, so the last succeeded run already stored
 * every version effective at its start or before: when the history gives the stored versions up
 * to that start, or to the last stored instant if later, and nothing else, the case gets the
 * versions that it gives after, each at its own instant; otherwise a replacement dated its values
 * back, and the case gets one version at `at` when the forecast in force changes. A case with no
 * version gets none.
 */
function extended(
  stored: readonly StoredForecastVersion[],
  derived: readonly ForecastVersion[],
  { inForce, at, seenAt }: ChangeTiming,
): VersionChange {
  const last = stored.at(-1);
  if (last === undefined) {
    return NO_CHANGE;
  }
  const seen = Math.max(last.effectiveAt, seenAt ?? last.effectiveAt);
  const known = derived.filter(({ effectiveAt }) => effectiveAt <= seen);
  if (isSameList(known, stored)) {
    return { removed: [], added: derived.filter(({ effectiveAt }) => effectiveAt > seen) };
  }
  return forecastKey(inForce) === forecastKey(last.forecast)
    ? NO_CHANGE
    : { removed: [], added: [{ effectiveAt: at, forecast: inForce }] };
}

/**
 * The change that the versions `derived` from the history give the `stored` versions of a case
 * (SUI-09, CL-SUI-03, CL-SUI-17, CL-SEN-18): kept and extended once its game has started at the
 * job's instant, made equal to them before.
 */
export function versionChange(
  stored: readonly StoredForecastVersion[],
  derived: readonly ForecastVersion[],
  timing: ChangeTiming,
): VersionChange {
  return timing.startAt !== null && timing.startAt <= timing.at
    ? extended(stored, derived, timing)
    : rederived(stored, derived);
}

/** The versions that a case holds once its change is written (SUI-09, CL-SEN-18). */
export function versionsAfter(
  stored: readonly StoredForecastVersion[],
  { removed, added }: VersionChange,
): readonly ForecastVersion[] {
  return [...stored.filter((version) => !removed.includes(version)), ...added];
}
