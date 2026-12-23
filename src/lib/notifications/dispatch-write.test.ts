import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  games,
  incidents,
  journalEntries,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
  telegramLinks,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertTelegramLink,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { writeDrafts } from './dispatch-write';

import type { Draft } from './dispatch-subjects';
import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

// A Friday afternoon, 13:00 in Paris, then the quiet hours of that night, 23:00 to 08:00 by
// default (Europe/Paris, UTC+1 in November).
const AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
const QUIET_START = toEpochMs(Date.UTC(2026, 10, 20, 22));
const NIGHT = toEpochMs(Date.UTC(2026, 10, 20, 23));
const QUIET_END = toEpochMs(Date.UTC(2026, 10, 21, 7));
// CA-TEL-07 and CA-TEL-08: a sheet produced at 23:30 for a game at 01:30, or the next day at 20:00.
const PRODUCED_AT = toEpochMs(Date.UTC(2026, 10, 20, 22, 30));
const SOON = toEpochMs(Date.UTC(2026, 10, 21, 0, 30));
const TOMORROW = toEpochMs(Date.UTC(2026, 10, 21, 19));
const HOUR = 3_600_000;
const PASS = '5b2e7c1d-3a4f-4e8b-9d6c-000000000001';
const OTHER_PASS = '5b2e7c1d-3a4f-4e8b-9d6c-000000000002';
const THIRD_PASS = '5b2e7c1d-3a4f-4e8b-9d6c-000000000003';

type Kind = Draft['kind'];

/** A draft of `kind` about `fact`, of the pass PASS, due now and judged already. */
const draft = (kind: Kind, fact: Draft['facts'][number], extra: Partial<Draft> = {}): Draft => ({
  kind,
  facts: [fact],
  passId: PASS,
  playerId: null,
  gameId: null,
  isLate: false,
  isInconclusive: false,
  eventIds: [],
  bornAt: null,
  dueAt: null,
  ...extra,
});

/** The draft of the end of the incident `incidentId`, of no pass, due at `dueAt`. */
const endOf = (incidentId: number, dueAt: number): Draft =>
  draft('incident_end', { incidentId }, { passId: null, dueAt: toEpochMs(dueAt) });

describe('the writing of a pass', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;
  let playerId: string;
  let types: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    await insertTelegramLink(db);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    types = 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes `drafts` at `at` for the pass `passId`, giving the instants due later. */
  const write = async (drafts: readonly Draft[], at: number = AT, passId: string | null = PASS) =>
    db.transaction(async (tx) => writeDrafts(tx, drafts, { at: toEpochMs(at), passId }));
  /** The draft of a new type proposal, about a type of its own. */
  async function proposal(extra: Partial<Draft> = {}): Promise<Draft> {
    types += 1;
    const id = `proposed-${String(types)}`;
    await insertEventType(db, { id, name: `Proposed ${String(types)}` });
    return draft('new_type_proposal', { eventTypeId: id }, extra);
  }
  /** The draft of the alert of a new sheet. */
  async function alert(extra: Partial<Draft> = {}): Promise<Draft> {
    const sheet = await insertAlertSheet(db, { playerId });
    return draft('alert', { alertSheetId: sheet.id }, { playerId, ...extra });
  }
  /** A proposal, an inconclusive alert and an alert, of no pass. */
  const all = async () => [
    await proposal({ passId: null }),
    await alert({ passId: null, isInconclusive: true }),
    await alert({ passId: null }),
  ];
  /** Two games of the league, the first tipping off at `first` and the second at `second`. */
  async function gamesAt(first: number, second: number): Promise<readonly number[]> {
    await insertLeagueSeason(db, '2024-25');
    const rows = await db.select({ id: games.id }).from(games).orderBy(asc(games.id)).limit(2);
    for (const [index, { id }] of rows.entries()) {
      const scheduledStartAt = new Date(index === 0 ? first : second);
      await db.update(games).set({ scheduledStartAt }).where(eq(games.id, id));
    }
    return rows.map(({ id }) => id);
  }
  const messages = async () =>
    db
      .select({
        id: notificationMessages.id,
        kind: notificationMessages.kind,
        status: notificationMessages.status,
        isUrgent: notificationMessages.isUrgent,
        passId: notificationMessages.passId,
        scheduledSendAt: notificationMessages.scheduledSendAt,
        groupedIntoMessageId: notificationMessages.groupedIntoMessageId,
      })
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));
  const statuses = async () => {
    const rows = await messages();
    return rows.map(({ kind, status }) => [kind, status]);
  };
  const eventRows = async () =>
    db
      .select({
        messageId: notificationMessageEvents.messageId,
        playerEventId: notificationMessageEvents.playerEventId,
      })
      .from(notificationMessageEvents)
      .orderBy(
        asc(notificationMessageEvents.messageId),
        asc(notificationMessageEvents.playerEventId),
      );
  /** The journal entries of `key`, with their parameters and the message they name. */
  const journal = async (key: string) =>
    db
      .select({
        key: journalEntries.messageKey,
        params: journalEntries.messageParams,
        messageId: journalEntries.lot2ObjectId,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, key))
      .orderBy(asc(journalEntries.id));

  it('[TEL-17] writes one message per fact, a rerun, a duplicate or a fact already carried creating nothing', async () => {
    const first = await proposal();
    const second = await proposal();
    await write([first, first]);
    await write([first, second]);
    await write([second]);
    const carried = await proposal({ passId: OTHER_PASS });
    await write([carried, await proposal({ passId: OTHER_PASS })], AT, OTHER_PASS);
    await write([{ ...carried, passId: THIRD_PASS }], AT, THIRD_PASS);

    expect(await statuses()).toStrictEqual([
      ['new_type_proposal', 'to_send'],
      ['new_type_proposal', 'to_send'],
      ['new_type_proposal', 'grouped'],
      ['new_type_proposal', 'grouped'],
      ['pass_digest', 'to_send'],
    ]);
  });

  it('[TEL-19] [CA-TEL-09] [CL-TEL-31] groups the messages of a pass into its digest, which carries their event rows, and leaves a single one alone, and each message of no pass', async () => {
    const events = await Promise.all(
      [1, 2, 3].map(async () => insertDetectedEvent(db, { playerId })),
    );
    const [a = 0, b = 0, c = 0] = events.map(({ id }) => id);
    const grouped = [
      await proposal({ eventIds: [a, b] }),
      await proposal({ eventIds: [b, c] }),
      await proposal(),
    ];
    await write(grouped);
    await write([await proposal({ eventIds: [a], passId: OTHER_PASS })], AT, OTHER_PASS);
    const ofNoPass = [
      await proposal({ passId: null, eventIds: [c] }),
      await proposal({ passId: null }),
      await proposal({ passId: null }),
    ];
    await write(ofNoPass, AT, null);
    const rows = await messages();
    const digest = rows.find(({ kind }) => kind === 'pass_digest');
    const [alone, withoutPass] = rows.slice(-4).map(({ id }) => id);

    expect(
      rows.map(({ status, groupedIntoMessageId, passId }) => [
        status,
        groupedIntoMessageId,
        passId,
      ]),
    ).toStrictEqual([
      ['grouped', digest?.id, PASS],
      ['grouped', digest?.id, PASS],
      ['grouped', digest?.id, PASS],
      ['to_send', null, PASS],
      ['to_send', null, OTHER_PASS],
      ['to_send', null, null],
      ['to_send', null, null],
      ['to_send', null, null],
    ]);
    expect(await eventRows()).toStrictEqual([
      ...[a, b, c].map((playerEventId) => ({ messageId: digest?.id, playerEventId })),
      { messageId: alone, playerEventId: a },
      { messageId: withoutPass, playerEventId: c },
    ]);
    const entries = await journal('telegram_message_grouped');
    expect(entries).toStrictEqual(
      rows.slice(0, 3).map(({ id }) => ({
        key: 'telegram_message_grouped',
        params: { category: 'type_proposals' },
        messageId: id,
      })),
    );
  });

  it('[TEL-19] [CL-TEL-11] sends alerts one by one up to notifications.alertGroupingThreshold, groups them beyond it, and groups nothing more once the pass has its digest', async () => {
    const three = [await alert(), await alert(), await alert()];
    await write(three);
    await setOwnerParam(db, 'notifications.alertGroupingThreshold', 2);
    await write(
      [await alert({ passId: OTHER_PASS }), await alert({ passId: OTHER_PASS })],
      AT,
      OTHER_PASS,
    );
    const ofThird = { passId: THIRD_PASS };
    const beyond = [await alert(ofThird), await alert(ofThird), await alert(ofThird)];
    await write(beyond, AT, THIRD_PASS);
    await write([await proposal(ofThird), await proposal(ofThird)], AT, THIRD_PASS);

    expect(await statuses()).toStrictEqual([
      ...Array.from({ length: 5 }, () => ['alert', 'to_send']),
      ...Array.from({ length: 3 }, () => ['alert', 'grouped']),
      ['pass_digest', 'to_send'],
      ['new_type_proposal', 'to_send'],
      ['new_type_proposal', 'to_send'],
    ]);
  });

  it('[TEL-20] [CL-TEL-22] defers to the end of the quiet hours what falls due during them, start included and end excluded, with a journal entry, and joins it to no digest', async () => {
    const at = [QUIET_START - 1, QUIET_START, QUIET_END - 1, QUIET_END];
    const later: (readonly number[])[] = [];
    for (const [index, instant] of at.entries()) {
      const passId = `5b2e7c1d-3a4f-4e8b-9d6c-00000000001${String(index)}`;
      const pair = [await proposal({ passId }), await proposal({ passId })];
      later.push(await write(pair, instant, passId));
    }
    const rows = await messages();

    expect(later).toStrictEqual([[], [QUIET_END, QUIET_END], [QUIET_END, QUIET_END], []]);
    expect(
      rows.map(({ status, scheduledSendAt }) => [status, scheduledSendAt?.getTime() ?? null]),
    ).toStrictEqual([
      ['grouped', null],
      ['grouped', null],
      ['to_send', null],
      ...Array.from({ length: 4 }, () => ['deferred', QUIET_END]),
      ['grouped', null],
      ['grouped', null],
      ['to_send', null],
    ]);
    const deferred = await journal('telegram_message_deferred');
    expect(deferred).toStrictEqual(
      rows.slice(3, 7).map(({ id }) => ({
        key: 'telegram_message_deferred',
        params: { category: 'type_proposals', untilAt: QUIET_END },
        messageId: id,
      })),
    );
  });

  it('[TEL-20] [TEL-21] [CA-TEL-07] [CA-TEL-08] [CL-TEL-22] [CL-TEL-32] sends at once and alone an alert whose game tips off during the quiet hours, a time to be decided counting from 00:00 US Eastern, and defers the others', async () => {
    const [soon = 0, tomorrow = 0] = await gamesAt(SOON, TOMORROW);
    const alerts = [
      await alert({ gameId: soon }),
      await alert({ gameId: soon, isLate: true }),
      await proposal(),
    ];
    await write(alerts, PRODUCED_AT);
    await write([await alert({ gameId: tomorrow, passId: null })], PRODUCED_AT, null);
    // The game's day in US Eastern, 2026-11-21, starts at 05:00 UTC, before the quiet hours end.
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, tomorrow));
    await write([await alert({ gameId: tomorrow, passId: null })], PRODUCED_AT, null);
    await setOwnerParam(db, 'notifications.urgentException', false);
    await write([await alert({ gameId: tomorrow, passId: null })], PRODUCED_AT, null);

    const rows = await messages();
    expect(rows.map(({ status, isUrgent }) => [status, isUrgent])).toStrictEqual([
      ['to_send', true],
      ['deferred', false],
      ['deferred', false],
      ['deferred', false],
      ['to_send', true],
      ['deferred', false],
    ]);
  });

  it('[TEL-20] reads the quiet hours of notifications.quietHours, in the zone of display.timeZone', async () => {
    await setOwnerParam(db, 'notifications.quietHours', { start: '12:00', end: '14:00' });
    const later = await write([await proposal()]);
    // 13:00 in Paris is 01:00 in Auckland (UTC+13 in November), inside 23:00 to 08:00.
    await setOwnerParam(db, 'notifications.quietHours', { start: '23:00', end: '08:00' });
    await setOwnerParam(db, 'display.timeZone', 'Pacific/Auckland');
    const elsewhere = await write([await proposal({ passId: OTHER_PASS })], AT, OTHER_PASS);

    expect([later, elsewhere]).toStrictEqual([
      [toEpochMs(Date.UTC(2026, 10, 20, 13))],
      [toEpochMs(Date.UTC(2026, 10, 20, 19))],
    ]);
  });

  it('[TEL-15] [CL-TEL-08] writes an end due later to send at its instant, deferred when that falls in the quiet hours', async () => {
    const closed = {
      kind: 'backup_failed',
      status: 'closed',
      closedAt: new Date(AT - HOUR),
    } as const;
    const rows = await db
      .insert(incidents)
      .values(
        ['a', 'b'].map((causeKey) => ({ ...closed, causeKey, openedAt: new Date(AT - 4 * HOUR) })),
      )
      .returning({ id: incidents.id });
    const [first = 0, second = 0] = rows.map(({ id }) => id);
    const later = await write([endOf(first, AT + HOUR), endOf(second, NIGHT)], AT, null);

    expect(later).toStrictEqual([AT + HOUR, QUIET_END]);
    const messageRows = await messages();
    const written = messageRows.map(({ status, scheduledSendAt }) => [status, scheduledSendAt]);
    expect(written).toStrictEqual([
      ['to_send', new Date(AT + HOUR)],
      ['deferred', new Date(QUIET_END)],
    ]);
  });

  it('[TEL-15] [TEL-19] leaves alone an incident end due at once in the intake of a pass, which groups its two messages', async () => {
    const [incident] = await db
      .insert(incidents)
      .values({
        kind: 'backup_failed',
        causeKey: 'a',
        status: 'closed',
        openedAt: new Date(AT - 2 * HOUR),
        closedAt: new Date(AT),
      })
      .returning({ id: incidents.id });
    await write([await proposal(), endOf(incident?.id ?? 0, AT), await proposal()]);

    const rows = await messages();
    expect(rows.map(({ kind, status, passId }) => [kind, status, passId])).toStrictEqual([
      ['new_type_proposal', 'grouped', PASS],
      ['incident_end', 'to_send', null],
      ['new_type_proposal', 'grouped', PASS],
      ['pass_digest', 'to_send', PASS],
    ]);
  });

  it('[TEL-24] [TEL-25] [TEL-28] [CA-TEL-11] writes nothing while no chat is linked, the master switch, the category or the sub-option is off', async () => {
    await db.update(telegramLinks).set({ status: 'broken' }).where(eq(telegramLinks.id, 1));
    await write(await all(), AT, null);
    await db.update(telegramLinks).set({ status: 'linked' }).where(eq(telegramLinks.id, 1));
    await setOwnerParam(db, 'notifications.enabled', false);
    await write(await all(), AT, null);
    await setOwnerParam(db, 'notifications.enabled', true);
    await setOwnerParam(db, 'notifications.category.typeProposals', false);
    await setOwnerParam(db, 'notifications.inconclusiveAlerts', false);
    await write(await all(), AT, null);

    expect(await statuses()).toStrictEqual([['alert', 'to_send']]);
  });

  it('[TEL-25] [CL-TEL-20] writes nothing of a fact recorded while the master switch or its category was off, on again since', async () => {
    clock.advance(-2 * HOUR);
    await setOwnerParam(db, 'notifications.enabled', false);
    clock.advance(HOUR);
    await setOwnerParam(db, 'notifications.enabled', true);
    await setOwnerParam(db, 'notifications.category.typeProposals', false);
    clock.advance(HOUR / 2);
    await setOwnerParam(db, 'notifications.category.typeProposals', true);
    const offsets = [-3 * HOUR, -2 * HOUR, -HOUR - 1, -HOUR, -HOUR / 2 - 1, -HOUR / 2];
    const drafts: Draft[] = [];
    for (const offset of offsets) {
      drafts.push(await proposal({ bornAt: toEpochMs(AT + offset), passId: null }));
    }
    await write(drafts, AT, null);

    const facts = await db
      .select({ type: notificationMessageFacts.eventTypeId })
      .from(notificationMessageFacts)
      .orderBy(asc(notificationMessageFacts.id));
    expect(facts.map(({ type }) => type)).toStrictEqual(['proposed-1', 'proposed-6']);
  });

  it('[TEL-24] [TEL-25] [CL-TEL-20] writes no inconclusive alert of a fact recorded while notifications.inconclusiveAlerts was off, on again since, and the conclusive one', async () => {
    clock.advance(-2 * HOUR);
    await setOwnerParam(db, 'notifications.inconclusiveAlerts', false);
    clock.advance(HOUR);
    await setOwnerParam(db, 'notifications.inconclusiveAlerts', true);
    const born = (offset: number) => ({ bornAt: toEpochMs(AT + offset), passId: null });
    const drafts = [
      await alert(born(-HOUR - 1)),
      await alert({ ...born(-HOUR - 1), isInconclusive: true }),
      await alert({ ...born(-HOUR), isInconclusive: true }),
    ];
    await write(drafts, AT, null);

    const facts = await db
      .select({ sheet: notificationMessageFacts.alertSheetId })
      .from(notificationMessageFacts)
      .orderBy(asc(notificationMessageFacts.id));
    const sheets = drafts.map((each) => each.facts[0]?.alertSheetId);
    expect(facts.map(({ sheet }) => sheet)).toStrictEqual([sheets[0], sheets[2]]);
    expect(await statuses()).toStrictEqual([
      ['alert', 'to_send'],
      ['alert', 'to_send'],
    ]);
  });
});
