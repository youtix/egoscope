// What each outbox fact can become (TEL-09 to TEL-15, notifications domain model §1.3 to §1.5):
// the message, its fact rows, its player and game, and the events that its rows name, read
// through the barrels of the modules that own them. Internal to the module.

import { and, asc, eq, inArray } from 'drizzle-orm';

import { get as sheetDetail } from '@/lib/alerts';
import { get as requestDetail } from '@/lib/backtests';
import {
  alertSheets,
  alertSheetSections,
  alertSheetUpdates,
  backtestRequestEvents,
  events,
} from '@/lib/db';
import { results, trackedCase } from '@/lib/tracking';

import { dueDeadlineReminders, dueIncidentReminders, incidentFactMessages } from './reminders';

import type { NotificationMessageRow } from './types';
import type { AlertSheetDetail } from '@/lib/alerts';
import type { notificationMessageFacts, Transaction } from '@/lib/db';
import type { OutboxFactKind, PendingFact } from '@/lib/outbox';
import type { EpochMs } from '@/lib/time';

/** A message of the reminders file: a reminder, or a start, an end or an export reminder. */
type Descriptor = Awaited<ReturnType<typeof dueDeadlineReminders>>[number];
/** The subject columns of a row of `notification_message_facts`. */
type FactColumns = Omit<
  typeof notificationMessageFacts.$inferInsert,
  'id' | 'messageId' | 'messageKind'
>;

/**
 * A message to write: its kind, its fact rows, its pass, its player and game, whether it is
 * a late or an inconclusive alert, the events its rows name, the instant at which its
 * switches are judged (null when they were judged already), and the instant it falls due
 * when that is not now.
 */
export type Draft = Readonly<{
  kind: NotificationMessageRow['kind'];
  facts: readonly FactColumns[];
  passId: string | null;
  playerId: string | null;
  gameId: number | null;
  isLate: boolean;
  isInconclusive: boolean;
  eventIds: readonly number[];
  bornAt: EpochMs | null;
  dueAt: EpochMs | null;
}>;

/** What the subject of a fact adds to the message. */
type Subject = Pick<Draft, 'playerId' | 'gameId' | 'eventIds'> &
  Partial<Pick<Draft, 'isLate' | 'isInconclusive'>>;

type IncidentFactKind = Extract<OutboxFactKind, 'incident_opened' | 'incident_closed'>;
const isIncident = (kind: OutboxFactKind): kind is IncidentFactKind =>
  kind === 'incident_opened' || kind === 'incident_closed';

// The origins of the events a message names, never a historical one (domain model §1.5).
const NAMED_ORIGINS = ['detected', 'calendar'] as const;
const ABOUT_NOTHING = { playerId: null, gameId: null, eventIds: [] };

/** The detected and calendar events of the requests `requestIds`. */
async function requestEvents(
  tx: Transaction,
  requestIds: readonly number[],
): Promise<readonly number[]> {
  const { playerEventId, backtestRequestId } = backtestRequestEvents;
  const rows = await tx
    .select({ id: playerEventId })
    .from(backtestRequestEvents)
    .innerJoin(events, eq(events.id, playerEventId))
    .where(
      and(inArray(backtestRequestId, [...requestIds]), inArray(events.origin, [...NAMED_ORIGINS])),
    )
    .orderBy(asc(playerEventId));
  return [...new Set(rows.map(({ id }) => id))];
}

/** The request `requestId` at `at`, its player, its deadline game and its events; null if gone. */
async function requestSubject(tx: Transaction, requestId: number, at: EpochMs) {
  const request = await requestDetail(tx, requestId, at);
  if (request === null) {
    return null;
  }
  const gameId = request.deadline.kind === 'game' ? (request.nextGame?.gameId ?? null) : null;
  return { playerId: request.player.id, gameId, eventIds: await requestEvents(tx, [requestId]) };
}

/**
 * The sheet `sheetId`, read once its row and its sections' are held, so that an event that
 * joins it either commits before the read, which then sees it, or waits for this
 * transaction's commit, after which its own lookup finds the message (domain model §1.5).
 */
async function lockedSheet(tx: Transaction, sheetId: number): Promise<AlertSheetDetail | null> {
  await tx
    .select({ id: alertSheetSections.id })
    .from(alertSheets)
    .innerJoin(alertSheetSections, eq(alertSheetSections.alertSheetId, alertSheets.id))
    .where(eq(alertSheets.id, sheetId))
    .orderBy(asc(alertSheetSections.id))
    .for('update');
  const sheet = await sheetDetail(tx, sheetId);
  return sheet.ok ? sheet.value : null;
}

/** The player, the expected game, the lateness and the verdict at issue of `sheet` (ALE-07). */
function sheetSubject(sheet: AlertSheetDetail): Omit<Subject, 'eventIds'> {
  const game = sheet.expectedGames.find(({ state }) => state === 'current');
  return {
    playerId: sheet.player.id,
    gameId: game?.gameId ?? null,
    isLate: sheet.isLate,
    isInconclusive: sheet.summary?.profile?.verdictLevel === 'inconclusive',
  };
}

/** The alert of the sheet `sheetId`, naming every event of the sheet (TEL-11). */
async function alertSubject(tx: Transaction, sheetId: number): Promise<Subject | null> {
  const sheet = await lockedSheet(tx, sheetId);
  if (sheet === null) {
    return null;
  }
  const eventIds = sheet.sections.flatMap((section) =>
    section.events.map(({ eventId }) => eventId),
  );
  return { ...sheetSubject(sheet), eventIds: [...new Set(eventIds)] };
}

/** The update entry `updateId` of a sheet, naming its own event (TEL-12). */
async function updateSubject(tx: Transaction, updateId: number): Promise<Subject | null> {
  const { alertSheetId, playerEventId } = alertSheetUpdates;
  const [entry] = await tx
    .select({ alertSheetId, playerEventId })
    .from(alertSheetUpdates)
    .where(eq(alertSheetUpdates.id, updateId));
  const sheet = entry === undefined ? null : await lockedSheet(tx, entry.alertSheetId);
  if (entry === undefined || sheet === null) {
    return null;
  }
  const eventIds = entry.playerEventId === null ? [] : [entry.playerEventId];
  return { ...sheetSubject(sheet), isInconclusive: false, eventIds };
}

/** The case of the tracked result `resultId`, naming its detected and calendar events (TEL-13). */
async function resultSubject(tx: Transaction, resultId: number) {
  const [result] = await results(tx, { resultIds: [resultId] });
  const tracked = result === undefined ? null : await trackedCase(tx, result.caseId);
  if (result === undefined || tracked === null) {
    return null;
  }
  const rows = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.caseId, result.caseId), inArray(events.origin, [...NAMED_ORIGINS])))
    .orderBy(asc(events.id));
  const game = tracked.measuredGame ?? tracked.expectedGame;
  const subject = { playerId: tracked.playerId, gameId: game?.gameId ?? null };
  return { caseId: result.caseId, subject: { ...subject, eventIds: rows.map(({ id }) => id) } };
}

/** What a fact that is no incident gives: the message's kind, its fact row and its subject. */
type Read = Readonly<{ kind: Draft['kind']; row: FactColumns; subject: Subject }>;
type FactReader = (
  tx: Transaction,
  fact: PendingFact,
  at: EpochMs,
) => Promise<Read | null> | Read | null;

/** What `read` gives of the subject `id`, null when the fact names none. */
const ofId = async <T>(id: number | null, read: (subjectId: number) => Promise<T | null>) =>
  id === null ? null : read(id);

// How each fact that is no incident becomes a message (TEL-09, TEL-11 to TEL-14); an incident
// fact has no reader, since its messages come from its cycle.
const READERS = new Map<Exclude<OutboxFactKind, IncidentFactKind>, FactReader>([
  [
    'backtest_request_to_do',
    async (tx, { backtestRequestId }, at) => {
      const subject = await ofId(backtestRequestId, async (id) => requestSubject(tx, id, at));
      return subject && { kind: 'backtest_request_to_do', row: { backtestRequestId }, subject };
    },
  ],
  [
    'backtest_request_deadline_changed',
    async (tx, fact, at) => {
      const { backtestRequestId, deadlineGameId, playerEventId } = fact;
      const subject = await ofId(backtestRequestId, async (id) => requestSubject(tx, id, at));
      const named = [
        ...(subject?.eventIds ?? []),
        ...(playerEventId === null ? [] : [playerEventId]),
      ];
      const eventIds = [...new Set(named)];
      const row = { backtestRequestId, deadlineGameId };
      return (
        subject && {
          kind: 'deadline_changed',
          row,
          subject: { ...subject, gameId: deadlineGameId, eventIds },
        }
      );
    },
  ],
  [
    'alert_sheet_produced',
    async (tx, { lot2SubjectId: alertSheetId }) => {
      const subject = await ofId(alertSheetId, async (id) => alertSubject(tx, id));
      return subject && { kind: 'alert', row: { alertSheetId }, subject };
    },
  ],
  [
    'alert_sheet_updated',
    async (tx, { lot2SubjectId: alertSheetUpdateId }) => {
      const subject = await ofId(alertSheetUpdateId, async (id) => updateSubject(tx, id));
      return subject && { kind: 'alert_update', row: { alertSheetUpdateId }, subject };
    },
  ],
  [
    'tracked_result_ready',
    async (tx, { lot2SubjectId }) => {
      const read = await ofId(lot2SubjectId, async (id) => resultSubject(tx, id));
      return (
        read && { kind: 'tracked_game_result', row: { caseId: read.caseId }, subject: read.subject }
      );
    },
  ],
  [
    'type_proposal_new',
    (_tx, { eventTypeId }) => {
      const subject = eventTypeId === null ? null : ABOUT_NOTHING;
      return subject && { kind: 'new_type_proposal', row: { eventTypeId }, subject };
    },
  ],
]);

/** The message a reminder, a start, an end or an export reminder gives, judged at `bornAt`. */
function draftOf(descriptor: Descriptor, bornAt: EpochMs | null): Draft {
  const facts = descriptor.facts.map((fact) =>
    'requestId' in fact
      ? { backtestRequestId: fact.requestId, deadlineGameId: fact.deadlineGameId }
      : { incidentId: fact.incidentId, reminderNumber: fact.reminderNumber ?? null },
  );
  const { kind, passId, playerId, game, dueAt } = descriptor;
  const later = kind === 'incident_end' ? dueAt : null;
  const alone = { isLate: false, isInconclusive: false };
  return {
    ...alone,
    kind,
    facts,
    passId,
    playerId,
    gameId: game?.gameId ?? null,
    eventIds: [],
    bornAt,
    dueAt: later,
  };
}

/** When the outbox recorded the fact of `kind` about the incident of a message's first fact. */
function emittedAt(descriptor: Descriptor, facts: readonly PendingFact[]): EpochMs | null {
  const kind = descriptor.kind === 'incident_end' ? 'incident_closed' : 'incident_opened';
  const [first] = descriptor.facts;
  const incidentId = first !== undefined && 'incidentId' in first ? first.incidentId : null;
  const fact = facts.find((each) => each.kind === kind && each.incidentId === incidentId);
  return fact?.createdAt ?? null;
}

/**
 * The messages that the facts `facts` of one pass may give at `at`, each judged at the instant
 * its fact was recorded (TEL-09 to TEL-15, TEL-25), and the pending end messages that a
 * reopening makes moot (CL-TEL-08). A fact whose subject is gone gives nothing; an incident of
 * a kind never notified gives nothing (STA-38, CL-TEL-17).
 */
export async function draftsOf(
  tx: Transaction,
  facts: readonly PendingFact[],
  at: EpochMs,
): Promise<Readonly<{ drafts: readonly Draft[]; moot: readonly number[] }>> {
  const incidentFacts = facts.filter(({ kind }) => isIncident(kind));
  const incidents =
    incidentFacts.length === 0
      ? { messages: [], moot: [] }
      : await incidentFactMessages(tx, incidentFacts);
  const drafts = incidents.messages.map((message) => draftOf(message, emittedAt(message, facts)));
  for (const fact of facts) {
    const reader = isIncident(fact.kind) ? undefined : READERS.get(fact.kind);
    const read = reader === undefined ? null : await reader(tx, fact, at);
    if (read === null) {
      continue;
    }
    const born = { passId: fact.passId, bornAt: fact.createdAt, dueAt: null };
    const alone = { isLate: false, isInconclusive: false };
    drafts.push({ ...alone, ...born, ...read.subject, kind: read.kind, facts: [read.row] });
  }
  return { drafts, moot: incidents.moot };
}

/**
 * The reminders due at `at` (TEL-10, TEL-15), judged already by the reminders themselves: each
 * deadline reminder naming the events of its request, an incident reminder none.
 */
export async function dueReminderDrafts(tx: Transaction, at: EpochMs): Promise<readonly Draft[]> {
  const incidentReminders = await dueIncidentReminders(tx, at);
  const drafts = incidentReminders.map((reminder) => draftOf(reminder, null));
  const deadlineReminders = await dueDeadlineReminders(tx, at);
  for (const reminder of deadlineReminders) {
    const draft = draftOf(reminder, null);
    const requestIds = draft.facts
      .map(({ backtestRequestId }) => backtestRequestId)
      .filter((id) => typeof id === 'number');
    drafts.push({ ...draft, eventIds: await requestEvents(tx, requestIds) });
  }
  return drafts;
}
