// The recomputation of a sheet's caveats after a change to one of their inputs (ALE-16,
// ALE-19, ALE-25, CL-ALE-07), which every later update of a sheet calls. The set is that of
// produce-caveats.ts, written by caveat-rows.ts; an event that joins a sheet goes through
// `rewriteCaveats` instead, which after the freeze still adds what the event brings.
import 'server-only';

import { writeCaveats } from './caveat-rows';
import { sheetCaveatSet } from './produce-caveats';
import { isBeforeTipOff } from './produce-facts';

import type { AlertSheetRow, NewAlertSheetUpdateRow } from './types';
import type { Transaction } from '@/lib/db';

/**
 * Recomputes the caveats of `sheet` as a whole after a change made at `at` (ALE-16, ALE-19,
 * ALE-25, CL-ALE-07), until they freeze: once the freeze is recorded, or from the scheduled
 * start of the sheet's current expected game even while it is not, it writes nothing. Gives
 * the `caveats_changed` entry when the stored set changed, for the caller to insert, and null
 * otherwise: a caller that also moves the late mark writes one such entry, not two.
 *
 * The caller holds the lock of the sheet's row, and passes the row as it now stands: its
 * `isLate` decides the `late_sheet` caveat, so a caller that has just changed the late mark
 * passes the row with its new value.
 */
export async function recomputeCaveats(
  tx: Transaction,
  sheet: AlertSheetRow,
  at: Date,
): Promise<NewAlertSheetUpdateRow | null> {
  if (sheet.caveatsFrozenAt !== null || !(await isBeforeTipOff(tx, { sheetId: sheet.id, at }))) {
    return null;
  }
  const caveats = await sheetCaveatSet(tx, sheet);
  const changed = await writeCaveats(tx, { sheetId: sheet.id, caveats, at }, { kind: 'whole' });
  return changed > 0 ? { alertSheetId: sheet.id, occurredAt: at, kind: 'caveats_changed' } : null;
}
