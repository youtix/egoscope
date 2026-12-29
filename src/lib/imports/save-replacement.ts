// What a replacement deletes at the save of an import (IMP-29, CL-IMP-20): the lock of the scope
// that the preview announced, before the save's first write, then its deletion once the new
// import has its row. Internal to the module, out of its barrel.
import 'server-only';

import { isDeepStrictEqual } from 'node:util';

import { asc, inArray } from 'drizzle-orm';

import { events } from '@/lib/db';
import { eraseEvent } from '@/lib/events';
import { eraseEventData } from '@/lib/sensitivity';

import { replacementScope } from './duplicates';

import type { ReplacementScope } from './duplicates';
import type { Transaction } from '@/lib/db';
import type { RetainedPeriod } from '@/lib/stats-engine';

/** The events of the scope `replacement`, of every type, in ascending id. */
function eventIdsOf(replacement: ReplacementScope): readonly number[] {
  return replacement.types
    .flatMap(({ playerEventIds }) => playerEventIds)
    .toSorted((one, other) => one - other);
}

/**
 * Locks, in the save's transaction `tx`, every event of the scope `replacement`, in one
 * statement and in ascending id, before any case lock (`sensitivity.eraseEventData`), then
 * tells whether the scope is still the same for the player and his retained periods: the same
 * events under each type and the same counts (IMP-29, CL-IMP-20, CL-IHM-18). A correction, a
 * withdrawal or a deletion made on another device since the preview was computed makes it
 * differ. The scope is read again after the lock and not before: a statement that waited for
 * a lock sees what was committed meanwhile, and so does the read that follows it. An empty
 * scope has nothing to lock. Writes nothing.
 */
export async function isScopeSameOnceLocked(
  tx: Transaction,
  {
    playerId,
    retainedPeriods,
    replacement,
  }: Readonly<{
    playerId: string;
    retainedPeriods: readonly RetainedPeriod[];
    replacement: ReplacementScope;
  }>,
): Promise<boolean> {
  const eventIds = eventIdsOf(replacement);
  if (eventIds.length > 0) {
    await tx
      .select({ id: events.id })
      .from(events)
      .where(inArray(events.id, [...eventIds]))
      .orderBy(asc(events.id))
      .for('update');
  }
  return isDeepStrictEqual(await replacementScope(tx, playerId, retainedPeriods), replacement);
}

/**
 * Deletes, in the save's transaction `tx`, the events of the scope `replacement`, which
 * `isScopeSameOnceLocked` has locked, in ascending id (IMP-29, CL-IMP-20): each with its sources,
 * warnings and corrections and with one tally exit, a count alone that names the new import
 * `importId` (SEN-33), then the case that it leaves without an event, a case that keeps
 * another one staying as it was (CL-VUE-03). The traces of the earlier imports stay, their
 * reference to it null (IMP-31). The journal entry and the recalculation of the whole import
 * are the save's. Throws, as a bug, for an event that no longer exists although its row was
 * locked.
 */
export async function deleteReplaced(
  tx: Transaction,
  { importId, replacement }: Readonly<{ importId: number; replacement: ReplacementScope }>,
): Promise<void> {
  for (const eventId of eventIdsOf(replacement)) {
    const erased = await eraseEvent(tx, eventId, { kind: 'replaced_at_import', importId });
    if (!erased.ok) {
      throw new Error(`The replaced event ${String(eventId)}, locked by the save, is gone.`);
    }
    await eraseEventData(tx, erased.value.caseId, 'replaced_at_import');
  }
}
