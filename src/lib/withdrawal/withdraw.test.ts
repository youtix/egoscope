import { asc, count, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  drafts,
  events,
  journalEntries,
  recalculationJobs,
  signalRollbacksAsAnotherCopy,
  withdrawalFingerprints,
} from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  deleteSentMessagesWith,
  eraseEventWithScope,
  withdrawEvent,
  withdrawWith,
} from './withdraw';

import type { EventEraser, UnreadSentMessage } from './erase-scope';
import type {
  DeletionOutcome,
  SentMessage,
  TelegramDeletion,
  WithdrawalLists,
} from './event-lists';
import type { Database, Transaction } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

// 1 December 2026 at noon UTC: the clock of every withdrawal.
const T = toEpochMs(Date.UTC(2026, 11, 1, 12));
const MINUTE_MS = 60_000;
const NOTHING_DELETED: DeletionOutcome = { deletedCount: 0, refused: [], unreachable: [] };
const UNREAD: UnreadSentMessage = { kind: 'unread_sent_message' };
const NO_LISTS: WithdrawalLists = { eventErasers: [], telegramDeletions: [] };
// A statement that locks rows or writes some, whatever it reads.
const LOCK_OR_WRITE = / for (?:no key )?update$|^(?:insert|update|delete) /u;
const PLAYER_LOCK =
  'select "id" from "followed_players" where "followed_players"."id" = $1 for no key update';
const EVENT_LOCK = 'select "player_id" from "events" where "events"."id" = $1 for update';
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
const [FIRST, SECOND, THIRD, FOURTH, FIFTH, SIXTH] = [
  sentMessage(11),
  sentMessage(12, true),
  sentMessage(13),
  sentMessage(14),
  sentMessage(15, true),
  sentMessage(16),
];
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

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** Notes every statement that `session` sends from now on, as its query logger receives it. */
function recordStatements(session: Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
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

/** Whether the transaction `tx` has ended: PGlite then refuses any statement, which Drizzle wraps. */
async function hasEnded(tx: Transaction): Promise<boolean> {
  try {
    await tx.select({ rows: count() }).from(drafts);
    return false;
  } catch (error) {
    return (
      error instanceof Error &&
      error.cause instanceof Error &&
      error.cause.message === 'Transaction is closed'
    );
  }
}

/** The texts of the drafts that the committed steps wrote, oldest first. */
async function roundsWritten(db: Database): Promise<readonly string[]> {
  const rows = await db.select({ text: drafts.text }).from(drafts).orderBy(asc(drafts.id));
  return rows.map(({ text }) => text);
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
        telegram(calls, [FIRST, SECOND, THIRD], {
          deletedCount: 1,
          refused: [left(SECOND)],
          unreachable: [left(THIRD)],
        }),
        telegram(calls, [FOURTH, FIFTH, SIXTH], {
          deletedCount: 1,
          refused: [left(FIFTH)],
          unreachable: [left(SIXTH)],
        }),
      ],
    });

    expect({ withdrawn, calls }).toStrictEqual({
      withdrawn: ok({
        deletedCount: 2,
        refused: [left(SECOND), left(FIFTH)],
        unreachable: [left(THIRD), left(SIXTH)],
      }),
      calls: [
        ['discard', event.id],
        ['delete', [11, 12, 13]],
        ['discard', event.id],
        ['delete', [14, 15, 16]],
        ['erase', event.id, [11, 12, 13, 14, 15, 16]],
      ],
    });
  });

  it('[DSN-27] [CL-TEL-09] rolls the whole erasure back when an unread sent message is found, then starts again at the committed step, which each round commits before its deletion requests', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    const states: unknown[] = [];
    const given: unknown[] = [];
    const seen: unknown[] = [];
    let round = 0;
    let committed: Transaction | undefined;
    // Each committed step writes a draft of its own, which its deletion requests read
    // outside any transaction and the rollback of the erasure leaves in place.
    const notifications: TelegramDeletion = {
      discardPending: async (tx) => {
        round += 1;
        committed = tx;
        states.push(await stateOf(tx, event));
        await tx.insert(drafts).values({
          kind: 'exploration_response',
          explorationEventTypeId: round === 1 ? null : event.eventTypeId,
          text: `Round ${String(round)}`,
          originDevice: 'phone',
        });
        return round === 1 ? [FIRST] : [FIRST, SECOND];
      },
      deleteSent: async (outside, sent) => {
        // Inside the committed step's transaction, the read below would wait on it for good.
        if (committed === undefined || !(await hasEnded(committed))) {
          throw new Error('The deletion step ran inside the committed step.');
        }
        seen.push(await roundsWritten(outside));
        return { ...NOTHING_DELETED, deletedCount: sent.length };
      },
    };
    const comparing: EventEraser = async (_tx, _eventId, sentMessageIds) => {
      given.push(sentMessageIds);
      // A third erasure means a restart without the committed step, which would refuse for good.
      if (given.length > 2) {
        return failingWith(new Error('Erased a third time: the committed step did not run again.'));
      }
      return later(round === 1 ? err(UNREAD) : ok(undefined));
    };

    signalRollbacksAsAnotherCopy(db);
    const withdrawn = await withdrawWith(db, event.id, {
      eventErasers: [comparing],
      telegramDeletions: [notifications],
    });

    expect({ withdrawn, given, states, seen }).toStrictEqual({
      withdrawn: ok({ ...NOTHING_DELETED, deletedCount: 2 }),
      given: [[11], [11, 12]],
      states: [UNTOUCHED, UNTOUCHED],
      seen: [['Round 1'], ['Round 1', 'Round 2']],
    });
    expect(await stateOf(db, event)).toStrictEqual(WITHDRAWN);
  });

  // An eraser that throws, and one that deletes the event row, a bug that `eraseEvent` finds.
  const STOPPING: readonly Readonly<{
    kind: string;
    eraser: EventEraser;
    message: (eventId: number) => string;
  }>[] = [
    {
      kind: 'throws',
      eraser: async () => failingWith(new Error('The eraser stopped.')),
      message: () => 'The eraser stopped.',
    },
    {
      kind: 'deletes the event row',
      eraser: async (tx, eventId) => {
        await tx.delete(events).where(eq(events.id, eventId));
        return ok(undefined);
      },
      message: (eventId) => `An event eraser deleted the row of event ${String(eventId)}.`,
    },
  ];

  it.each(STOPPING)(
    '[DSN-27] [CL-DSN-16] leaves everything as it was when an event eraser $kind, and the event for a new withdrawal',
    async ({ eraser, message }) => {
      const db = await database();
      const event = await historicalEvent(db);

      await expect(
        withdrawWith(db, event.id, { ...NO_LISTS, eventErasers: [eraser] }),
      ).rejects.toThrow(message(event.id));

      expect(await stateOf(db, event)).toStrictEqual(UNTOUCHED);
      await expect(withdrawEvent(db, event.id)).resolves.toStrictEqual(ok(NOTHING_DELETED));
    },
  );

  // eraseWithdrawn, in withdraw.ts.
  it('[CL-DSN-16] throws the driver’s error, not the refusal, when the rollback of a refused erasure ends in another error', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    let round = 0;
    // It refuses once: the withdrawal starts again on this refusal, so a second call stops it.
    const refusing: EventEraser = async (tx) => {
      round += 1;
      if (round > 1) {
        return failingWith(new Error('Erased a second time.'));
      }
      vi.spyOn(tx, 'rollback').mockImplementation(() => {
        throw new Error('Connection lost');
      });
      return later(err(UNREAD));
    };

    await expect(
      withdrawWith(db, event.id, { ...NO_LISTS, eventErasers: [refusing] }),
    ).rejects.toThrow('Connection lost');

    expect(await stateOf(db, event)).toStrictEqual(UNTOUCHED);
  });

  it('[CL-TRV-10] [CL-TEL-09] refuses an event that is gone after one Telegram step, with no restart, and writes nothing', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    await withdrawWith(db, event.id, NO_LISTS);
    const calls: unknown[] = [];
    // A restart would run the committed step a second time, which stops the test at once.
    const onlyOnce: TelegramDeletion = {
      discardPending: async (_tx, eventId) => {
        calls.push(eventId);
        return calls.length === 1 ? later([FIRST]) : failingWith(new Error('Started again.'));
      },
      deleteSent: async () => later(NOTHING_DELETED),
    };

    const refused = await withdrawWith(db, event.id, {
      ...NO_LISTS,
      telegramDeletions: [onlyOnce],
    });

    expect({ refused, calls, state: await stateOf(db, event) }).toStrictEqual({
      refused: err({ kind: 'no_longer_exists' }),
      calls: [event.id],
      state: WITHDRAWN,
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

  // eraseWithdrawn, in withdraw.ts.
  it('locks the row of the event’s player, and of no other player, before the event’s row and before every write', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    await insertPlayer(db, { source: 'p02' });
    const statements: Statement[] = [];
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce(async (callback, config) =>
      transaction(async (tx) => {
        recordStatements(tx, statements);
        return callback(tx);
      }, config),
    );

    await expect(withdrawWith(db, event.id, NO_LISTS)).resolves.toStrictEqual(ok(NOTHING_DELETED));

    const locksAndWrites = statements.filter(({ query }) => LOCK_OR_WRITE.test(query));
    expect(locksAndWrites.slice(0, 2)).toStrictEqual([
      { query: PLAYER_LOCK, params: [event.playerId] },
      { query: EVENT_LOCK, params: [event.id] },
    ]);
    expect(locksAndWrites.filter(({ query }) => query.includes('"followed_players"'))).toHaveLength(
      1,
    );
  });

  it('leaves the lock of the player to the caller of the erasure in its own transaction, whose first statement locks the event', async () => {
    const db = await database();
    const event = await historicalEvent(db);
    const statements: Statement[] = [];

    const erased = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return eraseEventWithScope(tx, event.id, { kind: 'split_erasure', sentMessageIds: [] });
    });

    expect(erased).toStrictEqual(ok(undefined));
    expect(statements[0]?.query).toMatch(
      /^select "id", "player_id", .* from "events" where "events"\."id" = \$1 for update$/u,
    );
    expect(statements[0]?.params).toStrictEqual([event.id]);
    expect(
      statements.filter(({ query }) => / from "followed_players" .* for /u.test(query)),
    ).toStrictEqual([]);
  });
});
