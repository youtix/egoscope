import { asc, gt, like } from 'drizzle-orm';

import {
  createTestDatabase,
  journalEntries,
  journalTechnicalDetails,
  notificationDailyCounts,
  notificationMessages,
  quotaUsage,
  telegramLinks,
} from '@/lib/db';
import { createFakeTelegram } from '@/lib/telegram';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import type { sendOne } from './delivery-send';
import type { Database, Transaction } from '@/lib/db';
import type { Logger } from '@/lib/log';
import type { CallContext, Chat, FakeTelegram } from '@/lib/telegram';
import type { EpochMs, FixedClock } from '@/lib/time';

// The setup of the tests of `delivery-send.ts`: a fresh database, the fake bot, the module loaded
// afresh with the address of the application, what one send wrote and cost, the statements of its
// transactions, and the check that nothing private was written. This file imports nothing from
// the test runner, which the test file lends it, nor from the factories, which stay there.

type Outcome = Awaited<ReturnType<typeof sendOne>>;
type LogLevel = (typeof LOG_LEVELS)[number];
type MessageRow = typeof notificationMessages.$inferSelect;

/** What the test runner lends the harness. */
type TestRunner = Readonly<{
  resetModules: () => unknown;
  stubEnv: (name: 'APP_BASE_URL', value: string) => unknown;
  /** Silences a level of the logger, and gives the calls that it receives from then on. */
  silence: (logger: Logger, level: LogLevel) => readonly unknown[];
}>;

/** What one send returned, the journal entries it wrote, the messages counted, the texts received. */
type Sending = Readonly<{
  outcome: Outcome;
  /** Each entry by its key and the object it names, in order. */
  entries: readonly (readonly [string, number | null])[];
  used: number;
  received: readonly string[];
}>;

/** The rows that a send can change. */
type State = Readonly<{
  messages: readonly MessageRow[];
  counts: readonly (typeof notificationDailyCounts.$inferSelect)[];
  link: readonly (typeof telegramLinks.$inferSelect)[];
  journal: readonly (typeof journalEntries.$inferSelect)[];
}>;

/** The database, the bot and the clock of one test, with what it reads of them. */
type Delivery = Readonly<{
  db: Database;
  bot: FakeTelegram;
  clock: FixedClock;
  /** Sends the message `id`, with a deadline a day away and a live signal unless told. */
  send: (id: number, ctx?: Partial<CallContext>) => Promise<Sending>;
  /** Every message, count, link and journal entry. */
  state: () => Promise<State>;
  message: (id: number) => Promise<MessageRow | undefined>;
  capMessage: () => Promise<MessageRow | undefined>;
  /** Each day with its count. */
  counts: () => Promise<readonly (readonly [string, number])[]>;
  moveTo: (at: EpochMs) => void;
  /** The title of a text or the chat, wherever the journal, the logs or `outcome` holds one. */
  leaks: (outcome: Outcome) => Promise<readonly string[]>;
  close: () => Promise<void>;
}>;

/** The statements of each transaction, in order, with the marks that a test adds to the open one. */
type Trace = Readonly<{
  lists: readonly (readonly string[])[];
  mark: (text: string) => void;
  transaction: Database['transaction'];
}>;

export const APP_BASE_URL = 'https://egoscope.example.test';
const CHAT_ID = 700_000_101;
export const CHAT: Chat = { id: CHAT_ID, type: 'private' };
const DAY_MS = 86_400_000;
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
// How the first line of every message starts.
const TITLE = 'Egoscope · ';

/** The messages counted toward the limit of Telegram, over all its periods. */
async function telegramUse(db: Database): Promise<number> {
  const periods = await db
    .select({ used: quotaUsage.used })
    .from(quotaUsage)
    .where(like(quotaUsage.limitKey, 'quotas.telegram.%'));
  return periods.reduce((sum, { used }) => sum + used, 0);
}

/** The send of one message, with what it wrote, cost and delivered. */
function sender(db: Database, bot: FakeTelegram, run: typeof sendOne): Delivery['send'] {
  return async (id, ctx = {}) => {
    const entries = await db.select({ id: journalEntries.id }).from(journalEntries);
    const lastEntryId = Math.max(0, ...entries.map((entry) => entry.id));
    const usedBefore = await telegramUse(db);
    const receivedBefore = bot.inbox(CHAT.id).length;
    const context = {
      deadline: toEpochMs(now() + DAY_MS),
      signal: new AbortController().signal,
      ...ctx,
    };
    const outcome = await run(db, { bot, ctx: context }, id);
    const written = await db
      .select({ key: journalEntries.messageKey, objectId: journalEntries.lot2ObjectId })
      .from(journalEntries)
      .where(gt(journalEntries.id, lastEntryId))
      .orderBy(asc(journalEntries.id));
    return {
      outcome,
      entries: written.map(({ key, objectId }) => [key, objectId] as const),
      used: (await telegramUse(db)) - usedBefore,
      received: bot
        .inbox(CHAT.id)
        .slice(receivedBefore)
        .map(({ text }) => text),
    };
  };
}

/** A fresh database, bot and module, the clock fixed at `at`; the test calls `close` when it ends. */
export async function openDelivery(runner: TestRunner, at: EpochMs): Promise<Delivery> {
  runner.resetModules();
  runner.stubEnv('APP_BASE_URL', APP_BASE_URL);
  const { sendOne: run } = await import('./delivery-send');
  const { logger } = await import('@/lib/log');
  const logged = LOG_LEVELS.map((level) => runner.silence(logger, level));
  const database = await createTestDatabase();
  const { db } = database;
  const clock = fixedClock(at);
  const restoreClock = installFakeClock(clock);
  const bot = createFakeTelegram();
  bot.deliver(CHAT, '/start');
  const messages = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  const counts = async () => db.select().from(notificationDailyCounts);
  return {
    db,
    bot,
    clock,
    send: sender(db, bot, run),
    state: async () => ({
      messages: await messages(),
      counts: await counts(),
      link: await db.select().from(telegramLinks),
      journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
    }),
    message: async (id) => {
      const rows = await messages();
      return rows.find((row) => row.id === id);
    },
    capMessage: async () => {
      const rows = await messages();
      return rows.find(({ kind }) => kind === 'daily_cap_reached');
    },
    counts: async () => {
      const days = await counts();
      return days.map(({ capDay, sentCount }) => [capDay, sentCount] as const);
    },
    moveTo: (instant) => {
      clock.advance(instant - clock.now());
    },
    leaks: async (outcome) => {
      const journal = await db.select().from(journalEntries);
      const details = await db.select().from(journalTechnicalDetails);
      const returned = outcome.kind === 'failed' ? { ...outcome, chat: null } : outcome;
      const written = JSON.stringify({ journal, details, logged, returned });
      return [TITLE, String(CHAT.id)].filter((each) => written.includes(each));
    },
    close: async () => {
      restoreClock();
      await database.close();
    },
  };
}

/** Notes every statement that `tx` sends from now on, as its query logger receives it. */
function onStatement(tx: Transaction, note: (statement: string) => void): void {
  Object.assign(tx._.session, { logger: { logQuery: note } });
}

/**
 * A `transaction` for `db` that keeps the statements of each transaction in a list of its own, and
 * hands each statement to `follow` once it is kept.
 */
export function traceOf(
  db: Database,
  follow: (statement: string) => void = () => undefined,
): Trace {
  const lists: string[][] = [];
  const open = new Set<string[]>();
  const transaction = db.transaction.bind(db);
  return {
    lists,
    mark: (text) => {
      for (const statements of open) {
        statements.push(text);
      }
    },
    transaction: async (callback, config) =>
      transaction(async (tx) => {
        const statements: string[] = [];
        lists.push(statements);
        open.add(statements);
        onStatement(tx, (statement) => {
          statements.push(statement);
          follow(statement);
        });
        try {
          return await callback(tx);
        } finally {
          open.delete(statements);
        }
      }, config),
  };
}
