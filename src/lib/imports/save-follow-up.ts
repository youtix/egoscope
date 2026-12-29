// What follows a saved import (IMP-34), asked in the transaction of the save: the draft of the
// pasted text, the journal entry, the link checks, the recalculation and the statistics.
import 'server-only';

import { discardDraft } from '@/lib/drafts';
import { requestHistory } from '@/lib/games';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { requestRecalculation } from '@/lib/sensitivity';
import { gameDay, now, toEpochMs, toIsoDate } from '@/lib/time';
import { wakeAt } from '@/lib/wake-plan';

import type { ExchangeDate } from '@/lib/ai-exchange';
import type { Transaction } from '@/lib/db';
import type { IsoDate } from '@/lib/time';

const LINK_CHECK_TASK = 'link-check';
const CAUSE = 'new_cases';

/** The day that files an event by season (CL-STA-28): its calendar date as written, or the US date of its instant. */
function seasonDayOf(date: ExchangeDate): IsoDate {
  return date.kind === 'instant' ? gameDay(toEpochMs(date.at)) : toIsoDate(date.on);
}

/**
 * Follows the saved import `importId` of request `requestId`, last in the save's
 * transaction `tx`, once its events, outcomes and coverage are written (IMP-34). It erases
 * the draft of the request's pasted text (IMP-03) and journals that the result was
 * imported. When the save wrote a source, those that joined a saved event included, and the
 * link check is on, it wakes that check (IMP-17). It records a recalculation of the player,
 * even with no event added: his cases are new, or their sources are (CL-SEN-17, IMP-26).
 * It requests the seasons of his career, those of the new events' dates first (STA-42); with
 * no statistics source configured the events stay recorded and their cases wait. It requests
 * no run and calls no outside service; the wakes of the wake plan may outlive a rollback.
 */
export async function followSave(
  tx: Transaction,
  saved: Readonly<{
    requestId: number;
    playerId: string;
    importId: number;
    /** The public dates of the events added, as the result gives them. */
    newEventDates: readonly ExchangeDate[];
    sourcesWritten: number;
  }>,
): Promise<void> {
  const { requestId, playerId, importId, newEventDates, sourcesWritten } = saved;
  await discardDraft(tx, { kind: 'research_result', requestId });
  await record(tx, { messageKey: 'import_saved', importId });
  // Before the recalculation and the statistics, which wake their tasks at the same instant:
  // the plan takes only an earlier one, and one tick serves the three.
  if (sourcesWritten > 0 && (await getParam(tx, 'imports.linkCheckEnabled'))) {
    await wakeAt(now(), LINK_CHECK_TASK);
  }
  await requestRecalculation(tx, { kind: 'import', playerIds: [playerId] }, CAUSE);
  await requestHistory(tx, {
    playerId,
    pendingCaseDays: newEventDates.map((date) => seasonDayOf(date)),
  });
}
