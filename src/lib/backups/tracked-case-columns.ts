// The Lot 2 columns of the cases spreadsheet (operations.md §5.3, TRV-52): a tracked case's
// recording timing, its stored frozen or late forecast and its category, read from the stored
// columns of `tracked_cases` through `@/lib/db`, since backups is machinery and reads no domain
// module (module map, section 1.2). Each is empty for a case that has no tracked case, as a
// historical case has none, and none of them exists while the build serves Lot 1.

import { sql } from 'drizzle-orm';

import { cases, games, trackedCases } from '@/lib/db';
import { activeLot } from '@/lib/env';

import type { CsvColumns } from './queries';
import type { Lot } from '@/lib/env';
import type { SQL } from 'drizzle-orm';

/** `value`, read on the tracked case of the exported case, null for a case that has none. */
function ofTrackedCase(value: SQL): SQL {
  return sql`(select ${value} from ${trackedCases} where ${trackedCases.caseId} = ${cases.id})`;
}

// The columns of a tracked case, after the core's: `games` is the measured game that the page of
// the cases joins, so that the recording timing is empty while the case names no measured game
// (SUI-06), and the forecast columns are empty while the case's forecast is not chosen (SUI-10).
const TRACKED_CASE_COLUMNS: CsvColumns = [
  ['recorded_in_time', ofTrackedCase(sql`${cases.createdAt} < ${games.scheduledStartAt}`)],
  ['forecast_source', ofTrackedCase(sql`${trackedCases.forecastSource}`)],
  ['forecast_level', ofTrackedCase(sql`${trackedCases.forecastLevel}`)],
  ['forecast_direction', ofTrackedCase(sql`${trackedCases.forecastDirection}`)],
  ['forecast_announced_gap', ofTrackedCase(sql`${trackedCases.announcedMeanGap}`)],
  ['forecast_late', ofTrackedCase(sql`${trackedCases.forecastState} = 'late'`)],
  ['category', ofTrackedCase(sql`${trackedCases.category}`)],
];

/**
 * The columns of a tracked case that the cases spreadsheet adds after the core's (TRV-52,
 * SUI-06, SUI-10, SUI-22): `recorded_in_time`, true when the case was created strictly before
 * its measured game's scheduled start; `forecast_source`, `forecast_level`, `forecast_direction`
 * and `forecast_announced_gap` of its stored freeze, the source `none` for a freeze without a
 * forecast; `forecast_late`, true only for a late forecast; and `category`. None in Lot 1, and
 * `lot` is the lot that the build serves unless given.
 */
export function trackedCaseColumns(lot: Lot = activeLot()): CsvColumns {
  return lot === 1 ? [] : TRACKED_CASE_COLUMNS;
}
