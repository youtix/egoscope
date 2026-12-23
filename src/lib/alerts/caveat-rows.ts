// The caveat rows of a sheet (ALE-16, ALE-19, ALE-20, CL-ALE-07): the set that
// produce-caveats.ts computes is written as a whole until the caveats freeze, at the
// scheduled start of the sheet's current expected game even when no task has recorded that
// freeze yet, and afterwards only with what an event joining the sheet brings.
import 'server-only';

import { eq } from 'drizzle-orm';

import { alertSheetCaveats, alertSheetUpdates } from '@/lib/db';

import { sheetCaveatSet } from './produce-caveats';
import { isBeforeTipOff } from './produce-facts';

import type { AlertSheetCaveatRow, AlertSheetRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Caveat } from '@/lib/stats-engine';

/** A caveat row as it is written and compared. */
type CaveatRow = Pick<
  AlertSheetCaveatRow,
  'alertSheetId' | 'kind' | 'eventTypeId' | 'playerEventId' | 'knownContextReasons' | 'computedAt'
>;

/** The row of a caveat of the sheet `sheetId`, computed at `computedAt`. */
function caveatRowOf(sheetId: number, caveat: Caveat, computedAt: Date): CaveatRow {
  return {
    alertSheetId: sheetId,
    kind: caveat.kind,
    eventTypeId: 'eventTypeId' in caveat ? caveat.eventTypeId : null,
    playerEventId: 'playerEventId' in caveat ? caveat.playerEventId : null,
    knownContextReasons: caveat.kind === 'known_context' ? [...caveat.knownContextReasons] : null,
    computedAt,
  };
}

/** What tells two caveat rows apart: their kind, type, event and known-context reasons. */
function keyOf(row: CaveatRow): string {
  return JSON.stringify([row.kind, row.eventTypeId, row.playerEventId, row.knownContextReasons]);
}

/**
 * An event that joined a sheet, as the caveats read it: the event, and the type of the
 * section that the sheet gained for it, null when it went in a section already there.
 */
export type JoinedEvent = Readonly<{ playerEventId: number; addedTypeId: string | null }>;

/**
 * What a write of a sheet's caveats replaces (ALE-16, ALE-19, ALE-20, CL-ALE-07): the
 * whole set, before the caveats freeze; after the freeze, only what an event that joins
 * then brings, the caveats of its own section when the sheet gained one for it, those of
 * the event, and the several-events caveat.
 */
export type CaveatScope = Readonly<{ kind: 'whole' }> | (Readonly<{ kind: 'added' }> & JoinedEvent);

/** Whether `row` is one that an event joining after the freeze brings (ALE-16, ALE-20, CL-ALE-07). */
function isBroughtBy(row: CaveatRow, scope: CaveatScope): boolean {
  return (
    scope.kind === 'whole' ||
    row.kind === 'several_events' ||
    (scope.addedTypeId !== null && row.eventTypeId === scope.addedTypeId) ||
    row.playerEventId === scope.playerEventId
  );
}

/**
 * Writes `caveats` as the caveats of the sheet `sheetId` at `at` (ALE-16, ALE-19, ALE-20,
 * CL-ALE-07): for the whole set, the rows that no longer apply go and the new ones come;
 * for an event that joins after the freeze, only the new caveats it brings come and none
 * goes. Gives the number of rows that went or came, zero when the stored set is unchanged.
 */
export async function writeCaveats(
  tx: Transaction,
  { sheetId, caveats, at }: Readonly<{ sheetId: number; caveats: readonly Caveat[]; at: Date }>,
  scope: CaveatScope,
): Promise<number> {
  const stored = await tx
    .select()
    .from(alertSheetCaveats)
    .where(eq(alertSheetCaveats.alertSheetId, sheetId));
  const rows = caveats.map((caveat) => caveatRowOf(sheetId, caveat, at));
  const kept = new Set(rows.map((row) => keyOf(row)));
  const storedKeys = new Set(stored.map((row) => keyOf(row)));
  const gone = scope.kind === 'whole' ? stored.filter((row) => !kept.has(keyOf(row))) : [];
  for (const row of gone) {
    await tx.delete(alertSheetCaveats).where(eq(alertSheetCaveats.id, row.id));
  }
  const added = rows.filter((row) => !storedKeys.has(keyOf(row)) && isBroughtBy(row, scope));
  if (added.length > 0) {
    await tx.insert(alertSheetCaveats).values(added);
  }
  return gone.length + added.length;
}

/**
 * Recomputes the caveats of `sheet` that `joined` joined at `at` (ALE-16, ALE-19, ALE-20,
 * CL-ALE-07): as a whole before they freeze; once their freeze is recorded, or from the
 * scheduled start of the sheet's current expected game even while it is not, only those
 * the event brings; with a `caveats_changed` entry when the stored set changed.
 */
export async function rewriteCaveats(
  tx: Transaction,
  sheet: AlertSheetRow,
  { joined, at }: Readonly<{ joined: JoinedEvent; at: Date }>,
): Promise<void> {
  const isOpenToChange =
    sheet.caveatsFrozenAt === null && (await isBeforeTipOff(tx, { sheetId: sheet.id, at }));
  const scope: CaveatScope = isOpenToChange ? { kind: 'whole' } : { kind: 'added', ...joined };
  const caveats = await sheetCaveatSet(tx, sheet);
  if ((await writeCaveats(tx, { sheetId: sheet.id, caveats, at }, scope)) > 0) {
    await tx
      .insert(alertSheetUpdates)
      .values({ alertSheetId: sheet.id, occurredAt: at, kind: 'caveats_changed' });
  }
}
