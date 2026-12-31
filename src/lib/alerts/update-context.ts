// The two dated updates of an alert sheet that change neither its expected game nor its
// state: a new source of one of its events (ALE-21) and a corrected context (ALE-25,
// CL-ALE-07), with the read that locks the sheet of an event. Neither emits an outbox fact,
// so neither sends a message (TEL-12, TEL-17).
import 'server-only';

import { eq } from 'drizzle-orm';

import { alertSheets, alertSheetUpdates } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { lockPlayer } from '@/lib/players';
import { now } from '@/lib/time';

import { sheetOfEvent } from './queries';
import { recomputeCaveats } from './update-caveats';

import type { Writer } from './outcome-changes';
import type { AlertSheetRow } from './types';
import type { Transaction } from '@/lib/db';

/**
 * The row of the sheet that the event `playerEventId` is on, locked until the caller's
 * transaction `tx` ends, or null when the event is gone or on no sheet (ALE-03, ALE-21,
 * ALE-25). The row of the event's player is locked first, `no key update`, then the sheet's,
 * and which sheet holds the event is read between the two, so that a change made while the
 * player's lock was awaited is seen.
 */
export async function lockSheetOfEvent(
  tx: Transaction,
  playerEventId: number,
): Promise<AlertSheetRow | null> {
  const event = await getEvent(tx, playerEventId);
  if (event === null) {
    return null;
  }
  await lockPlayer(tx, event.playerId, 'no key update');
  const placement = await sheetOfEvent(tx, playerEventId);
  if (placement === null) {
    return null;
  }
  const [sheet] = await tx
    .select()
    .from(alertSheets)
    .where(eq(alertSheets.id, placement.number))
    .for('update');
  return sheet ?? null;
}

/**
 * Records on its sheet that the event `playerEventId` gained the source of the article
 * `articleId` (ALE-21): one `source_added` entry, whatever the sheet's state, and nothing
 * else, since the sources, the reference date and the lead time are read from the event,
 * which the caller has already changed. An event on no sheet records nothing.
 *
 * An older source that moved the reference date may change the expected game: the caller
 * then calls `onExpectedGameChanged`. A source that the owner gives has no article, and
 * calls nothing here.
 */
export async function addSource(
  db: Writer,
  { playerEventId, articleId }: Readonly<{ playerEventId: number; articleId: number }>,
): Promise<void> {
  await db.transaction(async (tx) => {
    const sheet = await lockSheetOfEvent(tx, playerEventId);
    if (sheet === null) {
      return;
    }
    await tx.insert(alertSheetUpdates).values({
      alertSheetId: sheet.id,
      occurredAt: new Date(now()),
      kind: 'source_added',
      playerEventId,
      detail: { articleId },
    });
  });
}

/**
 * Records on its sheet that the context of the event `playerEventId`, which the caller has
 * already written, was corrected (ALE-25, CL-ALE-07): one `context_corrected` entry, whatever
 * the sheet's state, then the caveats, recomputed with their own entry until they freeze. The
 * frozen profile values do not change. An event on no sheet records nothing.
 */
export async function onContextCorrected(db: Writer, playerEventId: number): Promise<void> {
  await db.transaction(async (tx) => {
    const sheet = await lockSheetOfEvent(tx, playerEventId);
    if (sheet === null) {
      return;
    }
    const at = new Date(now());
    await tx.insert(alertSheetUpdates).values({
      alertSheetId: sheet.id,
      occurredAt: at,
      kind: 'context_corrected',
      playerEventId,
    });
    const caveatsChanged = await recomputeCaveats(tx, sheet, at);
    if (caveatsChanged !== null) {
      await tx.insert(alertSheetUpdates).values(caveatsChanged);
    }
  });
}
