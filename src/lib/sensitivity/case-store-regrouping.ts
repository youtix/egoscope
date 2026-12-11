// The regroupings of a write of a player's cases (module map, section 1.10): which events
// each case that the write emptied held, and the case that the earliest-recorded of them
// joined. Internal to the module; `case-store.ts` calls it, and only types come in, so that
// no import cycle appears.
import type { Regrouping } from './types';
import type { CaseId, PlayerEventId } from '@/lib/stats-engine';

/** An event of the evaluation as stored before the write: its identifier and its case, null while it has none. */
export type StoredEventCase = Readonly<{ id: PlayerEventId; caseId: CaseId | null }>;

/** A case as the write left it: its identifier and the events that it holds. */
export type WrittenCase = Readonly<{ caseId: CaseId; eventIds: readonly PlayerEventId[] }>;

/**
 * The regroupings of the cases `emptiedCaseIds`, which the write left without an event, in
 * the order given and one per case that held an event before the write (CL-SUI-16,
 * CL-VUE-03, SEN-36). `storedEvents` holds the events of the evaluation as stored before the
 * write, in their order of recording. An event of an emptied case that is not in the
 * evaluation keeps its case, which is then not emptied, so the events whose stored case is
 * the emptied one are exactly the events it held. `emptiedEventIds` lists them in their
 * order of recording, and the surviving case is the written case of the first of them,
 * whatever its origin. A case that held no event, or whose first event no written case
 * holds, has no regrouping.
 */
export function regroupingsOf(
  emptiedCaseIds: readonly CaseId[],
  storedEvents: readonly StoredEventCase[],
  written: readonly WrittenCase[],
): readonly Regrouping[] {
  return emptiedCaseIds.flatMap((emptiedCaseId) => {
    const emptiedEventIds = storedEvents
      .filter(({ caseId }) => caseId === emptiedCaseId)
      .map(({ id }) => id);
    const [first] = emptiedEventIds;
    if (first === undefined) {
      return [];
    }
    const into = written.find(({ eventIds }) => eventIds.includes(first));
    return into === undefined
      ? []
      : { emptiedCaseId, emptiedEventIds, survivingCaseId: into.caseId };
  });
}
