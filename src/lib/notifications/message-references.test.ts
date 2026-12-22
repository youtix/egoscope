import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  boxScores,
  cases,
  createTestDatabase,
  events,
  eventSources,
  games,
  journalEntries,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { processRecalculationJobs, requestRecalculation } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCaseWithEvent,
  insertBoxScores,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertMessageEvent,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertRequest,
  insertSheetUpdate,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import {
  addEventToPendingMessages,
  moveCaseReferences,
  moveEventReferences,
} from './message-references';

import type { NewNotificationMessageRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { RegroupingReactions } from '@/lib/sensitivity';

// The instant of a send or a failure, which no rule here reads.
const AT = new Date(Date.UTC(2026, 10, 30, 21));
const SENT = {
  status: 'sent',
  sentAt: AT,
  text: 'Egoscope · A media storm',
  chatId: 700_000_001,
  telegramMessageId: 4101,
} as const;
const FAILED = {
  status: 'failed',
  attemptCount: 3,
  firstFailureAt: AT,
  lastFailureAt: AT,
  lastFailureKind: 'temporary',
} as const;
const MOOT = { status: 'discarded', discardReason: 'moot' } as const;
const RESULT = 'tracked_game_result';
const MISSING = 999_999;
// The instants of the two cases of a merge, a day apart.
const FIRST_AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
const SECOND_AT = toEpochMs(Date.UTC(2026, 10, 21, 12));

/** A statement that the database received, its text and its parameters kept apart. */
type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `session`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(session: Database | Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

/** The helpers of a test on `db`: write a message, read the messages, rows, facts, journal. */
function helpersOf(db: Database) {
  const message = async (values: Partial<NewNotificationMessageRow>, eventIds: number[]) => {
    const { id } = await insertNotificationMessage(db, { overrides: values });
    for (const playerEventId of eventIds) {
      await insertMessageEvent(db, { messageId: id, playerEventId });
    }
    return id;
  };
  /** A tracked game result about the case `caseId`, its message written with `values`. */
  const result = async (caseId: number, values: Partial<NewNotificationMessageRow> = {}) => {
    const id = await message({ kind: RESULT, ...values }, []);
    await insertMessageFact(db, { message: { id, kind: RESULT }, overrides: { caseId } });
    return id;
  };
  const messages = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  const rows = async () =>
    db
      .select({
        messageId: notificationMessageEvents.messageId,
        eventId: notificationMessageEvents.playerEventId,
      })
      .from(notificationMessageEvents)
      .orderBy(asc(notificationMessageEvents.id));
  const facts = async () =>
    db
      .select({
        messageId: notificationMessageFacts.messageId,
        caseId: notificationMessageFacts.caseId,
      })
      .from(notificationMessageFacts)
      .orderBy(asc(notificationMessageFacts.id));
  const journal = async () =>
    db
      .select({ params: journalEntries.messageParams, objectId: journalEntries.lot2ObjectId })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'telegram_message_discarded'))
      .orderBy(asc(journalEntries.id));
  return { message, result, messages, rows, facts, journal };
}

/** A database of its own, with the media storm and a player. */
async function seeded() {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  const player = await insertPlayer(db);
  return { db, playerId: player.id, ...helpersOf(db) };
}

const pairs = (list: readonly (readonly [number, number])[]) =>
  list.map(([messageId, eventId]) => ({ messageId, eventId }));

/** Sheet S with updates U1 to U5 and U7, sheet S2 with U6 and U8, event A and the joining E. */
async function sheets() {
  const world = await seeded();
  const { db, playerId } = world;
  const { id: s } = await insertAlertSheet(db, { playerId });
  const { id: s2 } = await insertAlertSheet(db, { playerId });
  const updates: number[] = [];
  for (const alertSheetId of [s, s, s, s, s, s2, s, s2]) {
    const { id } = await insertSheetUpdate(db, { alertSheetId });
    updates.push(id);
  }
  const { id: a } = await insertDetectedEvent(db, { playerId });
  const { id: e } = await insertDetectedEvent(db, { playerId });
  /** A message naming A whose fact is the sheet or update `subject`, or none. */
  const about = async (
    values: Partial<NewNotificationMessageRow>,
    subject?: Readonly<{ alertSheetId: number } | { alertSheetUpdateId: number }>,
  ) => {
    const id = await world.message(values, [a]);
    if (subject !== undefined && values.kind !== undefined) {
      await insertMessageFact(db, { message: { id, kind: values.kind }, overrides: subject });
    }
    return id;
  };
  const update = (index: number) => ({ alertSheetUpdateId: updates[index] ?? MISSING });
  const joinSheet = async () => db.transaction(async (tx) => addEventToPendingMessages(tx, s, e));
  return { ...world, s, a, e, about, update, joinSheet };
}

type Sheets = Awaited<ReturnType<typeof sheets>>;

/** The thirteen messages of the joining table, m3 left out unless `hasFailed`. */
async function joiningTable({ s, about, update }: Sheets, hasFailed: boolean) {
  const m1 = await about({ kind: 'alert' }, { alertSheetId: s });
  const m2 = await about({ kind: 'alert_update', status: 'deferred' }, update(0));
  const m3 = hasFailed ? await about({ kind: 'alert_update', ...FAILED }, update(1)) : null;
  await about({ kind: 'alert_update' }, update(5));
  const m5 = await about({ kind: 'pass_digest' });
  const grouped = { kind: 'alert_update', status: 'grouped' } as const;
  await about({ ...grouped, groupedIntoMessageId: m5 }, update(2));
  const m7 = await about({ kind: 'quiet_hours_digest', ...SENT });
  await about({ ...grouped, groupedIntoMessageId: m7 }, update(3));
  const m9 = await about({ kind: 'catch_up' });
  await about({ kind: 'alert_update', ...SENT }, update(4));
  // A discarded update of S, and a pending digest that grouped an update of S2 alone.
  await about(
    { kind: 'alert_update', status: 'discarded', discardReason: 'category_disabled' },
    update(6),
  );
  const m12 = await about({ kind: 'pass_digest' });
  await about({ ...grouped, groupedIntoMessageId: m12 }, update(7));
  return { m1, m2, m3, m5, m9 };
}

describe(
  'the joining of an event to an existing sheet',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[CL-TEL-31] [CL-TEL-12] adds the event to the sheet’s pending alert and updates, the pending digest that grouped one, and the catch-up after a failure, none to a discarded update or another sheet’s digest, and a second call adds nothing', async () => {
      const world = await sheets();
      const { m1, m2, m3, m5, m9 } = await joiningTable(world, true);
      const before = { rows: await world.rows(), messages: await world.messages() };
      const added = pairs([m1, m2, m3 ?? MISSING, m5, m9].map((id) => [id, world.e]));

      await world.joinSheet();
      await world.joinSheet();

      await expect(world.rows()).resolves.toStrictEqual([...before.rows, ...added]);
      await expect(world.messages()).resolves.toStrictEqual(before.messages);
    });

    it('[CL-TEL-31] [CL-TEL-12] gives the catch-up no row while none of the sheet’s messages has failed', async () => {
      const world = await sheets();
      const { m1, m2, m5 } = await joiningTable(world, false);
      const before = await world.rows();

      await world.joinSheet();

      const added = pairs([m1, m2, m5].map((id) => [id, world.e]));
      await expect(world.rows()).resolves.toStrictEqual([...before, ...added]);
    });

    it('[CL-TEL-31] [CL-TEL-12] adds the event to a failed pass digest that grouped an update of the sheet, and to the catch-up', async () => {
      const world = await sheets();
      const digest = await world.about({ kind: 'pass_digest', ...FAILED });
      const grouped = { kind: 'alert_update', status: 'grouped' } as const;
      await world.about({ ...grouped, groupedIntoMessageId: digest }, world.update(0));
      const catchUp = await world.about({ kind: 'catch_up' });
      const before = await world.rows();

      await world.joinSheet();

      const added = pairs([digest, catchUp].map((id) => [id, world.e]));
      await expect(world.rows()).resolves.toStrictEqual([...before, ...added]);
    });

    it('[CL-TEL-31] [CL-TEL-12] changes nothing for an unknown sheet or a sheet with no pending message, a failed catch-up included', async () => {
      const world = await sheets();
      await world.about({ kind: 'alert', ...SENT }, { alertSheetId: world.s });
      await world.about({ kind: 'alert_update' }, world.update(5));
      await world.about({ kind: 'catch_up', ...FAILED });
      const before = await world.rows();

      await world.joinSheet();
      await world.db.transaction(async (tx) => addEventToPendingMessages(tx, MISSING, world.e));

      await expect(world.rows()).resolves.toStrictEqual(before);
    });

    it('[CL-TEL-31] locks the candidate messages once, FOR UPDATE in ascending id, before its first insert', async () => {
      const world = await sheets();
      await joiningTable(world, true);
      const statements: Statement[] = [];

      await world.db.transaction(async (tx) => {
        recordStatements(tx, statements);
        await addEventToPendingMessages(tx, world.s, world.e);
      });

      const firstInsert = statements.findIndex(({ query }) => query.startsWith('insert '));
      const { s } = world;
      expect(statements.slice(0, firstInsert)).toStrictEqual([
        {
          // The sheet's messages, the messages that grouped one of them, the pending catch-up.
          query:
            'select "id", "kind", "status" from "notification_messages" where ("notification_messages"."id" in (select "notification_message_facts"."message_id" from "notification_message_facts" left join "alert_sheet_updates" on "alert_sheet_updates"."id" = "notification_message_facts"."alert_sheet_update_id" where ("notification_message_facts"."alert_sheet_id" = $1 or "alert_sheet_updates"."alert_sheet_id" = $2)) or "notification_messages"."id" in (select "grouped_into_message_id" from "notification_messages" where "notification_messages"."id" in (select "notification_message_facts"."message_id" from "notification_message_facts" left join "alert_sheet_updates" on "alert_sheet_updates"."id" = "notification_message_facts"."alert_sheet_update_id" where ("notification_message_facts"."alert_sheet_id" = $3 or "alert_sheet_updates"."alert_sheet_id" = $4))) or ("notification_messages"."kind" = $5 and "notification_messages"."status" in ($6, $7, $8))) order by "notification_messages"."id" asc for update',
          params: [s, s, s, s, 'catch_up', 'to_send', 'deferred', 'failed'],
        },
      ]);
    });
  },
);

/** A world of merges: A alone in case Ca, K in case Ck, and B, another event, in none. */
async function merges() {
  const world = await seeded();
  const { db, playerId } = world;
  const absorbed = await insertAwaitingCaseWithEvent(db, {
    playerId,
    createdAt: FIRST_AT,
    publishedAt: FIRST_AT,
  });
  const kept = await insertAwaitingCaseWithEvent(db, {
    playerId,
    createdAt: SECOND_AT,
    publishedAt: SECOND_AT,
  });
  const { id: b } = await insertDetectedEvent(db, { playerId });
  const merge = async (from: number, into: number) =>
    db.transaction(async (tx) => moveEventReferences(tx, from, into));
  const regroup = async (emptiedCaseId: number, survivingCaseId: number) =>
    db.transaction(async (tx) =>
      moveCaseReferences(tx, { emptiedCaseId, emptiedEventIds: [], survivingCaseId }),
    );
  const [a, k, ca, ck] = [absorbed.event.id, kept.event.id, absorbed.case.id, kept.case.id];
  return { ...world, a, k, b, ca, ck, merge, regroup };
}

describe('the merge of two detected events', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-TEL-31] repoints the absorbed event’s rows to the kept one, deleting those whose message already names it, sent texts unchanged', async () => {
    const world = await merges();
    const { a, k, b } = world;
    const m1 = await world.message({ kind: 'alert' }, [a]);
    const m2 = await world.message({ kind: 'pass_digest' }, [a, k]);
    const m3 = await world.message({ kind: 'alert_update', ...SENT }, [a, b]);
    const before = await world.messages();

    await expect(world.merge(a, k)).resolves.toStrictEqual(ok(undefined));

    const after = [
      [m1, k],
      [m2, k],
      [m3, k],
      [m3, b],
    ] as const;
    await expect(world.rows()).resolves.toStrictEqual(pairs(after));
    await expect(world.messages()).resolves.toStrictEqual(before);
  });

  it('[CL-SUI-16] moves the result fact of the absorbed case to the kept event’s case, its message still to send', async () => {
    const world = await merges();
    const m4 = await world.result(world.ca);

    await world.merge(world.a, world.k);

    await expect(world.facts()).resolves.toStrictEqual([{ messageId: m4, caseId: world.ck }]);
    await expect(world.messages()).resolves.toMatchObject([{ id: m4, status: 'to_send' }]);
  });

  it('[CL-SUI-16] drops the absorbed case’s result fact when the kept case has one, its pending message discarded and journaled', async () => {
    const world = await merges();
    const m4 = await world.result(world.ca);
    const m5 = await world.result(world.ck);
    const [, kept] = await world.messages();

    await world.merge(world.a, world.k);

    await expect(world.facts()).resolves.toStrictEqual([{ messageId: m5, caseId: world.ck }]);
    await expect(world.messages()).resolves.toMatchObject([{ id: m4, ...MOOT }, kept ?? {}]);
    await expect(world.journal()).resolves.toStrictEqual([
      { params: { category: 'tracked_results' }, objectId: m4 },
    ]);
  });

  it('[CL-SUI-16] drops the absorbed case’s result fact and keeps its sent message as it is, with no journal entry', async () => {
    const world = await merges();
    await world.result(world.ca, SENT);
    const m5 = await world.result(world.ck);
    const before = await world.messages();

    await world.merge(world.a, world.k);

    await expect(world.facts()).resolves.toStrictEqual([{ messageId: m5, caseId: world.ck }]);
    await expect(world.messages()).resolves.toStrictEqual(before);
    await expect(world.journal()).resolves.toStrictEqual([]);
  });

  it('[CL-SUI-16] moves no fact when the kept event has no case or is in the absorbed case, when the absorbed event shares its case or has none', async () => {
    const world = await merges();
    const { db, playerId, a, b, k, ca } = world;
    const m4 = await world.result(ca);

    await world.merge(a, b);
    await world.merge(b, k);
    const { id: inCa } = await insertDetectedEvent(db, { playerId, overrides: { caseId: ca } });
    await world.merge(a, inCa);
    await world.merge(a, k);

    await expect(world.facts()).resolves.toStrictEqual([{ messageId: m4, caseId: ca }]);
  });

  it('refuses the same event twice and a missing event, as either side, changing no row', async () => {
    const world = await merges();
    await world.message({ kind: 'alert' }, [world.a]);
    const before = await world.rows();

    await expect(world.merge(world.a, world.a)).resolves.toStrictEqual(err({ kind: 'same_event' }));
    await expect(world.merge(world.a, MISSING)).resolves.toStrictEqual(
      err({ kind: 'event_not_found', eventId: MISSING }),
    );
    await expect(world.merge(MISSING, world.a)).resolves.toStrictEqual(
      err({ kind: 'event_not_found', eventId: MISSING }),
    );
    await expect(world.rows()).resolves.toStrictEqual(before);
  });

  it('[CL-TEL-31] locks the absorbed event’s rows, FOR UPDATE in ascending id, right after reading the two events and before its first write', async () => {
    const world = await merges();
    await world.message({ kind: 'alert' }, [world.a]);
    const statements: Statement[] = [];

    await world.db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await moveEventReferences(tx, world.a, world.k);
    });

    const firstWrite = statements.findIndex(({ query }) =>
      /^(?:delete|update|insert) /u.test(query),
    );
    expect(statements.slice(1, firstWrite)).toStrictEqual([
      {
        query:
          'select "message_id" from "notification_message_events" where "notification_message_events"."player_event_id" = $1 order by "notification_message_events"."id" asc for update',
        params: [world.a],
      },
    ]);
  });
});

describe('the regrouping reaction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SUI-16] moves the emptied case’s result fact to the surviving case, its message keeping its status', async () => {
    const world = await merges();
    const m4 = await world.result(world.ca, { status: 'deferred' });

    await expect(world.regroup(world.ca, world.ck)).resolves.toStrictEqual(ok(undefined));

    await expect(world.facts()).resolves.toStrictEqual([{ messageId: m4, caseId: world.ck }]);
    await expect(world.messages()).resolves.toMatchObject([{ id: m4, status: 'deferred' }]);
  });

  it('[CL-SUI-16] drops the emptied case’s fact when the surviving case has one, discarding its pending message, or keeping its sent one', async () => {
    const world = await merges();
    const m4 = await world.result(world.ca, FAILED);
    const m5 = await world.result(world.ck, SENT);

    await expect(world.regroup(world.ca, world.ck)).resolves.toStrictEqual(ok(undefined));
    const other = await world.result(world.ca, SENT);
    const before = await world.messages();
    await world.regroup(world.ca, world.ck);

    expect(before).toMatchObject([
      { id: m4, ...MOOT },
      { id: m5, ...SENT },
      { id: other, ...SENT },
    ]);
    await expect(world.messages()).resolves.toStrictEqual(before);
    await expect(world.facts()).resolves.toStrictEqual([{ messageId: m5, caseId: world.ck }]);
    await expect(world.journal()).resolves.toStrictEqual([]);
  });

  it('[CL-SUI-16] changes nothing for an emptied case with no result fact', async () => {
    const world = await merges();
    const m5 = await world.result(world.ck);
    // A fact of another kind about the emptied case is no result fact.
    const alert = await world.message({ kind: 'alert' }, []);
    const message = { id: alert, kind: 'alert' } as const;
    await insertMessageFact(world.db, { message, overrides: { caseId: world.ca } });
    const before = await world.messages();

    await expect(world.regroup(world.ca, world.ck)).resolves.toStrictEqual(ok(undefined));

    await expect(world.facts()).resolves.toStrictEqual([
      { messageId: m5, caseId: world.ck },
      { messageId: alert, caseId: world.ca },
    ]);
    await expect(world.messages()).resolves.toStrictEqual(before);
  });
});

// 1 July 2025 at noon UTC, after the season of the cases: the clock of every job.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
const LATER = toEpochMs(T + 3_600_000);
const DAY_MS = 86_400_000;
const SEASON = '2024-25';
const PERIOD = [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2025-06-02' }];

/**
 * A player's two historical storms, measured as two cases, then the second dated as the
 * first and a job of his requested, so that the next run empties the second case into the
 * first, as `regrouping()` of the sensitivity's own tests builds it.
 */
async function regrouping() {
  onTestFinished(installFakeClock(fixedClock(T)));
  const world = await seeded();
  const { db, playerId } = world;
  await insertLeagueSeason(db, SEASON);
  await insertBoxScores(db, { playerId, source: 'p01', season: SEASON });
  const request = await insertRequest(db, { playerId, types: PERIOD });
  const imported = await insertImport(db, { request, covered: PERIOD });
  const played = await db
    .select({ tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, playerId), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt))
    .limit(2);
  const referenceDays = played.map(({ tipOff }) => gameDay(toEpochMs(tipOff.getTime() - DAY_MS)));
  const eventIds: number[] = [];
  for (const referenceDateOn of referenceDays) {
    const overrides = { referenceDateOn, createdAt: new Date(T) };
    const event = await insertHistoricalEvent(db, {
      playerId,
      originImportId: imported.id,
      overrides,
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: { publicationDateOn: referenceDateOn },
    });
    eventIds.push(event.id);
  }
  await db.transaction(async (tx) =>
    requestRecalculation(tx, { kind: 'full' }, 'parameter_change'),
  );
  const run = async (reactions: readonly RegroupingReactions[]) =>
    processRecalculationJobs({ db, budget: { endsAt: LATER } }, reactions);
  await run([]);
  const [kept, emptied] = await db.select({ id: cases.id }).from(cases).orderBy(asc(cases.id));
  const [firstDay] = referenceDays;
  await db
    .update(events)
    .set({ referenceDateOn: firstDay })
    .where(eq(events.id, eventIds[1] ?? MISSING));
  await db
    .update(eventSources)
    .set({ publicationDateOn: firstDay })
    .where(eq(eventSources.playerEventId, eventIds[1] ?? MISSING));
  const scope = { kind: 'event_or_case_change', playerIds: [playerId] } as const;
  await db.transaction(async (tx) => requestRecalculation(tx, scope, 'event_corrected_or_removed'));
  return { ...world, kept: kept?.id ?? MISSING, emptied: emptied?.id ?? MISSING, run };
}

describe(
  'the regrouping reaction in the recalculation run',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    const reaction: RegroupingReactions = moveCaseReferences;

    it('[CL-SUI-16] moves the emptied case’s result fact to the kept case before the emptied case goes', async () => {
      const world = await regrouping();
      const m1 = await world.result(world.emptied);

      await expect(world.run([reaction])).resolves.toStrictEqual(ok({ kind: 'done' }));

      await expect(world.db.select({ id: cases.id }).from(cases)).resolves.toStrictEqual([
        { id: world.kept },
      ]);
      await expect(world.facts()).resolves.toStrictEqual([{ messageId: m1, caseId: world.kept }]);
      await expect(world.messages()).resolves.toMatchObject([{ id: m1, status: 'to_send' }]);
    });

    it('[CL-SUI-16] discards the emptied case’s pending result when the kept case has one, which stays as it was', async () => {
      const world = await regrouping();
      const m1 = await world.result(world.kept);
      const m2 = await world.result(world.emptied);
      const [keptMessage] = await world.messages();

      await expect(world.run([reaction])).resolves.toStrictEqual(ok({ kind: 'done' }));

      await expect(world.db.select({ id: cases.id }).from(cases)).resolves.toStrictEqual([
        { id: world.kept },
      ]);
      await expect(world.facts()).resolves.toStrictEqual([{ messageId: m1, caseId: world.kept }]);
      await expect(world.messages()).resolves.toMatchObject([
        keptMessage ?? {},
        { id: m2, ...MOOT },
      ]);
    });
  },
);
