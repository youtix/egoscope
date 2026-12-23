// The outbox facts of a sheet's production and of an event joining it (TEL-11, TEL-12,
// TEL-18, CL-ALE-09, CL-ALE-14, CL-ALE-17, CL-TEL-05): what triggered the placement says
// whether a fact is emitted and under which detection pass; whether the sheet was already
// notified, read from its alert message, and the tip-off of its game say whether a joining
// is an alert update.
import 'server-only';

import { and, eq } from 'drizzle-orm';

import { alertSheetExpectedGames, notificationMessageFacts, notificationMessages } from '@/lib/db';
import { deleteFactsOf, emit } from '@/lib/outbox';

import type { Transaction } from '@/lib/db';

/**
 * What places an event on a sheet (TEL-18, CL-ALE-09): the owner's action, such as a
 * classification, a rescue or a detachment, which emits no fact; a detection pass, whose
 * facts carry its identifier; or the import of a research result, whose facts carry none.
 */
export type PlacementTrigger =
  | Readonly<{ kind: 'owner_action' }>
  | Readonly<{ kind: 'pass'; passId: string }>
  | Readonly<{ kind: 'import' }>;

// The statuses of an alert message that count as notified (CL-ALE-17): it went out alone or
// inside a grouped message. A message still to send, deferred or failed is pending, and a
// discarded one was never sent.
const NOTIFIED_STATUSES: ReadonlySet<string> = new Set(['sent', 'grouped']);

/**
 * Whether the sheet `sheetId` was already notified (CL-ALE-17): its alert message is sent
 * or grouped. A pending or discarded message, or none, is not.
 */
export async function isNotified(tx: Transaction, sheetId: number): Promise<boolean> {
  const [message] = await tx
    .select({ status: notificationMessages.status })
    .from(notificationMessageFacts)
    .innerJoin(
      notificationMessages,
      eq(notificationMessages.id, notificationMessageFacts.messageId),
    )
    .where(
      and(
        eq(notificationMessageFacts.messageKind, 'alert'),
        eq(notificationMessageFacts.alertSheetId, sheetId),
      ),
    );
  return message !== undefined && NOTIFIED_STATUSES.has(message.status);
}

/**
 * Emits the fact `kind` about `subjectId` in `tx` as `trigger` says (TEL-18, CL-ALE-09):
 * none after the owner's action, under the pass's identifier after a detection pass, and
 * with none after an import. The outbox keeps one fact per kind and subject, so a placement
 * run again adds none.
 */
export async function emitSheetFact(
  tx: Transaction,
  {
    kind,
    subjectId,
  }: Readonly<{ kind: 'alert_sheet_produced' | 'alert_sheet_updated'; subjectId: number }>,
  trigger: PlacementTrigger,
): Promise<void> {
  if (trigger.kind === 'owner_action') {
    return;
  }
  const fact = { kind, lot2SubjectId: subjectId };
  await (trigger.kind === 'pass' ? emit(tx, fact, trigger.passId) : emit(tx, fact));
}

/** A joining as its fact reads it: the sheet, the `event_added` entry and its instant, and the sheet's state before it. */
export type JoiningFact = Readonly<{
  sheetId: number;
  updateId: number;
  at: Date;
  wasCanceled: boolean;
  isInitialFrozen: boolean;
}>;

/**
 * Whether the instant of a joining comes before the tip-off of its sheet's current expected
 * game (TEL-12, CL-ALE-07), which decides its alert update and the freeze of the caveats:
 * strictly before the start that the live entry records, the deemed start of a game whose
 * time is to be determined included; always so while the expected game is unknown.
 */
export async function isBeforeTipOff(
  tx: Transaction,
  joining: Pick<JoiningFact, 'sheetId' | 'at'>,
): Promise<boolean> {
  const [current] = await tx
    .select({ start: alertSheetExpectedGames.scheduledStartAt })
    .from(alertSheetExpectedGames)
    .where(
      and(
        eq(alertSheetExpectedGames.alertSheetId, joining.sheetId),
        eq(alertSheetExpectedGames.state, 'current'),
      ),
    );
  const start = current?.start ?? null;
  return start === null || joining.at.getTime() < start.getTime();
}

/**
 * Emits again, as `trigger` says, the alert of the sheet `sheetId` that a new event reopens
 * (TEL-11, CL-ALE-14): the earlier fact of its production, consumed or not, goes first, so
 * that the one-fact-per-subject rule of the outbox does not swallow the new one.
 */
async function emitAlertAgain(
  tx: Transaction,
  sheetId: number,
  trigger: PlacementTrigger,
): Promise<void> {
  if (trigger.kind === 'owner_action') {
    return;
  }
  await deleteFactsOf(tx, { kind: 'alert_sheet_produced', lot2SubjectId: sheetId });
  await emitSheetFact(tx, { kind: 'alert_sheet_produced', subjectId: sheetId }, trigger);
}

/**
 * Emits the fact of an event joining a sheet (TEL-11, TEL-12, TEL-18, CL-ALE-14,
 * CL-ALE-17, CL-TEL-05), as `trigger` says: an alert update about its `event_added` entry
 * when the sheet was already notified and the joining is known before its game's tip-off,
 * none after it; the alert itself, emitted again, when a canceled sheet that was never
 * notified reopens and its initial section's values are in; none otherwise, since the
 * alert still to send shows the event.
 */
export async function emitJoiningFact(
  tx: Transaction,
  joining: JoiningFact,
  trigger: PlacementTrigger,
): Promise<void> {
  if (await isNotified(tx, joining.sheetId)) {
    if (await isBeforeTipOff(tx, joining)) {
      await emitSheetFact(
        tx,
        { kind: 'alert_sheet_updated', subjectId: joining.updateId },
        trigger,
      );
    }
  } else if (joining.wasCanceled && joining.isInitialFrozen) {
    await emitAlertAgain(tx, joining.sheetId, trigger);
  }
}
