// The forecast of a tracked case as the read model of tracking gives it back (SUI-08 to
// SUI-10, CL-SUI-03, CL-SUI-05): its stored versions, its stored freeze, and, while none is
// stored, the forecast that the freeze would choose at its game's tip-off.

import { frozenForecast } from '@/lib/stats-engine';

import { instantOf, required } from './stored-values';

import type { ForecastVersionRow, TrackedCaseRow } from './types';
import type { Forecast, ForecastVersion } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * The stored forecast of a tracked case once chosen (SUI-08 to SUI-10, CL-SUI-03, CL-SUI-05):
 * frozen against its measured game's scheduled start, late at the instant of its computation,
 * or none, with whether a late forecast is still awaited.
 */
export type FrozenForecast =
  | Readonly<{ state: 'frozen' | 'late'; forecast: Forecast; frozenAt: EpochMs }>
  | Readonly<{ state: 'none'; frozenAt: EpochMs; awaitingLateForecast: boolean }>;

/** A stored forecast version, its forecast null when none was in force from its instant (SUI-09). */
export type StoredForecastVersion = ForecastVersion & Readonly<{ id: number }>;

/** The forecast that the freeze would choose at the tip-off of the case's game, while none is frozen. */
export type ForecastAtTipOff = Readonly<{ tipOffAt: EpochMs; forecast: Forecast | null }>;

type ForecastColumns = Readonly<{
  source: ForecastVersionRow['source'] | null;
  level: ForecastVersionRow['level'];
  direction: ForecastVersionRow['direction'];
  announcedMeanGap: number | null;
  caseCount: number | null;
  profileConfidence: ForecastVersionRow['profileConfidence'];
}>;

/** The forecast that stored columns hold, null for the source `none` (SUI-08). */
function forecastOf(columns: ForecastColumns): Forecast | null {
  const { source } = columns;
  if (source !== 'player_profile' && source !== 'general_trend') {
    return null;
  }
  return {
    source,
    level: required(columns.level),
    direction: required(columns.direction),
    announcedMeanGap: required(columns.announcedMeanGap),
    caseCount: required(columns.caseCount),
    profileConfidence: required(columns.profileConfidence),
  };
}

/** A stored forecast version with its instant and its forecast (SUI-09, CL-SUI-03). */
export function versionOf(row: ForecastVersionRow): StoredForecastVersion {
  return { id: row.id, effectiveAt: instantOf(row.effectiveAt), forecast: forecastOf(row) };
}

/**
 * The stored freeze of a tracked case, with its source and its freeze instant, null while its
 * forecast is not chosen (SUI-08 to SUI-10, CL-SUI-05).
 */
export function frozenOf(row: TrackedCaseRow): FrozenForecast | null {
  const { forecastState: state } = row;
  if (state === null) {
    return null;
  }
  const frozenAt = instantOf(required(row.forecastFrozenAt));
  if (state === 'none') {
    return { state, frozenAt, awaitingLateForecast: row.awaitingLateForecast };
  }
  const forecast = forecastOf({
    source: row.forecastSource,
    level: row.forecastLevel,
    direction: row.forecastDirection,
    announcedMeanGap: row.announcedMeanGap,
    caseCount: row.forecastCaseCount,
    profileConfidence: row.forecastProfileConfidence,
  });
  return { state, forecast: required(forecast), frozenAt };
}

/**
 * The forecast that the freeze would choose at `tipOffAt`, the last version strictly before
 * it, null without a game (SUI-09, CL-SUI-03, CL-SUI-13).
 */
export function forecastAtTipOff(
  versions: readonly StoredForecastVersion[],
  tipOffAt: EpochMs | null,
): ForecastAtTipOff | null {
  if (tipOffAt === null) {
    return null;
  }
  const freeze = frozenForecast(versions, tipOffAt);
  return { tipOffAt, forecast: freeze.state === 'frozen' ? freeze.forecast : null };
}
