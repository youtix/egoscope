import { createHash } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  journalTechnicalDetails,
  telegramLinks,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertLinkCode, insertTelegramLink } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { BotCall } from './queries';
import type { NewTelegramLinkRow } from './types';
import type { Database } from '@/lib/db';
import type { Chat, FakeTelegram, TelegramError } from '@/lib/telegram';
import type { WakeProbe } from '@/lib/wake-plan';

// The process database, which the tick's probe never opens.
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

const PROCESS_CACHE = Symbol.for('egoscope.runtime-cache.process-fake');
const INSTANCE_COUNTERS = Symbol.for('egoscope.wake-plan.instance-counters');
const PROCESS_TELEGRAM = Symbol.for('egoscope.telegram.fake');
// Wednesday 23 December 2026, 09:00 UTC.
const NOW = toEpochMs(Date.UTC(2026, 11, 23, 9));
const APP_BASE_URL = 'https://egoscope.example.test';
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// The deadline of the calls to the fake bot on the database path: a day.
const CALL_BUDGET_MS = DAY_MS;
// The instant of a tick whose probe calls Telegram a second later.
const TICK = toEpochMs(NOW - 1000);
// How long a tick's probe waits for Telegram's answer.
const PROBE_CALL_BUDGET_MS = 10_000;
// The `getUpdates` calls of one pass at most.
const CALLS_PER_PASS = 10;
// The last update handled of an older sequence: the fake numbers its updates from 1.
const OLD_LAST_UPDATE = 500;
const CODE = 'p'.repeat(43);
const USED_CODE = 'u'.repeat(43);
const OLDER_CODE = 'o'.repeat(43);
// The only row of telegram_links.
const LINK_ID = 1;
const CODE_HASH = createHash('sha256').update(CODE).digest('hex');
const OWNER: Chat = { id: 700_000_101, type: 'private' };
const STRANGER: Chat = { id: 700_000_909, type: 'private' };
const AWAITING: Partial<NewTelegramLinkRow> = {
  status: 'awaiting_confirmation',
  chatId: null,
  linkedAt: null,
};

/** A Telegram polling probe of the wake plan, due now, with `state`. */
const probeOf = (state: WakeProbe['state']): WakeProbe => ({
  kind: 'telegram-polling',
  dueAt: NOW,
  state,
});

/** The module, the wake plan and the process's fake bot, as a fresh server instance loads them. */
async function load({ bot = true } = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', bot ? 'runtime-cache,telegram' : 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_telegram_polling');
  // The address that the confirmation of a link points to: without it, nothing is sent.
  vi.stubEnv('APP_BASE_URL', APP_BASE_URL);
  vi.stubGlobal(PROCESS_CACHE, undefined);
  vi.stubGlobal(INSTANCE_COUNTERS, undefined);
  vi.stubGlobal(PROCESS_TELEGRAM, undefined);
  const { fakeTelegram } = await import('@/lib/telegram');
  return {
    notifications: await import('.'),
    wakePlan: await import('@/lib/wake-plan'),
    fake: fakeTelegram(),
  };
}

describe('the Telegram polling', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeTelegram;
  let bot: BotCall;
  let loaded: Awaited<ReturnType<typeof load>>;

  const idOf = (body: unknown): number => {
    const parsed = fake.parseUpdate(body);
    if (!parsed.ok) {
      throw new Error('The test expected an update.');
    }
    return parsed.update.updateId;
  };
  /** The identifiers of the updates that Telegram still keeps, read without confirming any. */
  const waiting = async () => {
    const read = await fake.getUpdates(bot.ctx, { offset: null });
    return read.ok ? read.value.map(({ updateId }) => updateId) : read.error;
  };
  const link = async () => {
    const [row] = await db.select().from(telegramLinks);
    return row;
  };
  /** The entries of the activity journal that record a stranger's update, oldest first. */
  const ignored = async () =>
    db
      .select({ occurredAt: journalEntries.occurredAt, params: journalEntries.messageParams })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'telegram_update_ignored'))
      .orderBy(asc(journalEntries.id));
  /** The `service_call_failed` entries, with their technical details, oldest first. */
  const failedCalls = async () =>
    db
      .select({
        messageParams: journalEntries.messageParams,
        details: journalTechnicalDetails.details,
      })
      .from(journalEntries)
      .innerJoin(
        journalTechnicalDetails,
        eq(journalTechnicalDetails.journalEntryId, journalEntries.id),
      )
      .where(eq(journalEntries.messageKey, 'service_call_failed'))
      .orderBy(asc(journalEntries.id));
  const linkIn = async (
    inboundMode: 'webhook' | 'polling',
    overrides: Partial<NewTelegramLinkRow> = {},
  ) => insertTelegramLink(db, { overrides: { ...AWAITING, inboundMode, ...overrides } });
  const probeCalls = async () => {
    const drained = await loaded.wakePlan.drainCounters();
    return drained.ok ? drained.counters.probeCalls : drained;
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    getDb.mockClear();
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    fake = loaded.fake;
    const ctx = { deadline: toEpochMs(NOW + CALL_BUDGET_MS), signal: new AbortController().signal };
    bot = { bot: fake, ctx };
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('pollUpdates, at a database pass', () => {
    it('calls nothing in webhook mode, the default without a link row, where getUpdates would conflict', async () => {
      fake.deliver(STRANGER, 'hello');
      const getUpdates = vi.spyOn(fake, 'getUpdates');

      expect(await loaded.notifications.pollUpdates(db, bot)).toStrictEqual({
        ok: true,
        value: { mode: 'webhook' },
      });
      await linkIn('webhook');
      expect(await loaded.notifications.pollUpdates(db, bot)).toStrictEqual({
        ok: true,
        value: { mode: 'webhook' },
      });

      expect(getUpdates).not.toHaveBeenCalled();
    });

    it('[TEL-29] hands each update in order to the handling, links the owner, then confirms them from the update after the last one', async () => {
      await linkIn('polling');
      await insertLinkCode(db, { code: CODE });
      const strangerId = idOf(fake.deliver(STRANGER, 'hello'));
      const startId = idOf(fake.deliver(OWNER, `/start ${CODE}`));
      const getUpdates = vi.spyOn(fake, 'getUpdates');

      const polled = await loaded.notifications.pollUpdates(db, bot);

      expect(polled).toStrictEqual({
        ok: true,
        value: { mode: 'polling', outcomes: ['stranger', 'linked'] },
      });
      expect(strangerId).toBeLessThan(startId);
      expect(getUpdates.mock.calls).toStrictEqual([
        [bot.ctx, { offset: null }],
        [bot.ctx, { offset: startId + 1 }],
      ]);
      expect(await link()).toMatchObject({
        status: 'linked',
        chatId: OWNER.id,
        lastUpdateId: startId,
        lastUpdateAt: new Date(NOW),
      });
      expect(await waiting()).toStrictEqual([]);
    });

    it("[TEL-29] [TEL-31] [CA-TEL-13] links the owner once through a redelivered /start, journals each stranger's update without answering it, then reads nothing more", async () => {
      await linkIn('polling');
      await insertLinkCode(db, { code: CODE });
      const start = fake.deliver(OWNER, `/start ${CODE}`);
      fake.deliverAgain(start);
      fake.deliver(STRANGER, 'hello');
      const lastId = idOf(fake.deliver(STRANGER, 'hello again'));

      const polled = await loaded.notifications.pollUpdates(db, bot);

      expect(polled).toStrictEqual({
        ok: true,
        value: {
          mode: 'polling',
          outcomes: ['linked', 'already_handled', 'stranger', 'stranger'],
        },
      });
      const entry = { occurredAt: new Date(NOW), params: { conversation: 'private' } };
      expect({
        inboxes: [OWNER, STRANGER].map(({ id }) => fake.inbox(id).length),
        ignored: await ignored(),
      }).toStrictEqual({ inboxes: [1, 0], ignored: [entry, entry] });
      expect(await link()).toMatchObject({ status: 'linked', lastUpdateId: lastId });
      const getUpdates = vi.spyOn(fake, 'getUpdates');
      expect(await loaded.notifications.pollUpdates(db, bot)).toStrictEqual({
        ok: true,
        value: { mode: 'polling', outcomes: [] },
      });
      expect(getUpdates.mock.calls).toStrictEqual([[bot.ctx, { offset: lastId + 1 }]]);
    });

    it.each([
      { age: 'less than 24 hours', ageMs: DAY_MS - 1, offset: OLD_LAST_UPDATE + 1, handled: 0 },
      { age: '24 hours', ageMs: DAY_MS, offset: null, handled: 1 },
    ])(
      'reads from the update after the last one handled $age old, by the 24-hour rule',
      async ({ ageMs, offset, handled }) => {
        await linkIn('polling', {
          lastUpdateId: OLD_LAST_UPDATE,
          lastUpdateAt: new Date(NOW - ageMs),
        });
        const strangerId = idOf(fake.deliver(STRANGER, 'hello'));
        const getUpdates = vi.spyOn(fake, 'getUpdates');

        const polled = await loaded.notifications.pollUpdates(db, bot);

        const outcomes = Array.from({ length: handled }, () => 'stranger');
        expect(polled).toStrictEqual({ ok: true, value: { mode: 'polling', outcomes } });
        expect(getUpdates).toHaveBeenNthCalledWith(1, bot.ctx, { offset });
        const lastUpdateId = handled === 0 ? OLD_LAST_UPDATE : strangerId;
        expect(await link()).toMatchObject({ lastUpdateId });
      },
    );

    it.each<[string, (kept: FakeTelegram) => unknown, TelegramError]>([
      [
        'an unreachable Telegram',
        (kept) => {
          kept.failNext('getUpdates', [{ kind: 'unreachable' }]);
        },
        { kind: 'unreachable' },
      ],
      [
        'a webhook set meanwhile',
        async (kept) =>
          kept.setWebhook(bot.ctx, {
            url: 'https://egoscope.example.test/api/telegram',
            secretToken: 's',
          }),
        { kind: 'webhook_conflict' },
      ],
    ])(
      'stops with the failure of getUpdates on %s, handling nothing',
      async (_case, fail, error) => {
        await linkIn('polling');
        fake.deliver(STRANGER, 'hello');
        await fail(fake);

        const polled = await loaded.notifications.pollUpdates(db, bot);

        expect(polled).toStrictEqual({ ok: false, error: { kind: 'failed', error } });
        expect(await link()).toMatchObject({ lastUpdateId: null, lastUpdateAt: null });
      },
    );

    it('[TRV-41] journals the failed getUpdates of a pass, which the dispatch tries again', async () => {
      await linkIn('polling');
      fake.failNext('getUpdates', [{ kind: 'unreachable' }]);

      const polled = await loaded.notifications.pollUpdates(db, bot);

      expect(polled).toStrictEqual({
        ok: false,
        error: { kind: 'failed', error: { kind: 'unreachable' } },
      });
      expect(await failedCalls()).toStrictEqual([
        {
          messageParams: { service: 'notifications' },
          details: { service: 'notifications', errorCode: 'unreachable' },
        },
      ]);
    });

    it('[CL-TRV-31] stops a pass whose deadline passes between two calls, the first update handled, and writes no entry', async () => {
      await linkIn('polling');
      const first = idOf(fake.deliver(STRANGER, 'hello'));
      let instant = NOW;
      onTestFinished(installFakeClock({ now: () => instant }));
      const read = fake.getUpdates;
      const getUpdates = vi
        .spyOn(fake, 'getUpdates')
        .mockImplementationOnce(async (ctx, request) => {
          const answer = await read(ctx, request);
          instant = ctx.deadline;
          return answer;
        });

      const polled = await loaded.notifications.pollUpdates(db, bot);

      expect(polled).toStrictEqual({
        ok: false,
        error: { kind: 'failed', error: { kind: 'aborted' } },
      });
      expect(getUpdates.mock.calls).toStrictEqual([
        [bot.ctx, { offset: null }],
        [bot.ctx, { offset: first + 1 }],
      ]);
      expect(await link()).toMatchObject({ lastUpdateId: first });
      expect(await failedCalls()).toStrictEqual([]);
    });

    it('makes ten calls to getUpdates in one pass at most, the rest waiting for the next pass', async () => {
      await linkIn('polling');
      const read = fake.getUpdates;
      let sent = 0;
      // Each call finds one new update, eleven in all: a pass without its bound would read the
      // eleventh, then find none.
      const getUpdates = vi.spyOn(fake, 'getUpdates').mockImplementation(async (ctx, request) => {
        if (sent <= CALLS_PER_PASS) {
          fake.deliver(STRANGER, `hello ${String(sent)}`);
          sent += 1;
        }
        return read(ctx, request);
      });

      const polled = await loaded.notifications.pollUpdates(db, bot);

      const outcomes = Array.from({ length: CALLS_PER_PASS }, () => 'stranger');
      expect(polled).toStrictEqual({ ok: true, value: { mode: 'polling', outcomes } });
      expect(getUpdates).toHaveBeenCalledTimes(CALLS_PER_PASS);
      getUpdates.mockRestore();
      expect(await waiting()).toHaveLength(1);
    });
  });

  describe('checkLinkNow, the owner\'s "I tapped Start"', () => {
    it('[TEL-29] in polling mode, polls at once and gives the chat linked by the pending code', async () => {
      await linkIn('polling');
      await insertLinkCode(db, { code: CODE });
      fake.deliver(OWNER, `/start ${CODE}`);

      const status = await loaded.notifications.checkLinkNow(db, bot);

      expect(status).toMatchObject({ status: 'linked', since: NOW, codeExpiresAt: null });
      expect(await waiting()).toStrictEqual([]);
    });

    it('in webhook mode, gives the status as it stands without calling Telegram', async () => {
      await linkIn('webhook');
      await insertLinkCode(db, { code: CODE });
      fake.deliver(OWNER, `/start ${CODE}`);
      const getUpdates = vi.spyOn(fake, 'getUpdates');

      const status = await loaded.notifications.checkLinkNow(db, bot);

      expect(status).toStrictEqual({
        status: 'awaiting_confirmation',
        codeExpiresAt: NOW + 15 * MINUTE_MS,
        lastSuccessfulSendAt: null,
      });
      expect(getUpdates).not.toHaveBeenCalled();
    });

    it('gives the status as it stands when the poll fails, the /start still waiting', async () => {
      await linkIn('polling');
      await insertLinkCode(db, { code: CODE });
      const startId = idOf(fake.deliver(OWNER, `/start ${CODE}`));
      fake.failNext('getUpdates', [{ kind: 'unreachable' }]);

      const status = await loaded.notifications.checkLinkNow(db, bot);

      expect(status).toMatchObject({ status: 'awaiting_confirmation' });
      expect(await waiting()).toStrictEqual([startId]);
    });

    it('[CL-TRV-31] writes no entry for a poll that fails, which answers the owner at once', async () => {
      await linkIn('polling');
      fake.failNext('getUpdates', [{ kind: 'unreachable' }]);

      await loaded.notifications.checkLinkNow(db, bot);

      expect(await failedCalls()).toStrictEqual([]);
    });
  });

  describe('pollingProbeState, declared by a pass', () => {
    it.each([
      {
        age: 'less than 24 hours',
        ageMs: DAY_MS - 1,
        lastUpdateId: OLD_LAST_UPDATE,
        state: { codeHash: CODE_HASH, offset: OLD_LAST_UPDATE + 1 },
      },
      {
        age: '24 hours',
        ageMs: DAY_MS,
        lastUpdateId: OLD_LAST_UPDATE,
        state: { codeHash: CODE_HASH },
      },
      { age: 'never', ageMs: 0, lastUpdateId: null, state: { codeHash: CODE_HASH } },
    ])(
      '[CL-TRV-23] holds the hash of the pending code and the offset of an update handled $age ago',
      async ({ ageMs, lastUpdateId, state }) => {
        const lastUpdateAt = lastUpdateId === null ? null : new Date(NOW - ageMs);
        await linkIn('polling', { lastUpdateId, lastUpdateAt });
        await insertLinkCode(db, { code: CODE });

        expect(await loaded.notifications.pollingProbeState(db, NOW)).toStrictEqual(state);
      },
    );

    it('[CL-TRV-23] declares no probe without an unused and unexpired code', async () => {
      const state = async () => loaded.notifications.pollingProbeState(db, NOW);
      await linkIn('polling');
      expect(await state()).toBeNull();
      await insertLinkCode(db, { code: USED_CODE, overrides: { usedAt: new Date(NOW) } });
      expect(await state()).toBeNull();
      await insertLinkCode(db, { code: OLDER_CODE, overrides: { expiresAt: new Date(NOW) } });
      expect(await state()).toBeNull();
      await insertLinkCode(db, { code: CODE });
      expect(await state()).toStrictEqual({ codeHash: CODE_HASH });
    });

    it('[CL-TRV-23] declares no probe in webhook mode, nor without a link row', async () => {
      const state = async () => loaded.notifications.pollingProbeState(db, NOW);
      await insertLinkCode(db, { code: CODE });
      expect(await state()).toBeNull();
      await linkIn('webhook');
      expect(await state()).toBeNull();
      await db
        .update(telegramLinks)
        .set({ inboundMode: 'polling' })
        .where(eq(telegramLinks.id, LINK_ID));
      expect(await state()).toStrictEqual({ codeHash: CODE_HASH });
    });

    it('[CL-TRV-23] holds the hash of the pending code that expires last', async () => {
      await linkIn('polling');
      await insertLinkCode(db, {
        code: OLDER_CODE,
        overrides: { expiresAt: new Date(NOW + 5 * MINUTE_MS) },
      });
      await insertLinkCode(db, { code: CODE });

      expect(await loaded.notifications.pollingProbeState(db, NOW)).toStrictEqual({
        codeHash: CODE_HASH,
      });
    });

    it('[CL-TRV-23] judges the pending code and the 24-hour rule at the instant of the pass, not at the clock', async () => {
      // The pass declares its plan a millisecond after the clock's instant.
      const at = toEpochMs(NOW + 1);
      await linkIn('polling', {
        lastUpdateId: OLD_LAST_UPDATE,
        lastUpdateAt: new Date(NOW - DAY_MS + 1),
      });
      await insertLinkCode(db, { code: OLDER_CODE, overrides: { expiresAt: new Date(at) } });
      expect(await loaded.notifications.pollingProbeState(db, at)).toBeNull();

      await insertLinkCode(db, { code: CODE });
      expect(await loaded.notifications.pollingProbeState(db, at)).toStrictEqual({
        codeHash: CODE_HASH,
      });
    });
  });

  describe("probeUpdates, the tick's database-free call", () => {
    it("[CL-TRV-23] [TRV-03] finds work without the database when any update waits, a stranger's too, confirms none and counts its call", async () => {
      const strangerId = idOf(fake.deliver(STRANGER, 'hello'));

      const found = await loaded.notifications.probeUpdates(probeOf({ codeHash: CODE_HASH }), TICK);

      expect(found).toStrictEqual({ found: true });
      expect(getDb).not.toHaveBeenCalled();
      expect(await probeCalls()).toStrictEqual([{ service: 'telegram', at: TICK }]);
      expect(await waiting()).toStrictEqual([strangerId]);
    });

    it('[CL-TRV-23] calls getUpdates with the offset as written, and keeps the probe as it is when no update is left', async () => {
      const getUpdates = vi.spyOn(fake, 'getUpdates');
      fake.deliver(STRANGER, 'hello');
      const probe = probeOf({ codeHash: CODE_HASH, offset: OLD_LAST_UPDATE + 1 });

      const found = await loaded.notifications.probeUpdates(probe, NOW);

      expect(found.found ? null : found.next).toBe(probe);
      expect(getUpdates).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        offset: OLD_LAST_UPDATE + 1,
      });
      expect(getUpdates.mock.calls[0]?.[0].deadline).toBe(NOW + PROBE_CALL_BUDGET_MS);
      expect(await probeCalls()).toStrictEqual([{ service: 'telegram', at: NOW }]);
    });

    it.each<[string, TelegramError]>([
      ['an unreachable Telegram', { kind: 'unreachable' }],
      ['a webhook set', { kind: 'webhook_conflict' }],
    ])(
      '[CL-TRV-23] [TRV-03] finds nothing on %s, without the database, keeps the probe and counts the call',
      async (_case, error) => {
        fake.deliver(STRANGER, 'hello');
        fake.failNext('getUpdates', [error]);
        const probe = probeOf({ codeHash: CODE_HASH });

        const found = await loaded.notifications.probeUpdates(probe, NOW);

        expect(found.found ? null : found.next).toBe(probe);
        expect(getDb).not.toHaveBeenCalled();
        expect(await probeCalls()).toStrictEqual([{ service: 'telegram', at: NOW }]);
      },
    );

    it('[TRV-03] counts no call when its deadline passed before any request', async () => {
      fake.deliver(STRANGER, 'hello');
      const probe = probeOf({ codeHash: CODE_HASH });

      const found = await loaded.notifications.probeUpdates(
        probe,
        toEpochMs(NOW - PROBE_CALL_BUDGET_MS),
      );

      expect(found.found ? null : found.next).toBe(probe);
      expect(await probeCalls()).toStrictEqual([]);
    });

    it('[CL-TRV-23] without a bot, calls and counts nothing, asks for no pass and keeps its state', async () => {
      loaded = await load({ bot: false });
      const probe = probeOf({ codeHash: CODE_HASH, offset: OLD_LAST_UPDATE + 1 });

      const found = await loaded.notifications.probeUpdates(probe, NOW);

      expect(found).toStrictEqual({ found: false, next: probe });
      expect(found.found ? null : found.next).toBe(probe);
      expect(await probeCalls()).toStrictEqual([]);
    });
  });
});
