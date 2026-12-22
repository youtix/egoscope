// The incident cycle (TEL-15, CL-TEL-08, notifications domain model §1.7), derived from the
// core's incidents and the message facts about them, never stored: the one derivation that the
// reminders plan their messages from and that the composition judges them by, so that the
// same rows always give both the same cycles.

import { and, asc, eq, exists, inArray, notInArray, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { incidents, notificationMessageFacts, notificationMessages } from '@/lib/db';
import { INCIDENT_KINDS } from '@/lib/incidents';

import type { NotifiedIncidentKind } from './templates/data';
import type { Database, Transaction } from '@/lib/db';
import type { IncidentKind } from '@/lib/incidents';
import type { ParamReader } from '@/lib/params';
import type { SQL } from 'drizzle-orm';

type Reader = Database | Transaction;
export type IncidentRow = typeof incidents.$inferSelect;
/** The incidents of one cycle, in the order they opened, the first identifying it (§1.7). */
export type Cycle = Readonly<{ first: IncidentRow; members: readonly IncidentRow[] }>;
export type FactRow = Awaited<ReturnType<typeof readFacts>>[number];
type CycleSettings = Readonly<{ facts: readonly FactRow[]; graceMs: number }>;
/** The incidents of the subjects read, their cycles, the message facts about them, the window. */
type CycleRead = Readonly<{
  rows: readonly IncidentRow[];
  cycles: readonly Cycle[];
  facts: readonly FactRow[];
  graceMs: number;
}>;
/** The incidents of a subject whose cycle is read, picked through the alias `subject`. */
type Picker = (picked: typeof subject) => SQL | undefined;
/**
 * A cycle as it is built: its members, the instant before which an opening continues it, and
 * the closing of the incident whose end message left, if one did.
 */
type Chain = Readonly<{ members: IncidentRow[]; reach: number; endedAt: number | null }>;

const HOUR_MS = 3_600_000;

// How each incident kind reaches Telegram (STA-38, CL-TEL-17): the kinds of
// NotifiedIncidentKind follow the cycle of TEL-15, the export reminder gives one message per
// opening (CL-TRV-22, H-TEL-07), and the kinds that NotifiedIncidentKind leaves out never give
// one, the type checker holding each of these to that complement.
const NEVER_NOTIFIED: ReadonlySet<IncidentKind> = new Set<
  Exclude<IncidentKind, NotifiedIncidentKind | 'export_reminder'>
>(['feed_too_short', 'quota_warning', 'database_volume_warning', 'telegram_link_broken']);
const NOTIFIED_KINDS = INCIDENT_KINDS.filter((kind) => !NEVER_NOTIFIED.has(kind));
/** Whether the notified incidents of `kind` follow the cycle of TEL-15. */
const isCycleKind = (kind: IncidentKind): boolean => kind !== 'export_reminder';

/**
 * The kinds of the incidents of one press source, whose `cause_key` is the source's identifier
 * (operations.md §1.3).
 */
export const PRESS_KINDS: ReadonlySet<IncidentKind> = new Set<IncidentKind>([
  'press_source_down',
  'press_source_silent',
]);

// The kinds whose incidents have an object, their `cause_key`: a press source or a quota's
// service; the incidents of any other kind share one subject, their kind (domain model §1.7).
const KINDS_WITH_OBJECT: readonly IncidentKind[] = [...PRESS_KINDS, 'quota_reached'];

const subject = alias(incidents, 'subject');
const digest = alias(notificationMessages, 'digest');

/** The subject of `row` (§1.7): its kind, with its press source or quota service if it has one. */
const subjectOf = (row: IncidentRow): string =>
  KINDS_WITH_OBJECT.includes(row.kind) ? `${row.kind}:${row.causeKey}` : row.kind;

/** The instant `row` closed, or the end of time while it is open. */
const closingOf = (row: IncidentRow): number => row.closedAt?.getTime() ?? Infinity;

/**
 * Whether the message of `kind` about `row` left: sent, or grouped into a digest or a catch-up
 * that was sent; only a grouped message names a digest, as `notification_messages` checks.
 */
export const wasSent = (
  facts: readonly FactRow[],
  row: IncidentRow,
  kind: FactRow['messageKind'],
): boolean =>
  facts.some(
    (fact) =>
      fact.incidentId === row.id &&
      fact.messageKind === kind &&
      (fact.status === 'sent' || fact.digest === 'sent'),
  );

/**
 * Whether `row` continues `chain` (CL-TEL-08, §1.7): it opened while an incident of the chain
 * was open or before the last closing had stayed closed the recurrence window, and, once the
 * end message of the chain left, it closed no later than the incident of that end, as an
 * incident that the end covered did. That last bound holds for an opening that sorts after the
 * incident of the end: one back-dated before that incident's opening is chained while the end
 * is not yet known, and joins the cycle (no writer of `main` gives that order: the `since` of
 * `not_answering` follows the last answer, and `source_late` has no opener yet, CL-TRV-23).
 */
const doesContinue = (chain: Chain | undefined, row: IncidentRow): chain is Chain =>
  chain !== undefined &&
  row.openedAt.getTime() < chain.reach &&
  (chain.endedAt === null || closingOf(row) <= chain.endedAt);

/**
 * The cycles of `rows`, given in the order they opened (CL-TEL-08, §1.7): an incident that opens
 * while an incident of its subject is open, or before the last of them has stayed closed
 * `graceMs`, continues its cycle, unless the end message of that cycle left before it closed.
 */
function cyclesOf(rows: readonly IncidentRow[], { facts, graceMs }: CycleSettings): Cycle[] {
  const cycles: Cycle[] = [];
  const chains = new Map<string, Chain>();
  const cycleRows = rows.filter(({ kind }) => isCycleKind(kind));
  for (const row of cycleRows) {
    const key = subjectOf(row);
    const latest = chains.get(key);
    const fresh: Chain = { members: [], reach: -Infinity, endedAt: null };
    const chain = doesContinue(latest, row) ? latest : fresh;
    if (chain.members.length === 0) {
      cycles.push({ first: row, members: chain.members });
    }
    chain.members.push(row);
    const hasEnded = wasSent(facts, row, 'incident_end');
    const reach = Math.max(chain.reach, closingOf(row) + graceMs);
    chains.set(key, {
      members: chain.members,
      reach,
      endedAt: hasEnded ? closingOf(row) : chain.endedAt,
    });
  }
  return cycles;
}

/** The message facts about the incidents `ids`, with the status of each message and its digest. */
async function readFacts(db: Reader, ids: readonly number[]) {
  const { incidentId, messageKind, reminderNumber, messageId } = notificationMessageFacts;
  const { status } = notificationMessages;
  return db
    .select({ incidentId, messageKind, reminderNumber, messageId, status, digest: digest.status })
    .from(notificationMessageFacts)
    .innerJoin(notificationMessages, eq(notificationMessages.id, messageId))
    .leftJoin(digest, eq(digest.id, notificationMessages.groupedIntoMessageId))
    .where(inArray(incidentId, ids));
}

/**
 * Every notified incident whose subject (§1.7: its kind, with its press source or quota service
 * if it has one) has an incident that `pick` picks, in the order they opened, then of their
 * identifiers; the cycles of their subjects, the message facts about them and the recurrence
 * window `notifications.incidentRecurrenceGraceHours` (TEL-15, CL-TEL-08).
 */
export async function readCycles(
  db: Reader,
  pick: Picker,
  params: ParamReader,
): Promise<CycleRead> {
  const sameObject = or(
    notInArray(incidents.kind, [...KINDS_WITH_OBJECT]),
    eq(subject.causeKey, incidents.causeKey),
  );
  const ofSubject = db
    .select({ id: subject.id })
    .from(subject)
    .where(and(eq(subject.kind, incidents.kind), sameObject, pick(subject)));
  const rows = await db
    .select()
    .from(incidents)
    .where(and(inArray(incidents.kind, NOTIFIED_KINDS), exists(ofSubject)))
    .orderBy(asc(incidents.openedAt), asc(incidents.id));
  const facts = await readFacts(
    db,
    rows.map(({ id }) => id),
  );
  const graceMs = params.get('notifications.incidentRecurrenceGraceHours') * HOUR_MS;
  return { rows, cycles: cyclesOf(rows, { facts, graceMs }), facts, graceMs };
}

/**
 * Whether the closing of `row` ended its whole cycle (TEL-15, CL-TEL-08, §1.7, §2.2): every
 * incident of the cycle is closed and none closed after `row`; of incidents that closed at one
 * instant, as two causes of one kind can in one pass, the one that opened last ends the cycle,
 * so that the cycle gives one end message.
 */
export function doesEndCycle(cycle: Cycle, row: IncidentRow): boolean {
  let last = cycle.first;
  for (const member of cycle.members) {
    if (member.closedAt === null) {
      return false;
    }
    if (closingOf(member) >= closingOf(last)) {
      last = member;
    }
  }
  return last.id === row.id;
}
