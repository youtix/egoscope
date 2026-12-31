import { asc, ne, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  notificationMessages,
  serveTestDatabase,
} from '@/lib/db';
import { getParam } from '@/lib/params';
import { err } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertSheetSection,
  insertSheetSnapshot,
  setOwnerParam,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { KEY_FIELD, NOTHING_SENT, SECTION_OF, VERSION_FIELD } from './schema';

import type { Database } from '@/lib/db';
import type { OverridableKey } from '@/lib/params';

// The session check and the refresh of the screen, the same functions in every copy of the
// modules that a test loads afresh.
const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

type Message = typeof notificationMessages.$inferInsert;

const NOT_SAVED = {
  message: 'The app cannot save this setting right now: try again in a few minutes.',
};
const CAP = 'notifications.dailyCap';
const MASTER = 'notifications.enabled';
const CAP_BOUNDS = 'Daily cap accepts 1 to 200 messages.';

const AT = new Date(toEpochMs(Date.UTC(2026, 10, 20, 12)));
const DEFERRED = { status: 'deferred', scheduledSendAt: AT } as const;
const FAILED = {
  status: 'failed',
  attemptCount: 1,
  firstFailureAt: AT,
  lastFailureAt: AT,
  lastFailureKind: 'temporary',
} as const;
const SENT = {
  status: 'sent',
  sentAt: AT,
  text: 'Sent.',
  chatId: 700_000_001,
  telegramMessageId: 1,
} as const;

/** A form of the notification settings for `key`, at `version`, with the entries of its controls. */
function form(
  key: string,
  version: number,
  entries: Readonly<{ value?: string; end?: string }> = {},
): FormData {
  const formData = new FormData();
  formData.set(KEY_FIELD, key);
  formData.set(VERSION_FIELD, String(version));
  // The entries are named after the fields of the screen: the value, and the end of a range.
  for (const [name, entry] of Object.entries(entries)) {
    formData.set(name, entry);
  }
  return formData;
}

/** The actions, loaded afresh for `lot`, the active lot. */
async function load(lot: '1' | '2' = '2') {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  return import('./actions');
}

/** The session check finds the owner's session. */
function openSession(): void {
  harness.requireSession.mockResolvedValue({
    ok: true,
    value: {
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    },
  });
}

// Each switch, with its label: its form turns it off by sending no value.
const SWITCHES = [
  [MASTER, 'Send notifications (master switch)'],
  ['notifications.category.backtestRequests', 'Notification categories — Backtest requests'],
  ['notifications.category.alerts', 'Notification categories — Alerts'],
  ['notifications.category.trackedResults', 'Notification categories — Tracked results'],
  ['notifications.category.typeProposals', 'Notification categories — Type proposals'],
  ['notifications.category.incidents', 'Notification categories — Incidents'],
  ['notifications.reminderEnabled', 'Sub-options — reminder before the deadline'],
  ['notifications.inconclusiveAlerts', 'Sub-options — inconclusive alerts'],
  ['notifications.incidentEnd', 'Sub-options — end of an incident'],
  ['notifications.urgentException', 'Urgent exception'],
] as const;

// Each number, with its label, the value that its form sends, and the journaled old and new values.
const NUMBERS = [
  ['notifications.reminderLeadHours', 'Reminder before the deadline', 12, '6 hours', '12 hours'],
  [CAP, 'Daily cap', 25, '20 messages', '25 messages'],
  ['notifications.alertGroupingThreshold', 'Alert grouping threshold', 5, '3 alerts', '5 alerts'],
  ['notifications.maxDetailedFacts', 'Facts detailed per digest', 12, '10 facts', '12 facts'],
  ['notifications.catchUpIntervalMinutes', 'Catch-up interval', 90, '60 minutes', '90 minutes'],
  ['notifications.incidentReminderDays', 'Incident reminder frequency', 7, '3 days', '7 days'],
  [
    'notifications.incidentRecurrenceGraceHours',
    'Incident recurrence window',
    0,
    '6 hours',
    '0 hours',
  ],
  ['notifications.linkCodeValidityMinutes', 'Link code validity', 30, '15 minutes', '30 minutes'],
] as const;

// What each of the twenty forms sends, the value then stored, and the journaled change.
const SAVES = [
  ...SWITCHES.map(([key, label]) => ({
    key,
    entries: {},
    stored: false,
    params: { parameter: label, oldValue: 'on', newValue: 'off' },
  })),
  ...NUMBERS.map(([key, label, stored, oldValue, newValue]) => ({
    key,
    entries: { value: String(stored) },
    stored,
    params: { parameter: label, oldValue, newValue },
  })),
  {
    key: 'notifications.quietHours',
    entries: { value: '22:00', end: '07:30' },
    stored: { start: '22:00', end: '07:30' },
    params: { parameter: 'Quiet hours', oldValue: '23:00 to 08:00', newValue: '22:00 to 07:30' },
  },
  {
    key: 'notifications.retryIntervalsMinutes',
    entries: { value: '2, 10\n45' },
    stored: [2, 10, 45],
    params: {
      parameter: 'Retry intervals',
      oldValue: '1, 5, 15, 30 and 60 minutes',
      newValue: '2, 10 and 45 minutes',
    },
  },
] as const;

/** The three messages of `kind` that were not yet sent, abandoned for `reason`. */
const abandoned = (kind: Message['kind'], reason: string) =>
  Array.from({ length: 3 }, () => [kind, 'discarded', reason]);

/** An alert of a sheet of its own, whose verdict at issue is inconclusive or not. */
async function alertOf(db: Database, isInconclusive: boolean, overrides: Partial<Message> = {}) {
  const { id: playerId } = await insertPlayer(db);
  const sheet = await insertAlertSheet(db, { playerId });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  const verdict = isInconclusive
    ? ({ verdictLevel: 'inconclusive', verdictDirection: null } as const)
    : {};
  await insertSheetSnapshot(db, { owner: { sectionId: section.id }, overrides: verdict });
  const message = await insertNotificationMessage(db, {
    overrides: { kind: 'alert', ...overrides },
  });
  await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.id } });
}

/** Serves a copy of the parameters whose first save writes, then refuses, to one test. */
function serveRefusingSave(): void {
  vi.doMock(import('@/lib/params'), async (importOriginal) => {
    const actual = await importOriginal();
    const refusingSave = vi.fn(actual.setParam).mockImplementationOnce(async (tx, change) => {
      await actual.setParam(tx, change);
      return err({ kind: 'out_of_bounds', explanation: 'Refused after its writes.' });
    });
    return { ...actual, setParam: refusingSave };
  });
  onTestFinished(() => {
    vi.doUnmock('@/lib/params');
  });
}

describe('the actions of the notification settings', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    harness.refresh.mockClear();
    openSession();
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The journal entries of the settings, oldest first: the discards of messages aside. */
  const journaled = async () =>
    db
      .select({ key: journalEntries.messageKey, params: journalEntries.messageParams })
      .from(journalEntries)
      .where(ne(journalEntries.messageKey, 'telegram_message_discarded'))
      .orderBy(asc(journalEntries.id));

  const setting = async (key: OverridableKey) => getParam(db, key);

  /** Each message's kind, status and discard reason, in the order of their writing. */
  const messages = async () => {
    const rows = await db
      .select({
        kind: notificationMessages.kind,
        status: notificationMessages.status,
        reason: notificationMessages.discardReason,
      })
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));
    return rows.map(({ kind, status, reason }) => [kind, status, reason]);
  };

  /** Writes one message of each of `kinds`, with `overrides`. */
  const write = async (kinds: readonly Message['kind'][], overrides: Partial<Message> = {}) => {
    for (const kind of kinds) {
      await insertNotificationMessage(db, { overrides: { kind, ...overrides } });
    }
  };

  /** Writes a message of `kind` to send, one deferred and one failed. */
  const writeUnsent = async (kind: Message['kind']) => {
    await write([kind]);
    await write([kind], DEFERRED);
    await write([kind], FAILED);
  };

  describe('saveNotificationSetting', () => {
    it('[TEL-27] is tried for each of the twenty settings of the screen', () => {
      expect(SAVES).toHaveLength(Object.keys(SECTION_OF).length);
      expect(new Set(SAVES.map(({ key }) => key))).toStrictEqual(new Set(Object.keys(SECTION_OF)));
    });

    it.each(SAVES)(
      '[TEL-27] [TRV-35] saves $key from its form and journals its old and new value once',
      async ({ key, entries, stored, params }) => {
        const { saveNotificationSetting } = await load();

        const state = await saveNotificationSetting(NOTHING_SENT, form(key, 0, entries));

        expect(state).toStrictEqual({ saved: true });
        expect(await setting(key)).toStrictEqual(stored);
        expect(await journaled()).toStrictEqual([{ key: 'parameter_changed', params }]);
        expect(harness.refresh).toHaveBeenCalledOnce();
      },
    );

    it('[TEL-20] takes a quiet hours start equal to the end, which means none', async () => {
      const { saveNotificationSetting } = await load();

      const state = await saveNotificationSetting(
        NOTHING_SENT,
        form('notifications.quietHours', 0, { value: '08:00', end: '08:00' }),
      );

      expect(state).toStrictEqual({ saved: true });
      const [entry] = await journaled();
      expect(entry?.params).toMatchObject({ oldValue: '23:00 to 08:00', newValue: 'none' });
    });

    it.each([
      { key: CAP, entries: { value: '201' }, explanation: CAP_BOUNDS, inForce: 20 },
      {
        key: 'notifications.retryIntervalsMinutes',
        entries: { value: '5, 5' },
        explanation:
          'Retry intervals accepts 1 to 10 values, strictly increasing, each 1 to 1,440 minutes.',
        inForce: [1, 5, 15, 30, 60],
      },
      {
        key: 'notifications.quietHours',
        entries: { value: '23:00', end: '24:00' },
        explanation: 'Quiet hours accepts any start and end; equal means none; may span midnight.',
        inForce: { start: '23:00', end: '08:00' },
      },
    ] as const)(
      '[TEL-27] [CL-TRV-16] refuses $key out of its bounds beside its field, and changes nothing',
      async ({ key, entries, explanation, inForce }) => {
        await setOwnerParam(db, MASTER, false);
        await write(['alert']);
        const { saveNotificationSetting } = await load();

        const state = await saveNotificationSetting(NOTHING_SENT, form(key, 0, entries));

        expect(state).toStrictEqual({ errors: { value: explanation } });
        expect(await setting(key)).toStrictEqual(inForce);
        expect(await journaled()).toHaveLength(1);
        expect(await messages()).toStrictEqual([['alert', 'to_send', null]]);
        expect(harness.refresh).not.toHaveBeenCalled();
      },
    );

    it('[CL-TRV-16] [TRV-14] stores nothing of a save that the parameters refuse after writing it', async () => {
      serveRefusingSave();
      const { saveNotificationSetting } = await load();

      const state = await saveNotificationSetting(NOTHING_SENT, form(CAP, 0, { value: '25' }));

      expect(state).toStrictEqual({ errors: { value: 'Refused after its writes.' } });
      expect(await setting(CAP)).toBe(20);
      expect(await journaled()).toStrictEqual([]);
      expect(harness.refresh).not.toHaveBeenCalled();
    });
  });

  describe('restoreNotificationDefault', () => {
    it('[TRV-35] restores the default of a setting, journaled like a save', async () => {
      await setOwnerParam(db, CAP, 25);
      const { restoreNotificationDefault } = await load();

      const state = await restoreNotificationDefault(NOTHING_SENT, form(CAP, 1));

      expect(state).toStrictEqual({ saved: true });
      expect(await setting(CAP)).toBe(20);
      const entries = await journaled();
      expect(entries.at(-1)).toStrictEqual({
        key: 'parameter_reset',
        params: { parameter: 'Daily cap', oldValue: '25 messages', newValue: '20 messages' },
      });
      expect(harness.refresh).toHaveBeenCalledOnce();
    });
  });

  describe.each(['saveNotificationSetting', 'restoreNotificationDefault'] as const)(
    '%s on the setting as it stands',
    (name) => {
      it.each([
        ['a value that differs from the one that stands', { value: '30' }],
        ['the value that stands', { value: '25' }],
        ['the value that the screen showed', { value: '20' }],
      ])(
        '[CL-IHM-18] is refused as stale with %s, with the setting as it stands',
        async (_case, entries) => {
          await setOwnerParam(db, CAP, 25);
          const actions = await load();

          const state = await actions[name](NOTHING_SENT, form(CAP, 0, entries));

          expect(state).toStrictEqual({ current: { version: 1, written: '25 messages' } });
          expect(await setting(CAP)).toBe(25);
          expect(await journaled()).toHaveLength(1);
          expect(harness.refresh).not.toHaveBeenCalled();
        },
      );

      it('[TRV-35] takes the value in force, which changes and journals nothing, and reads the screen again', async () => {
        const actions = await load();

        const state = await actions[name](NOTHING_SENT, form(CAP, 0, { value: '20' }));

        expect(state).toStrictEqual({ saved: true });
        expect(await journaled()).toStrictEqual([]);
        expect(harness.refresh).toHaveBeenCalledOnce();
      });
    },
  );

  describe('the messages that a switch turned off no longer allows', () => {
    it('[CL-TEL-20] [TEL-25] abandons every message not yet sent but the link confirmation as the master switch turns off, and brings none back', async () => {
      await writeUnsent('alert');
      await write(['pass_digest', 'link_confirmation']);
      await write(['alert'], SENT);
      const { saveNotificationSetting } = await load();
      const after = [
        ...abandoned('alert', 'notifications_suspended'),
        ['pass_digest', 'discarded', 'notifications_suspended'],
        ['link_confirmation', 'to_send', null],
        ['alert', 'sent', null],
      ];

      await saveNotificationSetting(NOTHING_SENT, form(MASTER, 0));

      expect(await messages()).toStrictEqual(after);

      await saveNotificationSetting(NOTHING_SENT, form(MASTER, 1, { value: 'on' }));

      expect(await setting(MASTER)).toBe(true);
      expect(await messages()).toStrictEqual(after);
    });

    it.each([
      ['notifications.category.backtestRequests', 'backtest_request_to_do'],
      ['notifications.category.alerts', 'alert'],
      ['notifications.category.trackedResults', 'tracked_game_result'],
      ['notifications.category.typeProposals', 'new_type_proposal'],
      ['notifications.category.incidents', 'incident_start'],
      ['notifications.reminderEnabled', 'deadline_reminder'],
      ['notifications.incidentEnd', 'incident_end'],
    ] as const)(
      '[CL-TEL-20] [TEL-26] abandons the messages of %s alone as it turns off, and brings none back',
      async (key, kind) => {
        const other = kind === 'alert' ? 'incident_start' : 'alert';
        await writeUnsent(kind);
        await write([other, 'pass_digest', 'link_confirmation']);
        await write([kind], SENT);
        const { saveNotificationSetting } = await load();
        const after = [
          ...abandoned(kind, 'category_disabled'),
          [other, 'to_send', null],
          ['pass_digest', 'to_send', null],
          ['link_confirmation', 'to_send', null],
          [kind, 'sent', null],
        ];

        await saveNotificationSetting(NOTHING_SENT, form(key, 0));

        expect(await messages()).toStrictEqual(after);

        await saveNotificationSetting(NOTHING_SENT, form(key, 1, { value: 'on' }));

        expect(await setting(key)).toBe(true);
        expect(await messages()).toStrictEqual(after);
      },
    );

    it('[CL-TEL-20] [TEL-26] abandons the inconclusive alerts alone as their sub-option turns off', async () => {
      await insertEventType(db);
      await alertOf(db, true);
      await alertOf(db, true, DEFERRED);
      await alertOf(db, true, FAILED);
      await alertOf(db, false);
      const { saveNotificationSetting } = await load();

      await saveNotificationSetting(NOTHING_SENT, form('notifications.inconclusiveAlerts', 0));

      expect(await messages()).toStrictEqual([
        ...abandoned('alert', 'category_disabled'),
        ['alert', 'to_send', null],
      ]);
    });

    it('[CL-TEL-20] abandons nothing for a refused save or the value in force, then what an earlier change left once a setting changes', async () => {
      // The parameters screen turns the master switch off without abandoning anything.
      await setOwnerParam(db, MASTER, false);
      await writeUnsent('alert');
      const unsent = [
        ['alert', 'to_send', null],
        ['alert', 'deferred', null],
        ['alert', 'failed', null],
      ];
      const { saveNotificationSetting } = await load();

      const stale = await saveNotificationSetting(NOTHING_SENT, form(CAP, 9, { value: '25' }));
      const outOfBounds = await saveNotificationSetting(NOTHING_SENT, form(CAP, 0, { value: '0' }));
      const inForce = await saveNotificationSetting(NOTHING_SENT, form(MASTER, 1));

      expect([stale, outOfBounds, inForce]).toStrictEqual([
        { current: { version: 0, written: '20 messages' } },
        { errors: { value: CAP_BOUNDS } },
        { saved: true },
      ]);
      expect(await messages()).toStrictEqual(unsent);

      await saveNotificationSetting(NOTHING_SENT, form(CAP, 0, { value: '25' }));

      expect(await messages()).toStrictEqual(abandoned('alert', 'notifications_suspended'));
    });

    it('[CL-TEL-20] abandons in the transaction of the change: a discard that fails keeps nothing of it', async () => {
      await write(['alert']);
      await db.execute(sql`
        create function refuse_discard() returns trigger language plpgsql as $$
        begin raise exception 'The test refuses this write.'; end $$`);
      await db.execute(sql`
        create trigger refuse_discard before update on notification_messages
        for each row execute function refuse_discard()`);
      const { saveNotificationSetting } = await load();

      await expect(saveNotificationSetting(NOTHING_SENT, form(MASTER, 0))).rejects.toMatchObject({
        cause: { message: 'The test refuses this write.' },
      });

      expect(await setting(MASTER)).toBe(true);
      expect(await journaled()).toStrictEqual([]);
      expect(await messages()).toStrictEqual([['alert', 'to_send', null]]);
      expect(harness.refresh).not.toHaveBeenCalled();
    });
  });

  describe('a submission that cannot be made', () => {
    const actionNames = ['saveNotificationSetting', 'restoreNotificationDefault'] as const;

    describe.each(actionNames)('%s', (name) => {
      it.each([
        ['a key of another screen', 'players.maxActive', 0],
        ['a key of no parameter', 'notifications.unknown', 0],
        ['an unreadable version', CAP, -1],
      ])('refuses %s, without opening a transaction', async (_case, key, version) => {
        const actions = await load();
        const opened = vi.spyOn(db, 'transaction');

        const state = await actions[name](NOTHING_SENT, form(key, version, { value: '25' }));

        expect(state).toStrictEqual(NOT_SAVED);
        expect(opened).toHaveBeenCalledTimes(0);
        expect(await journaled()).toStrictEqual([]);
      });

      it('refuses a notification setting while the lot is 1, and writes nothing', async () => {
        await write(['alert']);
        const actions = await load('1');

        const state = await actions[name](NOTHING_SENT, form(MASTER, 0));

        expect(state).toStrictEqual(NOT_SAVED);
        expect(await setting(MASTER)).toBe(true);
        expect(await journaled()).toStrictEqual([]);
        expect(await messages()).toStrictEqual([['alert', 'to_send', null]]);
        expect(harness.refresh).not.toHaveBeenCalled();
      });

      it.each([
        ['a form it would take', () => form(CAP, 0, { value: '25' })],
        ['a form it would refuse', () => new FormData()],
      ])(
        '[TRV-58] sends a device without a session back to the screen, reading neither %s nor the database',
        async (_case, sent) => {
          const actions = await load();
          const formData = sent();
          const read = vi.spyOn(formData, 'get');
          const opened = vi.spyOn(db, 'transaction');
          harness.requireSession.mockResolvedValue({ ok: false, error: { kind: 'no_session' } });

          await expect(actions[name](NOTHING_SENT, formData)).rejects.toThrow(
            new Redirected('/settings/notifications'),
          );
          expect(harness.requireSession).toHaveBeenLastCalledWith('/settings/notifications');
          expect(read).toHaveBeenCalledTimes(0);
          expect(opened).toHaveBeenCalledTimes(0);
          expect(await journaled()).toStrictEqual([]);
        },
      );
    });
  });
});

describe('the actions of the notification settings without a database', () => {
  it(
    'says that the setting cannot be saved while the database does not answer',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      openSession();
      // A preview with the fakes switch: the one valid Vercel configuration without a database URL.
      vi.resetModules();
      vi.stubEnv('VERCEL_ENV', 'preview');
      vi.stubEnv('EGOSCOPE_FAKES', 'all');
      vi.stubEnv('EGOSCOPE_LOT', '2');
      const { saveNotificationSetting } = await import('./actions');

      const state = await saveNotificationSetting(NOTHING_SENT, form(CAP, 0, { value: '25' }));

      expect(state).toStrictEqual(NOT_SAVED);
    },
  );
});
