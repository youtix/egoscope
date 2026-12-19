// The change that the historical-only value history gives the stored forecast versions of a
// tracked case (SUI-09, CL-SUI-03, CL-SUI-17, CL-SEN-18): which stored versions go and which
// come, compared version by version, each value version judged at the instant of the job that
// wrote it. Apart from forecasts.ts only to keep each file within the size limits.

import { forecastVersions } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import type { StoredForecastVersion } from './stored-forecast';
import type {
  Forecast,
  ForecastVersion,
  PairValueVersion,
  TrendValueVersion,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** The instant of the job that wrote a value version, later than its effective instant when a replacement dated it back. */
type Recorded = Readonly<{ recordedAt: EpochMs }>;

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
 * The instant from which the history is whole for a case whose game starts at `startAt`
 * (CL-SEN-18): the latest of the first instants of its two lists, since a replacement or the
 * daily purge removes the versions of a list before its first one; minus infinity when both are
 * empty. A version written at the start or after counts from the instant of its job, so that a
 * replacement dated back, always the first version of its list, reaches no instant before the
 * start; any other version was written at its effective instant.
 */
function wholeFrom({ pairVersions, trendVersions }: RecordedHistory, startAt: EpochMs): number {
  const firsts = [pairVersions, trendVersions]
    .filter((versions) => versions.length > 0)
    .map((versions) =>
      Math.min(
        ...versions.map(({ effectiveAt, recordedAt }) =>
          recordedAt < startAt ? effectiveAt : recordedAt,
        ),
      ),
    );
  return Math.max(...firsts);
}

/**
 * Whether a replacement dated one of the versions back (CL-SEN-18): the first of its list,
 * since it replaced the others, and written before the start when the history is whole from
 * before it.
 */
function isReplaced({ pairVersions, trendVersions }: RecordedHistory): boolean {
  return [...pairVersions, ...trendVersions].some(
    ({ effectiveAt, recordedAt }) => effectiveAt < recordedAt,
  );
}

/**
 * The versions that a case whose game has started gets (SUI-09, CL-SUI-03, CL-SEN-18,
 * CL-SUI-17), each value version judged at the job that wrote it. A replacement whose job came
 * before the start derives its versions again from its creation instant, while the history
 * before the start is whole. Otherwise the case keeps its versions and gets those that the
 * history gives after its last one, a replacement whose job came at the start or after at that
 * job's instant, and only when the forecast changes; a list whose first version was written at
 * the start or after gives no change before that version. A case with no version gets none.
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
  const whole = wholeFrom(history, startAt);
  if (whole < startAt && isReplaced(history)) {
    return rederived(stored, forecastVersions(history, createdAt));
  }
  // The first version, at the last stored instant or at the instant the history is whole
  // from, comes only when it changes the forecast.
  const after = forecastVersions(history, toEpochMs(Math.max(last.effectiveAt, whole)));
  return {
    removed: [],
    added: after.filter(
      ({ forecast }, index) => index > 0 || forecastKey(forecast) !== forecastKey(last.forecast),
    ),
  };
}

/**
 * The change that the `history` in force at the job gives the `stored` versions of a case
 * (SUI-09, CL-SUI-03, CL-SUI-17, CL-SEN-18): derived again from its creation instant while its
 * game has not started at the job's instant, or none is known; kept and extended once it has.
 */
export function versionChange(
  stored: readonly StoredForecastVersion[],
  history: RecordedHistory,
  { createdAt, startAt, at }: ChangeTiming,
): VersionChange {
  return startAt !== null && startAt <= at
    ? extended(stored, history, { createdAt, startAt })
    : rederived(stored, forecastVersions(history, createdAt));
}

/** The versions that a case holds once its change is written (SUI-09, CL-SEN-18). */
export function versionsAfter(
  stored: readonly StoredForecastVersion[],
  { removed, added }: VersionChange,
): readonly ForecastVersion[] {
  return [...stored.filter((version) => !removed.includes(version)), ...added];
}
