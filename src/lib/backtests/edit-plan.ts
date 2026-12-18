// The planned types of a backtest request as its update and its reduction read and write
// them (CL-BKT-07 to CL-BKT-09): every read and every write names the edited request, so
// that the other requests, imported ones included, keep their own rows.
import 'server-only';

import { and, eq, notInArray } from 'drizzle-orm';

import { backtestRequestTypes } from '@/lib/db';
import { broadeningVersions, getType, validatedSheets } from '@/lib/taxonomy';

import { coverage, latestOf } from './coverage';
import { attachedEventTypes } from './detection-reads';

import type { Reader } from './request-reads';
import type { Transaction } from '@/lib/db';
import type { CoveredResearchType, PlannedType } from '@/lib/stats-engine';
import type { TypeDetail, ValidatedSheet } from '@/lib/taxonomy';

/**
 * The planned types of the request, the requested ones and those a reduction took out
 * (CL-BKT-07).
 */
export async function plannedTypes(db: Reader, requestId: number): Promise<readonly PlannedType[]> {
  const rows = await db
    .select({
      eventTypeId: backtestRequestTypes.eventTypeId,
      periodStartOn: backtestRequestTypes.periodStartOn,
      periodEndOn: backtestRequestTypes.periodEndOn,
      isRequested: backtestRequestTypes.isRequested,
    })
    .from(backtestRequestTypes)
    .where(eq(backtestRequestTypes.backtestRequestId, requestId));
  return rows.map((row) => ({ ...row, periodStartOn: row.periodStartOn ?? undefined }));
}

/**
 * Saves each planned type's period and whether the prompt asks for it, in the request's
 * own rows only (CL-BKT-07, CL-BKT-08, CL-BKT-09).
 */
export async function savePlan(
  tx: Transaction,
  requestId: number,
  plan: readonly PlannedType[],
): Promise<void> {
  await Promise.all(
    plan.map(async (type) =>
      tx
        .update(backtestRequestTypes)
        .set({
          periodStartOn: type.periodStartOn ?? null,
          periodEndOn: type.periodEndOn,
          isRequested: type.isRequested,
        })
        .where(
          and(
            eq(backtestRequestTypes.backtestRequestId, requestId),
            eq(backtestRequestTypes.eventTypeId, type.eventTypeId),
          ),
        ),
    ),
  );
}

/** The validated research types with their current sheets, and their identifiers (CL-BKT-03). */
export async function researchSheets(
  tx: Transaction,
): Promise<Readonly<{ sheets: readonly ValidatedSheet[]; ids: ReadonlySet<string> }>> {
  const sheets = await validatedSheets(tx, 'research_prompt');
  return { sheets, ids: new Set(sheets.map((sheet) => sheet.id)) };
}

/**
 * The research types an update adds (CL-BKT-08 step 1): those validated or reactivated
 * after the request's creation, by their dated transitions (TAX-10), that it does not
 * plan; one validated before it stays out, and a planned one reactivated since (TAX-32)
 * keeps its row; and in Lot 2 the type of every attached detected event that is neither
 * dismissed nor withdrawn and that it does not plan, whenever that type was validated.
 */
export async function addedSheets(
  tx: Transaction,
  createdAt: Date,
  {
    requestId,
    sheets,
    planned,
  }: Readonly<{
    requestId: number;
    sheets: readonly ValidatedSheet[];
    planned: readonly PlannedType[];
  }>,
): Promise<readonly ValidatedSheet[]> {
  const plannedIds = new Set(planned.map((type) => type.eventTypeId));
  const candidates = sheets.filter((sheet) => !plannedIds.has(sheet.id));
  const types = await Promise.all(candidates.map(async (sheet) => getType(tx, sheet.id)));
  const validatedSince = new Set(
    types
      .filter((type): type is TypeDetail => type !== null)
      .filter((type) =>
        type.transitions.some(
          (transition) => transition.to === 'validated' && transition.at > createdAt.getTime(),
        ),
      )
      .map((type) => type.id),
  );
  // Lot 2 (CL-BKT-08 step 1): the type of every attached detected event that is neither
  // dismissed nor withdrawn and that the request does not plan, as for the deadline
  // (CL-BKT-23).
  const attached = await attachedEventTypes(tx, requestId);
  return candidates.filter((sheet) => validatedSince.has(sheet.id) || attached.has(sheet.id));
}

/**
 * The added types with the player's coverage of them, which a supplement reads
 * (CL-BKT-05); none, and no read of the coverage, when no type is added.
 */
export async function coveredTypes(
  tx: Transaction,
  playerId: string,
  added: readonly ValidatedSheet[],
): Promise<readonly CoveredResearchType[]> {
  if (added.length === 0) {
    return [];
  }
  const ids = added.map((sheet) => sheet.id);
  const versions = await broadeningVersions(tx, ids);
  const entries = await coverage(tx, playerId);
  return entries
    .filter((entry) => ids.includes(entry.eventTypeId))
    .map((entry) => ({
      eventTypeId: entry.eventTypeId,
      isCalendarDerived: false,
      coveredPeriods: entry.coveredPeriods,
      latestBroadeningVersion: latestOf(versions.get(entry.eventTypeId)),
    }));
}

type TypeChanges = Readonly<{
  added: readonly ValidatedSheet[];
  plan: readonly PlannedType[];
  validatedIds: ReadonlySet<string>;
}>;

/**
 * Drops the request's types no longer validated, from its planned types too (CL-BKT-07,
 * CL-BKT-08 step 2), and writes the added types that have a day to research, each at its
 * current sheet version.
 */
export async function writeTypeChanges(
  tx: Transaction,
  requestId: number,
  { added, plan, validatedIds }: TypeChanges,
): Promise<void> {
  await tx
    .delete(backtestRequestTypes)
    .where(
      and(
        eq(backtestRequestTypes.backtestRequestId, requestId),
        notInArray(backtestRequestTypes.eventTypeId, [...validatedIds]),
      ),
    );
  const rows = added.flatMap((sheet) => {
    const type = plan.find((planned) => planned.eventTypeId === sheet.id);
    return type === undefined
      ? []
      : {
          backtestRequestId: requestId,
          eventTypeId: sheet.id,
          sheetVersionNumber: sheet.versionNumber,
          periodStartOn: type.periodStartOn ?? null,
          periodEndOn: type.periodEndOn,
        };
  });
  if (rows.length > 0) {
    await tx.insert(backtestRequestTypes).values(rows);
  }
}
