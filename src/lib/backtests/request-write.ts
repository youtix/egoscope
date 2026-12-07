// The write that every creator of a backtest request shares (BKT-07, BKT-08, BKT-09,
// BKT-12, BKT-20, CL-BKT-11), beside request.ts for the size limits: it numbers the
// request, produces and stores its prompt, and keeps one request to do per player. Dates
// are calendar dates written YYYY-MM-DD.
import 'server-only';

import { and, eq, sql } from 'drizzle-orm';

import { backtestRequests, backtestRequestTypes, nextValue } from '@/lib/db';

import { producePrompt } from './prompt';

import type { SheetedType } from './prompt';
import type { Reader } from './request-reads';
import type { ResearchPromptInput } from '@/lib/ai-exchange';
import type { SequenceName, Transaction } from '@/lib/db';
import type { BacktestRequestKind } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * What creates a request (BKT-01, BKT-03 to BKT-06): the owner's manual action or a
 * detection; the validation, reactivation or broadening of the type it names; or the
 * incomplete import it names.
 */
type RequestTrigger =
  | Readonly<{ trigger: 'manual_action' | 'detection' }>
  | Readonly<{
      trigger: 'type_validated' | 'type_reactivated' | 'type_broadened';
      eventTypeId: string;
    }>
  | Readonly<{ trigger: 'incomplete_import'; importId: number }>;

/** A new request as its creator gives it (BKT-01, BKT-04 to BKT-06, BKT-08, BKT-09). */
export type NewRequest = Readonly<{
  /** The player, as the prompt names him (BKT-22). */
  player: ResearchPromptInput['player'];
  kind: BacktestRequestKind;
  trigger: RequestTrigger;
  /** The instant of the creation, which its prompt is also produced at. */
  createdAt: EpochMs;
  /** The owner's day of `createdAt`, an ISO date, which ends the periods (CL-BKT-10). */
  createdOn: string;
  /** Its requested types, one at least, each with its current sheet and its period. */
  types: readonly SheetedType[];
}>;

/** A player's request to do: the one just created, or the one he already had (BKT-07). */
export type OpenRequest = Readonly<{ id: number; reference: string; created: boolean }>;

// A reference, REQ-2026-0007: the prefix, the year's four digits, and the number in the
// year, zero-padded to four digits (CL-BKT-11).
const REFERENCE_PREFIX = 'REQ';
const YEAR_DIGITS = 4;
const NUMBER_DIGITS = 4;

/** The counter of the references of the year of `createdOn`, the owner's (CL-BKT-11). */
function referenceSequence(createdOn: string): SequenceName {
  const year = Number(createdOn.slice(0, YEAR_DIGITS));
  // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- SequenceName types the year as `${number}`, which only a number fills; a year prints without a fraction or an exponent.
  return `request_reference_${year}`;
}

/** The reference of the request numbered `number` in the year of `createdOn` (CL-BKT-11). */
function referenceOf(createdOn: string, number: number): string {
  const year = createdOn.slice(0, YEAR_DIGITS);
  return `${REFERENCE_PREFIX}-${year}-${String(number).padStart(NUMBER_DIGITS, '0')}`;
}

/** The player's request to do, when he has one (BKT-07). */
export async function requestToDo(db: Reader, playerId: string): Promise<OpenRequest | undefined> {
  const [row] = await db
    .select({ id: backtestRequests.id, reference: backtestRequests.reference })
    .from(backtestRequests)
    .where(and(eq(backtestRequests.playerId, playerId), eq(backtestRequests.status, 'to_do')));
  return row === undefined ? undefined : { ...row, created: false };
}

/** The trigger's columns: the type or the import it names, null otherwise. */
function triggerColumns(trigger: RequestTrigger) {
  return {
    trigger: trigger.trigger,
    triggerEventTypeId: 'eventTypeId' in trigger ? trigger.eventTypeId : null,
    triggerImportId: 'importId' in trigger ? trigger.importId : null,
  };
}

/**
 * Writes a request to do inside the caller's transaction (BKT-07, BKT-08, BKT-09, BKT-12,
 * BKT-20, CL-BKT-11): its reference, the next of the counter of the owner's year of its
 * creation, never changed or reused, canceled requests included; its prompt, produced
 * from the current sheets and stored with the instant of the creation; and its types,
 * each at its current sheet version with its period (CL-TAX-06). The creator journals it
 * and emits its facts. A player has one request to do at most: when another transaction
 * has just created his, that one is given back and nothing is written, the number drawn
 * staying unused, which CL-BKT-11 allows since a reference is never reused.
 */
export async function insertRequest(tx: Transaction, request: NewRequest): Promise<OpenRequest> {
  const { player, createdOn, types } = request;
  const reference = referenceOf(createdOn, await nextValue(tx, referenceSequence(createdOn)));
  const promptText = await producePrompt(tx, { reference, today: createdOn, player, types });
  const at = new Date(request.createdAt);
  const [inserted] = await tx
    .insert(backtestRequests)
    .values({
      reference,
      playerId: player.id,
      kind: request.kind,
      ...triggerColumns(request.trigger),
      createdAt: at,
      createdOn,
      promptText,
      promptProducedAt: at,
    })
    .onConflictDoNothing({ target: backtestRequests.playerId, where: sql`status = 'to_do'` })
    .returning({ id: backtestRequests.id });
  if (inserted === undefined) {
    const open = await requestToDo(tx, player.id);
    if (open === undefined) {
      throw new Error(`insertRequest: no request to do of ${player.id} blocked the insert`);
    }
    return open;
  }
  await tx.insert(backtestRequestTypes).values(
    types.map(({ sheet, periodStartOn, periodEndOn }) => ({
      backtestRequestId: inserted.id,
      eventTypeId: sheet.id,
      sheetVersionNumber: sheet.versionNumber,
      periodStartOn,
      periodEndOn,
    })),
  );
  return { id: inserted.id, reference, created: true };
}
