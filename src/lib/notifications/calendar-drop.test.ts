import { and, asc, eq, or } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { processDerivations } from '@/lib/calendar-events';
import {
  calendarDerivationRequests,
  createTestDatabase,
  events,
  followedPlayers,
  games,
  journalEntries,
  notificationMessageEvents,
  notificationMessages,
  teamSourceRefs,
} from '@/lib/db';
import { createCalendarDerived } from '@/lib/events';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCaseWithEvent,
  insertBoxScores,
  insertCalendarType,
  insertCollectionRun,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertMessageEvent,
  insertNotificationMessage,
  insertPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { onCalendarEventDropped } from './calendar-drop';

import type { NewNotificationMessageRow } from './types';
import type { DerivationDrop, DerivationReactions } from '@/lib/calendar-events';
import type { Database, Transaction } from '@/lib/db';

// The instant of a send or a failure, which no rule here reads.
const AT = new Date(Date.UTC(2026, 10, 30, 21));
const SENT = {
  status: 'sent',
  sentAt: AT,
  text: 'Egoscope · A birthday',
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
const CORRECTED = { reason: 'birthday_corrected', followsOwnerChange: false } as const;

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

/** A database of its own, with a player, and the helpers that write and read its messages. */
async function seeded() {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  const player = await insertPlayer(db);
  const message = async (values: Partial<NewNotificationMessageRow>, eventIds: number[]) => {
    const { id } = await insertNotificationMessage(db, { overrides: values });
    for (const playerEventId of eventIds) {
      await insertMessageEvent(db, { messageId: id, playerEventId });
    }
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
  const journal = async () =>
    db
      .select({ params: journalEntries.messageParams, objectId: journalEntries.lot2ObjectId })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'telegram_message_discarded'))
      .orderBy(asc(journalEntries.id));
  const drop = async (dropped: DerivationDrop) =>
    db.transaction(async (tx) => onCalendarEventDropped(tx, dropped));
  const erase = async (eventId: number) =>
    db.delete(events).where(eq(events.id, eventId)).returning({ id: events.id });
  return { db, playerId: player.id, message, messages, rows, journal, drop, erase };
}

type World = Awaited<ReturnType<typeof seeded>>;

/** The five messages of a drop of C, D naming the digest m4 too. */
async function fiveMessages({ message }: World, c: number, d: number) {
  const m1 = await message({ kind: 'alert' }, [c]);
  const m2 = await message({ kind: 'alert_update', ...FAILED }, [c]);
  const m3 = await message({ kind: 'alert', ...SENT }, [c]);
  const m4 = await message({ kind: 'pass_digest' }, [c, d]);
  const grouped = { kind: 'alert_update', status: 'grouped', groupedIntoMessageId: m4 } as const;
  const m5 = await message(grouped, [c]);
  return [m1, m2, m3, m4, m5] as const;
}

describe('the drop of a calendar-derived event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TEL-38] [CL-TEL-30] [CL-TEL-31] discards its pending single messages, lets the digest go on without it, and deletes every row of it so that its deletion succeeds', async () => {
    const world = await seeded();
    const { db, playerId } = world;
    const at = toEpochMs(Date.UTC(2026, 10, 20, 12));
    const awaiting = await insertAwaitingCaseWithEvent(db, {
      playerId,
      createdAt: at,
      publishedAt: at,
    });
    const c = awaiting.event.id;
    const { id: d } = await insertDetectedEvent(db, { playerId });
    const [m1, m2, , m4] = await fiveMessages(world, c, d);
    const before = await world.messages();

    await expect(
      world.drop({ eventId: c, caseId: awaiting.case.id, ...CORRECTED }),
    ).resolves.toStrictEqual(ok(undefined));

    const discarded = new Set([m1, m2]);
    await expect(world.messages()).resolves.toStrictEqual(
      before.map((row) => (discarded.has(row.id) ? { ...row, ...MOOT } : row)),
    );
    await expect(world.journal()).resolves.toStrictEqual([
      { params: { category: 'alerts' }, objectId: m1 },
    ]);
    await expect(world.rows()).resolves.toStrictEqual([{ messageId: m4, eventId: d }]);
    await expect(world.erase(c)).resolves.toStrictEqual([{ id: c }]);
  });

  it('[CL-TEL-30] [CL-SUI-14] [CL-TRV-24] behaves the same for a drop without a case', async () => {
    const world = await seeded();
    const { id: c } = await insertDetectedEvent(world.db, { playerId: world.playerId });
    const m1 = await world.message({ kind: 'alert' }, [c]);
    const m2 = await world.message({ kind: 'alert', ...SENT }, [c]);

    await world.drop({ eventId: c, caseId: null, ...CORRECTED });

    await expect(world.messages()).resolves.toMatchObject([
      { id: m1, ...MOOT },
      { id: m2, ...SENT },
    ]);
    await expect(world.rows()).resolves.toStrictEqual([]);
    await expect(world.erase(c)).resolves.toStrictEqual([{ id: c }]);
  });

  it('[CL-TEL-30] locks the event’s rows, then every message they name, each FOR UPDATE in ascending id, before its first write', async () => {
    const world = await seeded();
    const { id: c } = await insertDetectedEvent(world.db, { playerId: world.playerId });
    const { id: d } = await insertDetectedEvent(world.db, { playerId: world.playerId });
    const named = await fiveMessages(world, c, d);
    const statements: Statement[] = [];

    await world.db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await onCalendarEventDropped(tx, { eventId: c, caseId: null, ...CORRECTED });
    });

    const firstUpdate = statements.findIndex(({ query }) => query.startsWith('update '));
    expect(statements.slice(0, firstUpdate)).toStrictEqual([
      {
        query:
          'select "message_id" from "notification_message_events" where "notification_message_events"."player_event_id" = $1 order by "notification_message_events"."id" asc for update',
        params: [c],
      },
      {
        query:
          'select "id", "kind", "status" from "notification_messages" where "notification_messages"."id" in ($1, $2, $3, $4, $5) order by "notification_messages"."id" asc for update',
        params: named,
      },
    ]);
  });
});

// 9 November 2026, noon UTC: the league's 2026-27 has played its games before the 8th, the
// first invented player's birthday game among them.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const DEADLINE = toEpochMs(NOW + 60_000);
const BIRTHDAY_GAME_DAY = '2026-10-26';

/**
 * The first invented player's birthday derived at his game of 26 October, then his birthday
 * corrected and a request of his recorded, as `derive.test.ts` of the calendar events builds it.
 */
async function correctedBirthday() {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const world = await seeded();
  const { db, playerId } = world;
  await insertCalendarType(db);
  await insertLeagueSeason(db, '2026-27');
  const [team] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, '1'));
  const teamId = team?.id ?? 0;
  await db
    .update(followedPlayers)
    .set({ currentTeamId: teamId })
    .where(eq(followedPlayers.id, playerId));
  await insertBoxScores(db, { playerId, source: 'p01', season: '2026-27' });
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const [game] = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.gameDayOn, BIRTHDAY_GAME_DAY), ofTeam));
  const created = await db.transaction(async (tx) =>
    createCalendarDerived(tx, {
      playerId,
      eventTypeId: 'birthday',
      sheetVersionNumber: 1,
      derivedGameId: game?.id ?? 0,
      description: { template: 'birthday', player: 'A player' },
    }),
  );
  const eventId = created.ok ? created.value.playerEvent.playerEventId : 0;
  const born = { birthdayMonth: 1, birthdayDay: 1 };
  await db.update(followedPlayers).set(born).where(eq(followedPlayers.id, playerId));
  const requested = { kind: 'full', cause: 'birthday_changed', followsOwnerChange: false } as const;
  await db
    .insert(calendarDerivationRequests)
    .values({ ...requested, playerId, requestedAt: new Date(NOW) });
  const run = await insertCollectionRun(db, { overrides: { taskKey: 'calendar-derivation' } });
  return { ...world, eventId, ctx: { db, deadline: DEADLINE, taskRunId: run.id } };
}

describe(
  'the drop reaction in the calendar derivation run',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[TEL-38] [CL-TEL-30] [CL-SUI-14] discards the pending message about the dropped event and keeps the sent one, so that the event goes', async () => {
      const world = await correctedBirthday();
      const m1 = await world.message({ kind: 'alert' }, [world.eventId]);
      const m3 = await world.message({ kind: 'alert', ...SENT }, [world.eventId]);
      const [, sent] = await world.messages();
      const reaction: DerivationReactions = onCalendarEventDropped;

      await expect(processDerivations(world.ctx, reaction)).resolves.toMatchObject(
        ok({ kind: 'done' }),
      );

      const left = await world.db.select().from(events).where(eq(events.id, world.eventId));
      expect(left).toStrictEqual([]);
      await expect(world.messages()).resolves.toMatchObject([
        { id: m1, ...MOOT },
        { ...sent, id: m3 },
      ]);
      await expect(world.rows()).resolves.toStrictEqual([]);
    });
  },
);
