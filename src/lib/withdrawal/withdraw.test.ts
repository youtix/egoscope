import { asc, count, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  events,
  journalEntries,
  recalculationJobs,
  tallyExits,
  withdrawalFingerprints,
} from '@/lib/db';
import {
  fingerprintSubjectOf,
  matchesWithdrawalFingerprint,
  withdrawnEventCount,
} from '@/lib/events';
import { list, record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { deleteSentMessagesWith, withdrawEvent, withdrawWith } from './withdraw';

import type { EventEraser, UnreadSentMessage } from './erase-scope';
import type { DeletionOutcome, SentMessage, TelegramDeletion, WithdrawalLists } from './withdraw';
import type { Database, Transaction } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

// 1 December 2026 at noon UTC: the clock of every withdrawal.
const T = toEpochMs(Date.UTC(2026, 11, 1, 12));
const MINUTE_MS = 60_000;
const NOTHING_DELETED: DeletionOutcome = { deletedCount: 0, refused: [], unreachable: [] };
const UNREAD: UnreadSentMessage = { kind: 'unread_sent_message' };
const NO_LISTS: WithdrawalLists = { eventErasers: [], telegramDeletions: [] };
// What the database holds before a withdrawal of the event, and after it.
const UNTOUCHED = { left: 1, fingerprints: 0, counter: 0, jobs: 0, entries: 0 };
const WITHDRAWN = { left: 0, fingerprints: 1, counter: 1, jobs: 1, entries: 1 };

/** A message sent `messageId` minutes before the clock, about the event. */
const sentMessage = (messageId: number, isDigest = false): SentMessage => ({
  messageId,
  chatId: 5_550_001,
  telegramMessageId: 9000 + messageId,
  sentAt: toEpochMs(T - messageId * MINUTE_MS),
  isDigest,
});
const [FIRST, SECOND, THIRD] = [sentMessage(11), sentMessage(12, true), sentMessage(13)];
const left = ({ sentAt, isDigest }: SentMessage) => ({ sentAt, isDigest });

/** A database of the test's own, on the clock T. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** A historical media storm of the first invented player, which his import added. */
async function historicalEvent(db: Database): Promise<EventRow> {
  await insertEventType(db);
  const player = await insertPlayer(db);
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  return insertHistoricalEvent(db, { playerId: player.id, originImportId: imported.id });
}

/** A media storm detected for the first invented player, with no Lot 2 row. */
async function detectedEvent(db: Database): Promise<EventRow> {
  await insertEventType(db);
  const player = await insertPlayer(db);
  return insertDetectedEvent(db, { playerId: player.id });
}

/** The event derived from the calendar for the first invented player's birthday game. */
async function calendarEvent(db: Database): Promise<EventRow> {
  const { event } = await birthdayOnNextGameDay(db);
  return event;
}

/** `value`, given after a turn of the event loop, as an asynchronous step gives it. */
async function later<T>(value: T): Promise<T> {
  await Promise.resolve();
  return value;
}

/** A step that stops with `failure` after a turn of the event loop. */
async function failingWith(failure: Error): Promise<never> {
  await Promise.resolve();
  throw failure;
}

/** How many rows the withdrawal of `event` touches: its own, the ledger, the jobs and the journal. */
async function stateOf(executor: Database | Transaction, event: EventRow) {
  const rows = { rows: count() };
  const [own] = await executor.select(rows).from(events).where(eq(events.id, event.id));
  const [fingerprints] = await executor.select(rows).from(withdrawalFingerprints);
  const [jobs] = await executor.select(rows).from(recalculationJobs);
  const [entries] = await executor.select(rows).from(journalEntries);
  return {
    left: own?.rows,
    fingerprints: fingerprints?.rows,
    counter: await withdrawnEventCount(executor),
    jobs: jobs?.rows,
    entries: entries?.rows,
  };
}

/** A Telegram deletion that reads `sent`, gives `outcome`, and writes each call in `calls`. */
function telegram(
  calls: unknown[],
  sent: readonly SentMessage[],
  outcome: DeletionOutcome,
): TelegramDeletion {
  return {
    discardPending: async (_tx, eventId) => {
      calls.push(['discard', eventId]);
      return later(sent);
    },
    deleteSent: async (_db, messages) => {
      calls.push(['delete', messages.map(({ messageId }) => messageId)]);
      return later(outcome);
    },
  };
}

describe('the withdrawal of an event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each([
    { origin: 'historical', write: historicalEvent },
    { origin: 'calendar-derived', write: calendarEvent },
    { origin: 'detected', write: detectedEvent },
  ])(
    '[DSN-26] [DSN-29] [CL-DSN-09] [CL-TRV-10] withdraws a $origin event on the owner’s confirmation: no tally exit, its fingerprint, the counter, an entry naming nothing, the full recalculation',
    async ({ write }) => {
      const db = await database();
      const event = await write(db);
      const { messageKey, playerId, playerEventId, eventTypeId, caseId } = journalEntries;
      const journal = async () =>
        db
          .select({ messageKey, playerId, playerEventId, eventTypeId, caseId })
          .from(journalEntries)
          .orderBy(asc(journalEntries.id));
      const earlier = await journal();

      await expect(withdrawEvent(db, event.id)).resolves.toStrictEqual(ok(NOTHING_DELETED));

      const { scope, cause } = recalculationJobs;
      const entries = await journal();
      expect({
        left: await db.select().from(events).where(eq(events.id, event.id)),
        fingerprint: await matchesWithdrawalFingerprint(db, [fingerprintSubjectOf(event)]),
        counter: await withdrawnEventCount(db),
        exits: await db.select().from(tallyExits),
        entries: entries.slice(earlier.length),
        jobs: await db.select({ scope, cause }).from(recalculationJobs),
      }).toStrictEqual({
        left: [],
        fingerprint: ['exact'],
        counter: 1,
        exits: [],
        entries: [
          {
            messageKey: 'event_withdrawn',
            playerId: null,
            playerEventId: null,
            eventTypeId: null,
            caseId: null,
          },
        ],
        jobs: [{ scope: 'full', cause: 'recalculation' }],
      });
    },
  );

  it('[DSN-27] [CL-TEL-09] runs each Telegram deletion, committed step then requests, before the erasure, which gets the sent messages read', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    const calls: unknown[] = [];
    const eraser: EventEraser = async (_tx, eventId, sentMessageIds) => {
      calls.push(['erase', eventId, sentMessageIds]);
      return later(ok(undefined));
    };

    const withdrawn = await withdrawWith(db, event.id, {
      eventErasers: [eraser],
      telegramDeletions: [
        telegram(calls, [FIRST, SECOND], {
          ...NOTHING_DELETED,
          deletedCount: 1,
          refused: [left(SECOND)],
        }),
        telegram(calls, [THIRD], { ...NOTHING_DELETED, unreachable: [left(THIRD)] }),
      ],
    });

    expect({ withdrawn, calls }).toStrictEqual({
      withdrawn: ok({ deletedCount: 1, refused: [left(SECOND)], unreachable: [left(THIRD)] }),
      calls: [
        ['discard', event.id],
        ['delete', [11, 12]],
        ['discard', event.id],
        ['delete', [13]],
        ['erase', event.id, [11, 12, 13]],
      ],
    });
  });

  it('[DSN-27] [CL-TEL-09] rolls the whole erasure back when an unread sent message is found, then starts again at the committed step', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    const states: unknown[] = [];
    const given: unknown[] = [];
    let round = 0;
    const notifications: TelegramDeletion = {
      discardPending: async (tx) => {
        round += 1;
        states.push(await stateOf(tx, event));
        return round === 1 ? [FIRST] : [FIRST, SECOND];
      },
      deleteSent: async (_db, sent) => later({ ...NOTHING_DELETED, deletedCount: sent.length }),
    };
    const comparing: EventEraser = async (_tx, _eventId, sentMessageIds) => {
      given.push(sentMessageIds);
      return later(round === 1 ? err(UNREAD) : ok(undefined));
    };

    const withdrawn = await withdrawWith(db, event.id, {
      eventErasers: [comparing],
      telegramDeletions: [notifications],
    });

    expect({ withdrawn, given, states }).toStrictEqual({
      withdrawn: ok({ ...NOTHING_DELETED, deletedCount: 2 }),
      given: [[11], [11, 12]],
      states: [UNTOUCHED, UNTOUCHED],
    });
    expect(await stateOf(db, event)).toStrictEqual(WITHDRAWN);
  });

  it.each([
    {
      step: 'the deletion requests',
      lists: (failure: Error): WithdrawalLists => ({
        ...NO_LISTS,
        telegramDeletions: [
          {
            discardPending: async () => later([]),
            deleteSent: async () => failingWith(failure),
          },
        ],
      }),
    },
    {
      step: 'an event eraser',
      lists: (failure: Error): WithdrawalLists => ({
        ...NO_LISTS,
        eventErasers: [async () => failingWith(failure)],
      }),
    },
  ])(
    '[DSN-27] [CL-DSN-16] leaves everything as it was when $step stops, and the event for a new withdrawal',
    async ({ lists }) => {
      const db = await database();
      const event = await historicalEvent(db);
      const failure = new Error('The step stopped.');

      await expect(withdrawWith(db, event.id, lists(failure))).rejects.toBe(failure);

      expect(await stateOf(db, event)).toStrictEqual(UNTOUCHED);
      await expect(withdrawEvent(db, event.id)).resolves.toStrictEqual(ok(NOTHING_DELETED));
    },
  );

  it('[CL-TRV-10] refuses an event that no longer exists and changes nothing, the entries that named it reading as an item that no longer exists', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    await db.transaction(async (tx) =>
      record(tx, { messageKey: 'historical_event_corrected', playerEventId: event.id }),
    );
    await withdrawEvent(db, event.id);

    await expect(withdrawEvent(db, event.id)).resolves.toStrictEqual(
      err({ kind: 'no_longer_exists' }),
    );

    const { entries } = await list(db, { timeZone: 'UTC', pageSize: 10 });
    expect({
      state: await stateOf(db, event),
      texts: entries.map(({ text }) => text),
    }).toStrictEqual({
      state: { ...WITHDRAWN, entries: 2 },
      texts: [
        'An event was withdrawn. It and every trace of it are erased, and the profiles are recalculated. What to do: nothing.',
        'You corrected an item that no longer exists. Its case and the profiles concerned are recalculated. What to do: nothing.',
      ],
    });
  });

  it('[CL-TEL-09] gives the sent messages that the Telegram step read and its outcome, and erases nothing', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    const calls: unknown[] = [];

    const deleted = await deleteSentMessagesWith(db, event.id, [
      telegram(calls, [FIRST, SECOND], { ...NOTHING_DELETED, deletedCount: 2 }),
    ]);

    expect({ deleted, state: await stateOf(db, event) }).toStrictEqual({
      deleted: { sentMessageIds: [11, 12], outcome: { ...NOTHING_DELETED, deletedCount: 2 } },
      state: UNTOUCHED,
    });
  });

  it.each(['1', '2'])(
    '[CL-DSN-16] [CL-TEL-09] runs no Telegram deletion and no Lot 2 eraser with the lot at %s, every slot of the lists being empty',
    async (lot) => {
      vi.stubEnv('EGOSCOPE_LOT', lot);
      vi.resetModules();
      const withdrawal = await import('./withdraw');
      const db = await database();
      const event = await historicalEvent(db);
      const split = await insertHistoricalEvent(db, {
        playerId: event.playerId,
        originImportId: event.originImportId ?? 0,
        overrides: { referenceDateOn: '2024-12-01' },
      });

      expect({
        deleted: await withdrawal.deleteSentMessagesAbout(db, event.id),
        withdrawn: await withdrawal.withdrawEvent(db, event.id),
        erased: await db.transaction(async (tx) =>
          withdrawal.eraseEventWithScope(tx, split.id, {
            kind: 'split_erasure',
            sentMessageIds: [],
          }),
        ),
        left: await db.select().from(events),
      }).toStrictEqual({
        deleted: { sentMessageIds: [], outcome: NOTHING_DELETED },
        withdrawn: ok(NOTHING_DELETED),
        erased: ok(undefined),
        left: [],
      });
    },
  );
});
