// The late mark of an alert sheet at its closure (ALE-24, CL-ALE-04, CL-ALE-07).
import 'server-only';

import { and, eq } from 'drizzle-orm';

import { alertSheetCaveats, alertSheetExpectedGames } from '@/lib/db';
import { isLateSheet } from '@/lib/stats-engine';

import { instant, instantOrNull, oncePerCase } from './sheet-values';

import type { AlertSheetRow, NewAlertSheetUpdateRow } from './types';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** A closure under way: its transaction, the open sheet it closes and its instant. */
export type Closure = Readonly<{ tx: Transaction; sheet: AlertSheetRow; at: Date }>;

/** What the late mark reads of an event of the sheet: its section, its event and case, and its case's measured game. */
type MarkEvent = Readonly<{
  sectionKind: string;
  eventId: number;
  caseId: number | null;
  measuredGameStartAt: Date | null;
}>;

/** The scheduled start of the sheet's current expected game, null while none is known (ALE-15). */
async function expectedGameStartOf(tx: Transaction, sheetId: number): Promise<EpochMs | null> {
  const [entry] = await tx
    .select({ scheduledStartAt: alertSheetExpectedGames.scheduledStartAt })
    .from(alertSheetExpectedGames)
    .where(
      and(
        eq(alertSheetExpectedGames.alertSheetId, sheetId),
        eq(alertSheetExpectedGames.state, 'current'),
      ),
    );
  return instantOrNull(entry?.scheduledStartAt ?? null);
}

/**
 * The late mark at a closure (ALE-24, CL-ALE-04, CL-ALE-07). The mark follows the initial
 * section alone (§2.2 and §2.4 of the alert sheets' data model): it is judged against the
 * measured game of the first case of that section that has one, by the order of their
 * events' identifiers, or against the current expected game while none has. When the
 * initial section has no event that is not dismissed, which the owner's dismissals leave
 * of a reopened sheet that a later section kept open, the mark keeps its value, as
 * CL-ALE-04 says once the measured game is established: it is not recomputed and the
 * closure writes no entry and no caveat for it, so that the expected game never flips a
 * mark that an earlier closure set against the measured game. When the mark changes, it
 * gives its `late_mark_changed` entry, and the `late_sheet` caveat is written or removed
 * with its own `caveats_changed` entry, after the freeze of the other caveats too (§2.4).
 */
export async function recomputeLateMark(
  { tx, sheet, at }: Closure,
  live: readonly MarkEvent[],
): Promise<Readonly<{ isLate: boolean; entries: readonly NewAlertSheetUpdateRow[] }>> {
  const initial = oncePerCase(live.filter((row) => row.sectionKind === 'initial'));
  if (initial.length === 0) {
    return { isLate: sheet.isLate, entries: [] };
  }
  const measuredStartAt =
    initial.find((row) => row.measuredGameStartAt !== null)?.measuredGameStartAt ?? null;
  const isLate = isLateSheet({
    producedAt: instant(sheet.producedAt),
    profileValuesEnteredAt: instantOrNull(sheet.profileValuesEnteredAt),
    expectedGameStartAt: await expectedGameStartOf(tx, sheet.id),
    measuredGameStartAt: instantOrNull(measuredStartAt),
  });
  if (isLate === sheet.isLate) {
    return { isLate, entries: [] };
  }
  const ofSheet = eq(alertSheetCaveats.alertSheetId, sheet.id);
  await (isLate
    ? tx
        .insert(alertSheetCaveats)
        .values({ alertSheetId: sheet.id, kind: 'late_sheet', computedAt: at })
    : tx.delete(alertSheetCaveats).where(and(ofSheet, eq(alertSheetCaveats.kind, 'late_sheet'))));
  const entry = { alertSheetId: sheet.id, occurredAt: at } as const;
  return {
    isLate,
    entries: [
      { ...entry, kind: 'late_mark_changed', detail: { isLate } },
      { ...entry, kind: 'caveats_changed' },
    ],
  };
}
