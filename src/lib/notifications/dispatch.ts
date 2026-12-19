// The intake of the notifications (TEL-17 to TEL-21, TEL-24 to TEL-28, module map §1.9): every
// pending outbox fact becomes at most one message, pass by pass; the reminders due join them;
// the end of the quiet hours releases what waited for it. The task wiring calls `dispatch`.

import { inArray } from 'drizzle-orm';

import { notificationMessages, telegramLinks } from '@/lib/db';
import { markConsumed, pending } from '@/lib/outbox';
import { now, toEpochMs } from '@/lib/time';
import { readInboundFilter, wakeAt } from '@/lib/wake-plan';

import { discardRefused } from './dispatch-discards';
import { releaseDeferred } from './dispatch-release';
import { draftsOf, dueReminderDrafts } from './dispatch-subjects';
import { writeDrafts } from './dispatch-write';
import { discardUnsent, writeFilter } from './linking';

import type { Database, Transaction } from '@/lib/db';
import type { PendingFact } from '@/lib/outbox';
import type { EpochMs } from '@/lib/time';

/**
 * What a run of the dispatch needs (a subset of the scheduler's task context): the database,
 * the instant of the run, and when its budget ends.
 */
export type DispatchContext = Readonly<{
  db: Database;
  now: EpochMs;
  budget: Readonly<{ endsAt: EpochMs }>;
}>;

/** Whether work remains for another run of the dispatch, its budget spent (TRV-25). */
export type DispatchOutcome = Readonly<{ hasWorkLeft: boolean }>;

/** The pending facts of one pass, or a fact without a pass, which leaves alone (TEL-19). */
type Pass = Readonly<{ passId: string | null; facts: readonly PendingFact[] }>;

/** The pending facts `facts`, oldest first, by pass in the order of their first fact. */
function passesOf(facts: readonly PendingFact[]): readonly Pass[] {
  const passes = new Map<string, Pass>();
  for (const fact of facts) {
    const key = fact.passId ?? `fact:${String(fact.id)}`;
    const known = passes.get(key)?.facts ?? [];
    passes.set(key, { passId: fact.passId, facts: [...known, fact] });
  }
  return [...passes.values()];
}

/**
 * Turns the facts of one pass into its messages at `at`, in one transaction that consumes them
 * whatever they give (TEL-02, TEL-17, TEL-28), and discards the pending end messages that a
 * reopening makes moot (CL-TEL-08). Gives the instants of the messages due later.
 */
async function intake(tx: Transaction, { passId, facts }: Pass, at: EpochMs) {
  const { drafts, moot } = await draftsOf(tx, facts, at);
  if (moot.length > 0) {
    await discardUnsent(tx, 'moot', inArray(notificationMessages.id, [...moot]));
  }
  const later = await writeDrafts(tx, drafts, { at, passId });
  await markConsumed(
    tx,
    facts.map(({ id }) => id),
  );
  return later;
}

/**
 * Writes the Telegram inbound filter again when the cache holds none (module map §1.9,
 * TEL-31): the linked chat's part only, since the code in clear is gone; a code awaited when
 * the filter was lost stays refused by the webhook until a new code or polling.
 */
async function restoreFilter(db: Database): Promise<void> {
  const reading = await readInboundFilter();
  if (!reading.ok || reading.filter !== null) {
    return;
  }
  const { status, chatId } = telegramLinks;
  const [link] = await db.select({ status, chatId }).from(telegramLinks);
  await writeFilter(link?.status === 'linked' ? link.chatId : null, null);
}

/**
 * Runs the intake at `ctx.now` (TEL-17 to TEL-21, TEL-24 to TEL-28, CL-TEL-11, CL-TEL-20,
 * CL-TEL-31): first discards what the settings in force refuse, writes the inbound filter
 * again if lost, then turns the pending facts into messages pass by pass, one transaction
 * each, until the budget ends; then writes the reminders due and releases the messages whose
 * quiet hours have ended, and pulls the wake plan to the first message due later. Gives whether
 * work remains for another run, when the budget ends between two passes.
 */
export async function dispatch(ctx: DispatchContext): Promise<DispatchOutcome> {
  const { db, now: at, budget } = ctx;
  await db.transaction(async (tx) => discardRefused(tx));
  await restoreFilter(db);
  const later: EpochMs[] = [];
  const passes = passesOf(await pending(db));
  for (const pass of passes) {
    if (now() >= budget.endsAt) {
      return { hasWorkLeft: true };
    }
    later.push(...(await db.transaction(async (tx) => intake(tx, pass, at))));
  }
  const reminders = await db.transaction(async (tx) => {
    const drafts = await dueReminderDrafts(tx, at);
    return writeDrafts(tx, drafts, { at, passId: null });
  });
  await db.transaction(async (tx) => releaseDeferred(tx, at));
  const instants = [...later, ...reminders];
  if (instants.length > 0) {
    await wakeAt(toEpochMs(Math.min(...instants)), 'notification-dispatch');
  }
  return { hasWorkLeft: false };
}
