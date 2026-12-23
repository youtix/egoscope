// The validation table (SUI-23 to SUI-30, CL-SUI-20): derived on every read from the stored
// data, never stored (tracking-and-validation.md §1.7, choice 1). It reads in one read-only
// snapshot, hands the stored data to the engine's `validationRows` once, keeps the rows that the
// filters name and adds the header. It informs and stops nothing, and writes nothing (SUI-29).

import { withdrawnEventCount } from '@/lib/events';
import { lastCalculationChange } from '@/lib/params';
import { paramsInForce } from '@/lib/sensitivity';
import { validationRows } from '@/lib/stats-engine';
import { now } from '@/lib/time';

import { validationInput } from './validation-input';

import type { Database } from '@/lib/db';
import type { CalculationChange } from '@/lib/params';
import type { EventTypeId, PlayerId, ValidationRow } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

// One consistent state of every table read, and no write possible (SUI-29).
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

/**
 * The rows to keep of the full table: those that name the player, the type, or both when both
 * are given, besides the overall row and its sub-rows, which are always kept. The keys `player`
 * and `type` of the validation screen's address.
 */
export type ValidationTableFilters = Readonly<{ player?: PlayerId; type?: EventTypeId }>;

/**
 * The validation table (SUI-23 to SUI-25, SUI-28): its rows, and the header's withdrawn-events
 * counter, last change that affects calculations with its journal entry, null while none was
 * made (CL-SUI-04, IHM-51), and the instant it was computed.
 */
export type ValidationTable = Readonly<{
  rows: readonly ValidationRow[];
  withdrawnEventCount: number;
  lastCalculationChange: CalculationChange | null;
  computedAt: EpochMs;
}>;

/** Whether a row of the full table stays under the filters (CL-SUI-20). */
function isKept(row: ValidationRow, { player, type }: ValidationTableFilters): boolean {
  if (row.scope === 'overall' || row.scope === 'overall_subrow') {
    return true;
  }
  const isOfPlayer = player === undefined || ('playerId' in row && row.playerId === player);
  const isOfType = type === undefined || ('eventTypeId' in row && row.eventTypeId === type);
  return isOfPlayer && isOfType;
}

/**
 * Computes the validation table from the stored data (SUI-23 to SUI-29, ALE-29, CL-SUI-02,
 * CL-SUI-04, CL-SUI-06, CL-SUI-10, CL-SUI-11, CL-SUI-16, CL-SUI-19, CL-SUI-20, CL-DET-09): in one
 * read-only snapshot, the engine's rows over every tracked case, regrouping exit and valid
 * historical case, at the parameters in force; the cases are judged on their frozen or late
 * forecasts alone. The filters keep rows of that full table, never compute one from a subset, and
 * leave the header unchanged: the withdrawn-events counter, the last change that affects
 * calculations with its journal entry, and the instant of the read. It writes nothing.
 */
export async function validationTable(
  db: Database,
  filters: ValidationTableFilters = {},
): Promise<ValidationTable> {
  return db.transaction(async (tx) => {
    const [input, params, withdrawn, lastChange] = await Promise.all([
      validationInput(tx),
      paramsInForce(tx),
      withdrawnEventCount(tx),
      lastCalculationChange(tx),
    ]);
    return {
      rows: validationRows(input, params).filter((row) => isKept(row, filters)),
      withdrawnEventCount: withdrawn,
      lastCalculationChange: lastChange,
      computedAt: now(),
    };
  }, SNAPSHOT);
}
