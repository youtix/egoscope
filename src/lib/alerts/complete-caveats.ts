// The caveats that a section's profile values bring when they enter (ALE-05, ALE-16,
// ALE-19, CL-ALE-07): the small sample and the incomplete or earlier-version profile of its
// type, computed once from the sheet as stored, with the thresholds in force then, before
// the caveats freeze as after it. Every other caveat of the sheet keeps its row. The form of
// the direction caveat, which the values give too, is not stored: it follows the verdict of
// the section's snapshot.
import 'server-only';

import { alertSheetCaveats } from '@/lib/db';

import { sheetCaveatSet } from './produce-caveats';

import type { AlertSheetRow } from './types';
import type { Transaction } from '@/lib/db';
import type { CaveatKind } from '@/lib/stats-engine';

/** The stored caveats that a section's profile values bring (CL-ALE-07). */
const VALUE_CAVEAT_KINDS: ReadonlySet<CaveatKind> = new Set([
  'small_sample',
  'incomplete_or_earlier_version',
]);

/** A section whose values entered: its sheet as its row stores it, its type and the instant. */
type CompletedSection = Readonly<{
  sheet: Pick<AlertSheetRow, 'id' | 'playerId' | 'isLate'>;
  eventTypeId: string;
  at: Date;
}>;

/**
 * Writes the caveats that the values of the sheet's section of `eventTypeId` bring (ALE-05,
 * ALE-16, ALE-19, CL-ALE-07), once its snapshots are written: the small sample and the
 * incomplete or earlier-version profile of that type, computed at `at` with the parameters
 * in force, adding the rows that the sheet does not hold yet and removing none. Gives
 * whether it wrote one. It writes no update entry: the caller writes one for the sheet, and
 * holds the rows of the player and of the sheet.
 */
export async function didCompleteCaveats(
  tx: Transaction,
  { sheet, eventTypeId, at }: CompletedSection,
): Promise<boolean> {
  const caveats = await sheetCaveatSet(tx, sheet);
  const rows = caveats
    .filter((caveat) => 'eventTypeId' in caveat)
    .filter((caveat) => VALUE_CAVEAT_KINDS.has(caveat.kind) && caveat.eventTypeId === eventTypeId)
    .map((caveat) => ({
      alertSheetId: sheet.id,
      kind: caveat.kind,
      eventTypeId: caveat.eventTypeId,
      computedAt: at,
    }));
  if (rows.length === 0) {
    return false;
  }
  const written = await tx
    .insert(alertSheetCaveats)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: alertSheetCaveats.id });
  return written.length > 0;
}
