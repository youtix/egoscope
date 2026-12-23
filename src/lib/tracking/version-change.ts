// The change that the historical-only value history gives the stored forecast versions of a
// tracked case (SUI-09, CL-SUI-03, CL-SUI-17, CL-SEN-18): which stored versions go and which
// come, compared version by version, each value version judged at the instant of the job that
// wrote it. Apart from forecasts.ts only to keep each file within the size limits.

import { forecastVersions } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import type { StoredForecastVersion } from './stored-forecast';
import type { Recorded } from '@/lib/sensitivity';
import type {
  Forecast,
  ForecastVersion,
  PairValueVersion,
  TrendValueVersion,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * The historical-only versions of a pair's profile and of its type's trend in force at the
 * job, as the engine reads them, each with the instant of the job that wrote it (CL-SEN-18).
 */
export type RecordedHistory = Readonly<{
  pairVersions: readonly (PairValueVersion & Recorded)[];
  trendVersions: readonly (TrendValueVersion & Recorded)[];
}>;

/** A change of a case's stored versions: the rows that go and the versions that come. */
export type VersionChange = Readonly<{
  removed: readonly StoredForecastVersion[];
  added: readonly ForecastVersion[];
}>;

/**
 * When a change of a case's versions is judged: its creation instant, the start of its game,
 * null while none is known, and the job's instant.
 */
export type ChangeTiming = Readonly<{
  createdAt: EpochMs;
  startAt: EpochMs | null;
  at: EpochMs;
}>;

const NO_CHANGE: VersionChange = { removed: [], added: [] };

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

/**
 * The stored versions made equal to those the history derives (SUI-09, CL-SEN-18,
 * CL-SUI-17): in the ordinary case only the new versions come, since value versions are
 * never updated; after a replacement of the values, the versions that the new history no
 * longer gives go.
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
 * The instant from which the history is whole (CL-SEN-18): the latest of the first job instants
 * of its two lists, minus infinity when both are empty. A replacement removes the versions of
 * its list before its one version, and the daily purge those before the first one that a tracked
 * case still needs, so a list tells nothing of the instants before its first job; a replacement
 * dated back, always the first version of its list, therefore counts from its job's instant,
 * and any other version was written at its effective instant.
 */
function wholeFrom({ pairVersions, trendVersions }: RecordedHistory): number {
  const firsts = [pairVersions, trendVersions]
    .filter((versions) => versions.length > 0)
    .map((versions) => Math.min(...versions.map(({ recordedAt }) => recordedAt)));
  return Math.max(...firsts);
}

/**
 * Whether a replacement written since the case's creation dated one of the versions back to
 * that creation or before (CL-SEN-18): the first of its list, since it replaced the others,
 * dated from the waiting cases' creations. A version dated back by a job before the creation
 * was already in force when the case was created, so it replaces none of the case's versions
 * (coordinator ruling of 22 December); one dated after the creation was dated from other
 * cases, the case not awaiting its game at that job, and replaces none of them either.
 */
function isReplaced({ pairVersions, trendVersions }: RecordedHistory, createdAt: EpochMs): boolean {
  return [...pairVersions, ...trendVersions].some(
    ({ effectiveAt, recordedAt }) =>
      effectiveAt < recordedAt && createdAt <= recordedAt && effectiveAt <= createdAt,
  );
}

/**
 * Whether the history holds the values in force since the case's creation (CL-SEN-18,
 * CL-SUI-03): each of its lists is empty or takes effect at or before the creation. The daily
 * purge keeps that much while the refresh follows the case; a case that left `awaiting_game`
 * without an established game is not followed, and the purge may cut its history before it
 * awaits a game again.
 */
function isWholeSinceCreation(
  { pairVersions, trendVersions }: RecordedHistory,
  createdAt: EpochMs,
): boolean {
  return [pairVersions, trendVersions].every(
    (versions) => (versions[0]?.effectiveAt ?? createdAt) <= createdAt,
  );
}

/**
 * The stored versions kept, with those that the history gives after the last one, from the
 * instant it is whole from, and only when they change the forecast (SUI-09, CL-SEN-18).
 */
function appended(last: StoredForecastVersion, history: RecordedHistory): VersionChange {
  // The first version, at the last stored instant or at the instant the history is whole
  // from, comes only when it changes the forecast.
  const from = toEpochMs(Math.max(last.effectiveAt, wholeFrom(history)));
  const after = forecastVersions(history, from);
  return {
    removed: [],
    added: after.filter(
      ({ forecast }, index) => index > 0 || forecastKey(forecast) !== forecastKey(last.forecast),
    ),
  };
}

/**
 * The versions that a case whose game has started gets (SUI-09, CL-SUI-03, CL-SEN-18,
 * CL-SUI-17), each value version judged at the job that wrote it. A replacement whose job came
 * after its creation and before the start, and that dated a version back to that creation,
 * derives its versions again from its creation instant, while the history before the start is
 * whole. Otherwise the case keeps its versions and gets those that the history gives after its
 * last one, a replacement whose job came at the start or after at that job's instant, and only
 * when the forecast changes; a list whose first version was written at the start or after gives
 * no change before that version. A case with no version gets none.
 */
function extended(
  stored: readonly StoredForecastVersion[],
  history: RecordedHistory,
  { createdAt, startAt }: Readonly<{ createdAt: EpochMs; startAt: EpochMs }>,
): VersionChange {
  const last = stored.at(-1);
  if (last === undefined) {
    return NO_CHANGE;
  }
  return wholeFrom(history) < startAt && isReplaced(history, createdAt)
    ? rederived(stored, forecastVersions(history, createdAt))
    : appended(last, history);
}

/**
 * The versions that a case whose game has not started, or none is known, gets (SUI-09,
 * CL-SUI-03, CL-SUI-17, CL-SEN-18): derived again from its creation instant, which replaces
 * the stored ones that the history no longer gives, when it has none, when the history holds
 * the values in force since its creation or when a replacement dated one back to it; otherwise
 * kept and extended, as for a started case, so that no value of a history the purge cut
 * rewrites them.
 */
function followed(
  stored: readonly StoredForecastVersion[],
  history: RecordedHistory,
  createdAt: EpochMs,
): VersionChange {
  const last = stored.at(-1);
  return last === undefined ||
    isWholeSinceCreation(history, createdAt) ||
    isReplaced(history, createdAt)
    ? rederived(stored, forecastVersions(history, createdAt))
    : appended(last, history);
}

/**
 * The change that the `history` in force at the job gives the `stored` versions of a case
 * (SUI-09, CL-SUI-03, CL-SUI-17, CL-SEN-18): derived again from its creation instant while its
 * game has not started at the job's instant, or none is known, from a history that holds the
 * values in force since that creation; kept and extended once it has started, or when the
 * history no longer holds them.
 */
export function versionChange(
  stored: readonly StoredForecastVersion[],
  history: RecordedHistory,
  { createdAt, startAt, at }: ChangeTiming,
): VersionChange {
  return startAt !== null && startAt <= at
    ? extended(stored, history, { createdAt, startAt })
    : followed(stored, history, createdAt);
}

/** The versions that a case holds once its change is written (SUI-09, CL-SEN-18). */
export function versionsAfter(
  stored: readonly StoredForecastVersion[],
  { removed, added }: VersionChange,
): readonly ForecastVersion[] {
  return [...stored.filter((version) => !removed.includes(version)), ...added];
}
