import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, notificationMessageEvents, notificationMessages } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertMessageEvent,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertRequest,
  insertSheetUpdate,
} from '@/lib/testing';

import { concernedMessages } from './concerned';

import type { ConcernedTarget, ErasedWithTarget } from './concerned';
import type { NewNotificationMessageRow } from './types';

// The instant of a send, a failure or a dismissal, which the selection does not read.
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
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: AT,
} as const;
const NOTHING: ErasedWithTarget = { sheetIds: [], updateIds: [] };
const UNKNOWN_EVENT = 999_999;
const UNKNOWN_PLAYER = '00000000-0000-4000-8000-000000000000';
// Far more statements than the walk of two messages needs, so that an endless one fails.
const STATEMENT_LIMIT = 10;
// Rows written before a test's own, so that an event, its case, a sheet, an entry and a
// message never share an id, nor a message the id of its fact or event row.
const SPARE = { cases: 3, events: 6, sheets: 9, updates: 13, messages: 20 };

const groupedInto = (id: number) => ({ status: 'grouped', groupedIntoMessageId: id }) as const;
const eventTarget = (eventId: number): ConcernedTarget => ({ kind: 'event', eventId });
const playerTarget = (playerId: string): ConcernedTarget => ({ kind: 'player', playerId });

async function times(count: number, write: () => Promise<unknown>) {
  for (let written = 0; written < count; written += 1) {
    await write();
  }
}

/** A database of its own with a player and another one, after the spare rows. */
async function seeded() {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  const { id: player } = await insertPlayer(db);
  const { id: other } = await insertPlayer(db, { source: 'p02' });
  const awaitingCase = async (playerId: string) => {
    const { id } = await insertAwaitingCase(db, { playerId });
    return id;
  };
  const event = async (
    playerId: string,
    overrides: NonNullable<Parameters<typeof insertDetectedEvent>[1]['overrides']> = {},
  ) => {
    const { id } = await insertDetectedEvent(db, { playerId, overrides });
    return id;
  };
  const sheet = async (playerId: string) => {
    const { id } = await insertAlertSheet(db, { playerId });
    return id;
  };
  const entry = async (alertSheetId: number) => {
    const { id } = await insertSheetUpdate(db, { alertSheetId });
    return id;
  };
  /** Writes a message with `values`, its facts and its event rows, and gives its id. */
  const message = async (
    values: Partial<NewNotificationMessageRow>,
    {
      events = [],
      facts = [],
    }: Readonly<{
      events?: readonly number[];
      facts?: readonly NonNullable<Parameters<typeof insertMessageFact>[1]['overrides']>[];
    }> = {},
  ) => {
    const row = await insertNotificationMessage(db, { overrides: values });
    for (const overrides of facts) {
      await insertMessageFact(db, { message: row, overrides });
    }
    for (const playerEventId of events) {
      await insertMessageEvent(db, { messageId: row.id, playerEventId });
    }
    return row.id;
  };
  await times(SPARE.cases, async () => awaitingCase(other));
  await times(SPARE.events, async () => event(other));
  await times(SPARE.sheets, async () => sheet(other));
  const spareSheet = await sheet(other);
  await times(SPARE.updates, async () => entry(spareSheet));
  await times(SPARE.messages, async () => message({}));
  return { db, player, other, awaitingCase, event, sheet, entry, message };
}

/**
 * The messages around one event E, each concerned one for one reason, the digest and the
 * catch-up written first, and beside them messages that E does not concern.
 */
async function aroundOneEvent() {
  const world = await seeded();
  const { player, awaitingCase, event, sheet, entry, message } = world;
  const caseOfE = await awaitingCase(player);
  const caseOfF = await awaitingCase(player);
  const e = await event(player, { caseId: caseOfE });
  const f = await event(player, { caseId: caseOfF });
  const sibling = await event(player, { caseId: caseOfE });
  const erasedSheet = await sheet(player);
  const keptSheet = await sheet(player);
  const entryOfErasedSheet = await entry(erasedSheet);
  const erasedEntry = await entry(keptSheet);
  const keptEntry = await entry(keptSheet);

  const catchUp = await message({ kind: 'catch_up' }, { events: [e] });
  const digest = await message({ kind: 'pass_digest' });
  const alert = await message({ kind: 'alert' }, { facts: [{ alertSheetId: erasedSheet }] });
  const sheetUpdate = await message(
    { kind: 'alert_update' },
    { facts: [{ alertSheetUpdateId: entryOfErasedSheet }] },
  );
  const update = await message(
    { kind: 'alert_update' },
    { facts: [{ alertSheetUpdateId: erasedEntry }] },
  );
  const result = await message({ kind: 'tracked_game_result' }, { facts: [{ caseId: caseOfE }] });
  const single = await message(
    { kind: 'alert', status: 'grouped', groupedIntoMessageId: digest },
    { events: [e] },
  );

  const otherDigest = await message({ kind: 'pass_digest' });
  const grouped = { status: 'grouped', groupedIntoMessageId: otherDigest } as const;
  await message({ kind: 'alert', ...grouped }, { events: [f] });
  await message({ kind: 'alert', ...grouped }, { facts: [{ alertSheetId: keptSheet }] });
  await message({ kind: 'alert_update' }, { facts: [{ alertSheetUpdateId: keptEntry }] });
  await message({ kind: 'tracked_game_result' }, { facts: [{ caseId: caseOfF }] });
  await message({ kind: 'alert' }, { events: [sibling] });

  const erased = { sheetIds: [erasedSheet], updateIds: [entryOfErasedSheet, erasedEntry] };
  const concerned = { catchUp, digest, alert, sheetUpdate, update, result, single };
  return { ...world, e, erased, concerned };
}

describe('the messages that concern an event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TEL-38] [CL-TEL-09] [CL-ALE-16] gives, in ascending order, the messages that name it, those about its case, an erased sheet or an erased entry, and the digest that grouped one, and no other', async () => {
    const { db, e, erased, concerned } = await aroundOneEvent();
    const { catchUp, digest, alert, sheetUpdate, update, result, single } = concerned;

    await expect(concernedMessages(db, eventTarget(e), erased)).resolves.toStrictEqual([
      catchUp,
      digest,
      alert,
      sheetUpdate,
      update,
      result,
      single,
    ]);
  });

  it('[TEL-38] selects nothing for an empty list of sheets or of entries, nor for an unknown event or player', async () => {
    const { db, e, concerned } = await aroundOneEvent();
    const { catchUp, digest, result, single } = concerned;

    await expect(concernedMessages(db, eventTarget(e), NOTHING)).resolves.toStrictEqual([
      catchUp,
      digest,
      result,
      single,
    ]);
    await expect(concernedMessages(db, eventTarget(UNKNOWN_EVENT), NOTHING)).resolves.toStrictEqual(
      [],
    );
    await expect(
      concernedMessages(db, playerTarget(UNKNOWN_PLAYER), NOTHING),
    ).resolves.toStrictEqual([]);
  });

  it('[TEL-38] [CL-TEL-31] follows the groupings until no new message, and leaves a sibling grouped in the same digest', async () => {
    const { db, player, event, message } = await seeded();
    const e = await event(player);
    const f = await event(player);
    const last = await message({ kind: 'catch_up' });
    const catchUp = await message({ kind: 'catch_up', ...groupedInto(last) });
    const digest = await message({ kind: 'pass_digest', ...groupedInto(catchUp) });
    const single = await message({ kind: 'alert', ...groupedInto(digest) }, { events: [e] });
    await message({ kind: 'alert', ...groupedInto(digest) }, { events: [f] });

    await expect(concernedMessages(db, eventTarget(e), NOTHING)).resolves.toStrictEqual([
      last,
      catchUp,
      digest,
      single,
    ]);
  });

  it('[CL-TEL-31] ends on two messages grouped into each other', async () => {
    const { db, player, event, message } = await seeded();
    const e = await event(player);
    const first = await message({ kind: 'pass_digest' }, { events: [e] });
    const second = await message({
      kind: 'catch_up',
      status: 'grouped',
      groupedIntoMessageId: first,
    });
    await db
      .update(notificationMessages)
      .set({ status: 'grouped', groupedIntoMessageId: second })
      .where(eq(notificationMessages.id, first));
    let statements = 0;
    Object.assign(db._.session, {
      logger: {
        logQuery: () => {
          statements += 1;
          if (statements > STATEMENT_LIMIT) {
            throw new Error('the walk of the groupings does not end');
          }
        },
      },
    });

    await expect(concernedMessages(db, eventTarget(e), NOTHING)).resolves.toStrictEqual([
      first,
      second,
    ]);
  });

  it('[TEL-38] answers once a message that meets several reasons, and once the digest that grouped two of them', async () => {
    const { db, player, awaitingCase, event, sheet, message } = await seeded();
    const caseOfE = await awaitingCase(player);
    const e = await event(player, { caseId: caseOfE });
    const erasedSheet = await sheet(player);
    const digest = await message({ kind: 'pass_digest' });
    const bySheet = await message(
      { kind: 'alert', ...groupedInto(digest) },
      { facts: [{ alertSheetId: erasedSheet }] },
    );
    const byRowAndCase = await message(
      { kind: 'alert', ...groupedInto(digest) },
      { events: [e], facts: [{ caseId: caseOfE }] },
    );
    const erased = { sheetIds: [erasedSheet], updateIds: [] };

    await expect(concernedMessages(db, eventTarget(e), erased)).resolves.toStrictEqual([
      digest,
      bySheet,
      byRowAndCase,
    ]);
  });

  it('[TEL-38] finds by no case a message about another subject when the event has no case', async () => {
    const { db, player, event, sheet, message } = await seeded();
    const e = await event(player);
    const named = await message({ kind: 'alert' }, { events: [e] });
    await message({ kind: 'alert' }, { facts: [{ alertSheetId: await sheet(player) }] });

    await expect(concernedMessages(db, eventTarget(e), NOTHING)).resolves.toStrictEqual([named]);
  });

  it.each([
    ['to_send', { status: 'to_send' }],
    ['deferred', { status: 'deferred' }],
    ['sent to a chat that is not linked', SENT],
    ['grouped', { status: 'grouped' }],
    ['discarded', { status: 'discarded', discardReason: 'moot' }],
    ['failed', FAILED],
  ] as const)('[TEL-38] finds a message that names the event, %s', async (_, values) => {
    const { db, player, event, message } = await seeded();
    const e = await event(player);
    const id = await message({ kind: 'alert', ...values }, { events: [e] });

    await expect(concernedMessages(db, eventTarget(e), NOTHING)).resolves.toStrictEqual([id]);
  });

  it('[TEL-38] reads inside a transaction what that transaction wrote', async () => {
    const { db, player, event } = await seeded();
    const e = await event(player);

    await db.transaction(async (tx) => {
      const [written] = await tx
        .insert(notificationMessages)
        .values({ kind: 'alert', createdAt: AT })
        .returning();
      const id = written?.id ?? 0;
      await tx.insert(notificationMessageEvents).values({ messageId: id, playerEventId: e });

      await expect(concernedMessages(tx, eventTarget(e), NOTHING)).resolves.toStrictEqual([id]);
    });
  });
});

describe('the messages that concern a player', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TEL-38] gives those of each of their events, whatever its origin and state, those that name the player, and the erased sheets’, entries’ and digests’, and no other', async () => {
    const { db, player, other, awaitingCase, event, sheet, entry, message } = await seeded();
    const liveCase = await awaitingCase(player);
    await event(player, { caseId: liveCase });
    const dismissed = await event(player, DISMISSED);
    const historicalCase = await awaitingCase(player);
    const request = await insertRequest(db, { playerId: player });
    const imported = await insertImport(db, { request });
    await insertHistoricalEvent(db, {
      playerId: player,
      originImportId: imported.id,
      overrides: { caseId: historicalCase },
    });
    const otherCase = await awaitingCase(other);
    const otherEvent = await event(other, { caseId: otherCase });
    const otherSheet = await sheet(other);
    const otherEntry = await entry(await sheet(other));

    const digest = await message({ kind: 'quiet_hours_digest' });
    const byRow = await message({ kind: 'alert' }, { events: [dismissed] });
    const byCase = await message(
      { kind: 'tracked_game_result' },
      { facts: [{ caseId: liveCase }] },
    );
    const byHistory = await message(
      { kind: 'tracked_game_result' },
      { facts: [{ caseId: historicalCase }] },
    );
    const toDo = await message({ kind: 'backtest_request_to_do', playerId: player });
    const reminder = await message({
      kind: 'deadline_reminder',
      playerId: player,
      status: 'grouped',
      groupedIntoMessageId: digest,
    });
    const alert = await message({ kind: 'alert' }, { facts: [{ alertSheetId: otherSheet }] });
    const update = await message(
      { kind: 'alert_update' },
      { facts: [{ alertSheetUpdateId: otherEntry }] },
    );

    const otherDigest = await message({ kind: 'pass_digest' });
    await message({ kind: 'alert', playerId: other }, { events: [otherEvent] });
    await message({
      kind: 'backtest_request_to_do',
      playerId: other,
      status: 'grouped',
      groupedIntoMessageId: otherDigest,
    });
    await message({ kind: 'tracked_game_result' }, { facts: [{ caseId: otherCase }] });
    const erased = { sheetIds: [otherSheet], updateIds: [otherEntry] };

    await expect(concernedMessages(db, playerTarget(player), erased)).resolves.toStrictEqual([
      digest,
      byRow,
      byCase,
      byHistory,
      toDo,
      reminder,
      alert,
      update,
    ]);
  });
});
