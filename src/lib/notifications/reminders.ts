// The messages that no single outbox fact gives, and the incident cycle around the incident
// facts (TEL-10, TEL-15, CL-TEL-08, STA-38, TRV-54): what falls due, as descriptors that the
// dispatch turns into messages, and the earliest instant at which a reminder falls due. Nothing
// here writes or sends, and nothing is given while no message may be created (domain model §2.2):
// the chat unlinked, the master switch, the category or its sub-option off.

import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';

import { requestsToDo } from '@/lib/backtests';
import { notificationMessageFacts } from '@/lib/db';
import { getParams } from '@/lib/params';
import { toEpochMs } from '@/lib/time';

import { doesEndCycle, readCycles, wasSent } from './incident-cycles';
import { canNotify, keepHeard } from './switches';

import type { Cycle, FactRow, IncidentRow } from './incident-cycles';
import type { NotificationMessageRow } from './types';
import type { RequestSummary } from '@/lib/backtests';
import type { Database, Transaction } from '@/lib/db';
import type { PendingFact } from '@/lib/outbox';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

const HOUR_MS = 3_600_000;
const HOURS_PER_DAY = 24;
const DAY_MS = HOURS_PER_DAY * HOUR_MS;

// The statuses of a message still waiting to leave (domain model §2.2).
const PENDING_STATUSES = new Set<NotificationMessageRow['status']>(['to_send', 'deferred']);

/**
 * A message that falls due: its kind, its facts, one row of `notification_message_facts` each
 * (domain model §1.4), the player it names, its game with the tip-off that its urgency reads
 * (TEL-21), the pass whose digest it may join, when it is due, and for an end the opening of its
 * cycle's first incident, from which it covers the interruption (`IncidentEndData.startedAt`;
 * its fact's incident, the last, closed at `endedAt`).
 */
type MessageDescriptor = Readonly<{
  kind: Extract<
    NotificationMessageRow['kind'],
    | 'deadline_reminder'
    | 'incident_start'
    | 'incident_reminder'
    | 'incident_end'
    | 'export_reminder'
  >;
  facts: readonly (
    | Readonly<{ requestId: number; deadlineGameId: number }>
    | Readonly<{ incidentId: number; reminderNumber?: number }>
  )[];
  playerId: string | null;
  game: Readonly<{ gameId: number; tipOff: EpochMs }> | null;
  passId: string | null;
  dueAt: EpochMs;
  startedAt: EpochMs | null;
}>;

/** An incident fact of the outbox, as `pending` of `@/lib/outbox` reads it. */
type IncidentFact = Pick<PendingFact, 'kind' | 'incidentId' | 'passId' | 'createdAt'>;
type CycleRead = Awaited<ReturnType<typeof readCycles>>;
/** A message of a batch of incident facts, before the starts of one kind and pass are grouped. */
type Planned = Readonly<{ group: string | null; message: MessageDescriptor }>;
/** What the messages of a batch of incident facts are planned from. */
type Context = Readonly<{ read: CycleRead; params: ParamReader; isOn: boolean }>;

// What a message names when it is about no player, no game and no pass, and covers no cycle.
const ABOUT_NOTHING = { playerId: null, game: null, passId: null, startedAt: null };

/** The deadline reminder of a request born of a detection whose deadline is a game (TEL-10). */
function reminderOf(request: RequestSummary, leadMs: number) {
  const { deadline, nextGame } = request;
  if (nextGame === null || deadline.kind !== 'game' || request.origin !== 'from_detection') {
    return [];
  }
  // The engine's instant, a plain number of epoch milliseconds.
  const tipOff = toEpochMs(deadline.scheduledStartAt);
  const { gameId } = nextGame;
  const message: MessageDescriptor = {
    ...ABOUT_NOTHING,
    kind: 'deadline_reminder',
    facts: [{ requestId: request.id, deadlineGameId: gameId }],
    playerId: request.player.id,
    game: { gameId, tipOff },
    dueAt: toEpochMs(tipOff - leadMs),
  };
  const key = `${String(request.id)}:${String(gameId)}`;
  return [{ requestId: request.id, key, message, createdAt: request.createdAt }];
}

/**
 * The deadline reminders not given yet, due or not, of the requests to do at `at`, while they
 * may be created, their sub-option on (TEL-10, TEL-24), but one due at `at` that came due
 * while a switch it needs was off, which is never given (TEL-25, CL-TEL-20).
 */
async function unremindedDeadlines(
  db: Reader,
  params: ParamReader,
  at: EpochMs,
): Promise<readonly MessageDescriptor[]> {
  const isOn = params.get('notifications.reminderEnabled');
  if (!isOn || !(await canNotify(db, params, 'notifications.category.backtestRequests'))) {
    return [];
  }
  const leadMs = params.get('notifications.reminderLeadHours') * HOUR_MS;
  const toDo = await requestsToDo(db, at);
  const reminders = toDo.flatMap((request) => reminderOf(request, leadMs));
  const ids = reminders.map(({ requestId }) => requestId);
  const { backtestRequestId, deadlineGameId, messageKind } = notificationMessageFacts;
  const given = await db
    .select({ backtestRequestId, deadlineGameId })
    .from(notificationMessageFacts)
    .where(and(eq(messageKind, 'deadline_reminder'), inArray(backtestRequestId, ids)));
  const reminded = new Set(
    given.map((fact) => `${String(fact.backtestRequestId)}:${String(fact.deadlineGameId)}`),
  );
  const open = reminders.filter(({ key }) => !reminded.has(key));
  // Due at its instant, or at once for a request created inside the lead (CL-TEL-28).
  const heard = await keepHeard({ db, params }, open, ({ message: { kind, dueAt }, createdAt }) =>
    dueAt <= at ? { kind, at: Math.max(dueAt, createdAt) } : null,
  );
  return heard.map(({ message }) => message);
}

/**
 * The deadline reminders due at `at` (TEL-10): one per request born of a detection still to
 * do and per deadline game, `notifications.reminderLeadHours` before its tip-off (the deemed
 * start of a game whose time is to be determined, CL-BKT-24), while none was given for that
 * request and game, the chat being linked and the master switch, the category "backtest
 * requests" and the sub-option `notifications.reminderEnabled` on (TEL-24, TEL-25). A request
 * created, or whose deadline moved, inside the lead gets its reminder at once.
 */
export async function dueDeadlineReminders(
  db: Reader,
  at: EpochMs,
): Promise<readonly MessageDescriptor[]> {
  const reminders = await unremindedDeadlines(db, await getParams(db), at);
  return reminders.filter(({ dueAt }) => dueAt <= at);
}

/** Whether an incident of `cycle` is open at `at`. */
const isOpenAt = (cycle: Cycle, at: number): boolean =>
  cycle.members.some(
    (row) => row.openedAt.getTime() <= at && (row.closedAt === null || row.closedAt.getTime() > at),
  );

/** Whether the start of `cycle` was sent (TEL-15: the end only "if the start was notified"). */
const wasStartSent = (facts: readonly FactRow[], cycle: Cycle) =>
  wasSent(facts, cycle.first, 'incident_start');

/**
 * The reminder of `cycle` due at `at`, if any, and the instant of its next one (TEL-15,
 * CL-TEL-08): reminder k is due `k` periods after the first start while an incident of the
 * cycle is open then; none is due when that instant fell while every incident was closed, or
 * once it was given.
 */
function cycleReminder(
  cycle: Cycle,
  { facts: given, periodMs }: Readonly<{ facts: readonly FactRow[]; periodMs: number }>,
  at: EpochMs,
) {
  const startedAt = cycle.first.openedAt.getTime();
  const number = Math.floor((at - startedAt) / periodMs);
  const dueAt = toEpochMs(startedAt + number * periodMs);
  // Only a reminder's fact has a number, as `notification_message_facts` checks.
  const wasGiven = given.some(
    (fact) => fact.incidentId === cycle.first.id && fact.reminderNumber === number,
  );
  const facts = [{ incidentId: cycle.first.id, reminderNumber: number }];
  const due: MessageDescriptor = { ...ABOUT_NOTHING, kind: 'incident_reminder', facts, dueAt };
  const isDue = number >= 1 && !wasGiven && isOpenAt(cycle, dueAt);
  return { due: isDue ? due : null, nextAt: toEpochMs(dueAt + periodMs) };
}

/**
 * The reminders at `at` of the cycles open then, by the instants of their incidents and not
 * by their status, whose start was sent, the category "incidents" being on (TEL-15, TEL-24);
 * a reminder due that fell while a switch it needs was off is none (TEL-25, CL-TEL-20).
 */
async function openCycleReminders(db: Reader, params: ParamReader, at: EpochMs) {
  if (!(await canNotify(db, params, 'notifications.category.incidents'))) {
    return [];
  }
  const { cycles, facts } = await readCycles(
    db,
    ({ closedAt }) => or(isNull(closedAt), gt(closedAt, new Date(at))),
    params,
  );
  const periodMs = params.get('notifications.incidentReminderDays') * DAY_MS;
  const reminders = cycles
    .filter((cycle) => isOpenAt(cycle, at) && wasStartSent(facts, cycle))
    .map((cycle) => cycleReminder(cycle, { facts, periodMs }, at));
  const heard = await keepHeard(
    { db, params },
    reminders,
    ({ due }) => due && { ...due, at: due.dueAt },
  );
  return reminders.map((one) => (heard.includes(one) ? one : { due: null, nextAt: one.nextAt }));
}

/**
 * The incident reminders due at `at` (TEL-15, CL-TEL-08): for each open cycle of a notified
 * kind whose start was sent, reminder k, numbered from 1, falls due k times
 * `notifications.incidentReminderDays` days after the first start; one that fell while every
 * incident of the cycle was closed is never given, and after a reopening the next reminder
 * takes the next number due. The export reminder has none (CL-TRV-22). None is given while the
 * chat is unlinked or the master switch or the category "incidents" is off (TEL-24, TEL-25).
 */
export async function dueIncidentReminders(
  db: Reader,
  at: EpochMs,
): Promise<readonly MessageDescriptor[]> {
  const reminders = await openCycleReminders(db, await getParams(db), at);
  return reminders.flatMap(({ due }) => (due === null ? [] : [due]));
}

/** The pending end messages of `cycle`, which a reopening within the window makes moot (CL-TEL-08). */
function pendingEnds(cycle: Cycle, facts: readonly FactRow[]): readonly number[] {
  const members = new Set(cycle.members.map(({ id }) => id));
  return facts
    .filter(
      (fact) =>
        fact.messageKind === 'incident_end' &&
        members.has(fact.incidentId ?? NaN) &&
        PENDING_STATUSES.has(fact.status),
    )
    .map(({ messageId }) => messageId);
}

/**
 * The end message that the closing of `row`, recorded at `closedAt`, gives (TEL-15,
 * CL-TEL-08): when the start of its cycle was sent and its closing ended the cycle, no incident
 * of the cycle being open or closed after it (§1.7), due once it has stayed closed
 * `notifications.incidentRecurrenceGraceHours`, the sub-option `notifications.incidentEnd` on.
 */
function endMessage(
  { row, closedAt }: Readonly<{ row: IncidentRow; closedAt: EpochMs }>,
  cycle: Cycle,
  { read, params }: Context,
): readonly Planned[] {
  if (
    !doesEndCycle(cycle, row) ||
    !wasStartSent(read.facts, cycle) ||
    !params.get('notifications.incidentEnd')
  ) {
    return [];
  }
  const dueAt = toEpochMs(closedAt + read.graceMs);
  const startedAt = toEpochMs(cycle.first.openedAt.getTime());
  const message = { kind: 'incident_end', facts: [{ incidentId: row.id }] } as const;
  return [{ group: null, message: { ...ABOUT_NOTHING, ...message, dueAt, startedAt } }];
}

/**
 * The message of an opening that begins its cycle, or of the export reminder, which has none:
 * the starts of one kind and one pass share a group (TEL-15, CL-TRV-22).
 */
function openingMessage(fact: IncidentFact, row: IncidentRow, cycle: Cycle | undefined): Planned {
  const pass = fact.passId ?? `#${String(row.id)}`;
  const kind = cycle === undefined ? 'export_reminder' : 'incident_start';
  const facts = [{ incidentId: row.id }];
  const { passId, createdAt: dueAt } = fact;
  const message: MessageDescriptor = { ...ABOUT_NOTHING, kind, facts, passId, dueAt };
  return { group: cycle === undefined ? null : `${row.kind}:${pass}`, message };
}

/** What one incident fact gives: its messages, or the pending end messages it makes moot. */
function messagesOf(
  fact: IncidentFact,
  row: IncidentRow,
  context: Context,
): Readonly<{ planned: readonly Planned[]; moot: readonly number[] }> {
  const { read, isOn } = context;
  const cycle = read.cycles.find(({ members }) => members.includes(row));
  const isOpening = fact.kind === 'incident_opened';
  if (isOpening && cycle !== undefined && cycle.first !== row) {
    return { planned: [], moot: pendingEnds(cycle, read.facts) };
  }
  if (isOpening && isOn) {
    return { planned: [openingMessage(fact, row, cycle)], moot: [] };
  }
  const isClosing = isOn && fact.kind === 'incident_closed' && cycle !== undefined;
  const closing = { row, closedAt: fact.createdAt };
  return { planned: isClosing ? endMessage(closing, cycle, context) : [], moot: [] };
}

/** The starts of one kind and one pass as one message, one fact each, in their order (TEL-15). */
function grouped(planned: readonly Planned[]): readonly MessageDescriptor[] {
  const messages = new Map<string, MessageDescriptor>();
  for (const [index, { group, message }] of planned.entries()) {
    const key = group ?? String(index);
    const shared = messages.get(key);
    const facts = shared === undefined ? message.facts : [...shared.facts, ...message.facts];
    messages.set(key, { ...(shared ?? message), facts });
  }
  return [...messages.values()];
}

/**
 * The messages of the incident facts `facts` of the outbox, oldest first (TEL-15, CL-TEL-08,
 * STA-38, TRV-54, CL-TRV-22, CL-TEL-17): a start per cycle that an `incident_opened` fact
 * begins, the starts of one kind in one pass sharing one message, due when the fact was
 * recorded; one message per opening of the export reminder, which has no reminder and no
 * end; an end per `incident_closed` fact of a cycle whose start was sent, due after the
 * recurrence window and dropped when its subject opened again meanwhile, covering its cycle
 * from the first start; and the pending end messages that a reopening within the window makes
 * moot, whatever the settings. A reopening after the end of its subject left starts anew. No
 * message is given while the chat is unlinked or the master switch or the category "incidents"
 * is off (TEL-24, TEL-25). Other facts, and incidents of a kind never notified, give nothing.
 */
export async function incidentFactMessages(
  db: Reader,
  facts: readonly IncidentFact[],
): Promise<Readonly<{ messages: readonly MessageDescriptor[]; moot: readonly number[] }>> {
  const params = await getParams(db);
  const ids = facts.map(({ incidentId }) => incidentId).filter((id) => id !== null);
  const read = await readCycles(db, (picked) => inArray(picked.id, ids), params);
  const isOn = await canNotify(db, params, 'notifications.category.incidents');
  const results = facts.flatMap((fact) => {
    const row = read.rows.find(({ id }) => id === fact.incidentId);
    return row === undefined ? [] : [messagesOf(fact, row, { read, params, isOn })];
  });
  const messages = grouped(results.flatMap(({ planned }) => planned));
  // An export reminder whose opening fell while a switch was off is never given (TEL-25).
  const heard = await keepHeard({ db, params }, messages, ({ kind, dueAt }) =>
    kind === 'export_reminder' ? { kind, at: dueAt } : null,
  );
  return { messages: heard, moot: [...new Set(results.flatMap(({ moot }) => moot))] };
}

/**
 * The earliest instant at which a reminder of this file falls due, for the dispatch's next
 * pass (TEL-10, TEL-15): a deadline reminder not given yet, or the reminder of an open cycle,
 * already due (at `at` or before) or next; null when none will fall due, and while the chat
 * is unlinked or the master switch is off, since no reminder can be given then (TEL-25).
 */
export async function nextReminderAt(db: Reader, at: EpochMs): Promise<EpochMs | null> {
  const params = await getParams(db);
  const deadlines = await unremindedDeadlines(db, params, at);
  const cycles = await openCycleReminders(db, params, at);
  const instants = [
    ...deadlines.map(({ dueAt }) => dueAt),
    ...cycles.map(({ due, nextAt }) => due?.dueAt ?? nextAt),
  ];
  return instants.length === 0 ? null : toEpochMs(Math.min(...instants));
}
