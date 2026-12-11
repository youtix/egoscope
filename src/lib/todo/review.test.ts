import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { caseReviewFlags, createTestDatabase, events, games } from '@/lib/db';
import { acknowledgeReviewFlag, reviewFlags } from '@/lib/sensitivity';
import { distributeEvent, requalifyEvent } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
  profiledPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { reviewItems } from './review';
import { todoCount, todoList } from './todo-list';

import type { EventReviewTodoItem, ReviewTodoItem } from './review';
import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/events';
import type { DistributionChoice, RequalificationChoice } from '@/lib/taxonomy';
import type { ProfiledPlayer } from '@/lib/testing';

// The real read of the flags, which one test replaces once by an inconsistent answer.
vi.mock(import('@/lib/sensitivity'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, reviewFlags: vi.fn(actual.reviewFlags) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 26, 10, 0));
const HOUR = 3_600_000;
const COACHING_CHANGE = 'coaching-change';
const COACH_HIRED = 'coach-hired';
const TRADE_RUMOR = 'trade-rumor';
const FIRST_VERSION = 1;

const isEventItem = (item: ReviewTodoItem): item is EventReviewTodoItem => 'eventId' in item;

describe(
  'the events and cases to review of the to-do list',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let playerId: string;
    let originImportId: number;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(AT));
      await insertEventType(db);
      await insertEventType(db, { id: TRADE_RUMOR, name: 'Trade rumor' });
      await insertEventType(db, {
        id: COACHING_CHANGE,
        name: 'Coaching change',
        status: 'withdrawn',
        withdrawalReasonKind: 'split_into',
      });
      await insertEventType(db, {
        id: COACH_HIRED,
        name: 'Coach hired',
        splitFromTypeId: COACHING_CHANGE,
      });
      const player = await insertPlayer(db);
      playerId = player.id;
      const request = await insertRequest(db, { playerId });
      const imported = await insertImport(db, { request });
      originImportId = imported.id;
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    async function markedEvent(
      mark: EventRow['typeLinkMark'],
      typeId = MEDIA_STORM,
    ): Promise<EventRow> {
      return insertHistoricalEvent(db, {
        playerId,
        originImportId,
        overrides: { eventTypeId: typeId, sheetEventTypeId: typeId, typeLinkMark: mark },
      });
    }

    async function rowVersionOf(event: EventRow): Promise<number> {
      const [row] = await db
        .select({ rowVersion: events.rowVersion })
        .from(events)
        .where(eq(events.id, event.id));
      return row?.rowVersion ?? 0;
    }

    async function listed(): Promise<readonly number[]> {
      const items = await reviewItems(db, 1);
      return items.filter(isEventItem).map((item) => item.eventId);
    }

    async function requalify(event: EventRow, choice: RequalificationChoice) {
      const expectedVersion = await rowVersionOf(event);
      return db.transaction(async (tx) =>
        requalifyEvent(tx, event.id, { expectedVersion, choice }),
      );
    }

    async function distribute(event: EventRow, choice: DistributionChoice) {
      const expectedVersion = await rowVersionOf(event);
      return db.transaction(async (tx) =>
        distributeEvent(tx, event.id, { expectedVersion, choice }),
      );
    }

    it('[IHM-20] [TAX-25] [TAX-29] holds one item per event to requalify or distribute, with its type, its sheet version and the review screen of its type', async () => {
      const toRequalify = await markedEvent('to_requalify');
      const toDistribute = await markedEvent('to_distribute', COACHING_CHANGE);
      await markedEvent(null);
      const player = { id: playerId, displayName: 'Ansel Varga' };

      expect(await reviewItems(db, 1)).toStrictEqual([
        {
          ref: { kind: 'type_review', id: COACHING_CHANGE },
          mark: 'to_distribute',
          eventId: toDistribute.id,
          type: { id: COACHING_CHANGE, name: 'Coaching change' },
          player,
          referenceDateOn: '2024-11-20',
          referenceAt: null,
          version: { typeId: COACHING_CHANGE, versionNumber: FIRST_VERSION },
        },
        {
          ref: { kind: 'type_review', id: MEDIA_STORM },
          mark: 'to_requalify',
          eventId: toRequalify.id,
          type: { id: MEDIA_STORM, name: 'Media storm' },
          player,
          referenceDateOn: '2024-11-20',
          referenceAt: null,
          version: { typeId: MEDIA_STORM, versionNumber: FIRST_VERSION },
        },
      ]);
    });

    it('[IHM-20] [TAX-25] gives the sheet version and the instant of an event qualified under another type', async () => {
      const event = await insertDetectedEvent(db, {
        playerId,
        overrides: {
          typeLinkMark: 'to_requalify',
          sheetEventTypeId: TRADE_RUMOR,
          sheetVersionNumber: FIRST_VERSION,
        },
      });

      expect(await reviewItems(db, 1)).toMatchObject([
        {
          ref: { kind: 'type_review', id: MEDIA_STORM },
          eventId: event.id,
          type: { id: MEDIA_STORM, name: 'Media storm' },
          referenceDateOn: null,
          referenceAt: AT,
          version: { typeId: TRADE_RUMOR, versionNumber: FIRST_VERSION },
        },
      ]);
    });

    it('[IHM-20] [TAX-25] [TAX-29] drops an event once it is requalified, reassigned, distributed or found to fit no type', async () => {
      const conforming = await markedEvent('to_requalify');
      const reassigned = await markedEvent('to_requalify');
      const nonConforming = await markedEvent('to_requalify');
      const distributed = await markedEvent('to_distribute', COACHING_CHANGE);
      const fitsNone = await markedEvent('to_distribute', COACHING_CHANGE);
      const waiting = await markedEvent('to_requalify');
      const everyEvent = [
        distributed.id,
        fitsNone.id,
        conforming.id,
        reassigned.id,
        nonConforming.id,
        waiting.id,
      ];

      expect(await listed()).toStrictEqual(everyEvent);

      await requalify(conforming, { kind: 'conforms' });
      expect(await listed()).toStrictEqual(everyEvent.filter((id) => id !== conforming.id));

      await requalify(reassigned, { kind: 'reassigned', eventTypeId: TRADE_RUMOR });
      await requalify(nonConforming, { kind: 'non_conforming' });
      await distribute(distributed, { kind: 'distributed', eventTypeId: COACH_HIRED });
      await distribute(fitsNone, { kind: 'fits_none' });

      expect(await listed()).toStrictEqual([waiting.id]);
    });

    it('[IHM-20] adds no Lot 2 item while no Lot 2 module has filled its slot', async () => {
      const event = await markedEvent('to_requalify');

      const items = await reviewItems(db, 2);

      expect(items.filter(isEventItem).map((item) => item.eventId)).toStrictEqual([event.id]);
      expect(await reviewItems(db, 1)).toStrictEqual(items);
    });

    it('[IHM-20] calls the Lot 2 reactions only while Lot 2 is active, and lists their items after the Lot 1 ones', async () => {
      const event = await markedEvent('to_requalify');
      const added: ReviewTodoItem = {
        ref: { kind: 'case', id: 0 },
        flagId: 0,
        flag: 'ejection',
        type: { id: MEDIA_STORM, name: 'Media storm' },
        player: { id: playerId, displayName: 'Ansel Varga' },
        gameDay: toIsoDate('2026-11-25'),
        raisedAt: AT,
      };
      const reaction = vi
        .fn<(reader: Database) => Promise<readonly ReviewTodoItem[]>>()
        .mockResolvedValue([added]);

      const inLot1 = await reviewItems(db, 1, [reaction]);
      const inLot2 = await reviewItems(db, 2, [reaction]);

      expect(inLot1.map((item) => item.ref)).toStrictEqual([
        { kind: 'type_review', id: MEDIA_STORM },
      ]);
      expect(reaction).toHaveBeenCalledExactlyOnceWith(db);
      expect(inLot2.map((item) => item.ref)).toStrictEqual([
        { kind: 'type_review', id: MEDIA_STORM },
        { kind: 'case', id: 0 },
      ]);
      expect(inLot2[0]).toMatchObject({ eventId: event.id });
    });
  },
);

describe(
  'the cases flagged for review in the to-do list',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let world: ProfiledPlayer;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(AT));
      world = await profiledPlayer(db);
      // His one active player and no indicative minimum: the players section stays empty.
      await setOwnerParam(db, 'players.indicativeMin', 0);
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    async function raise(
      index: number,
      flag: 'first_game_with_new_team' | 'ejection' | 'manual_decision_to_review',
      hoursAgo: number,
    ) {
      const flagged = world.cases[index];
      const [written] = await db
        .insert(caseReviewFlags)
        .values({
          caseId: flagged?.id ?? 0,
          flag,
          measuredGameId: flagged?.measuredGameId ?? 0,
          raisedAt: new Date(AT - hoursAgo * HOUR),
        })
        .returning();
      return { flagged, written };
    }

    it('[IHM-20] [SEN-16] holds one item per review flag not yet acknowledged, oldest first, each referring to its case', async () => {
      const newest = await raise(0, 'first_game_with_new_team', 1);
      const oldest = await raise(1, 'ejection', 5);
      const middle = await raise(0, 'manual_decision_to_review', 3);

      const items = await reviewItems(db, 1);
      const [game] = await db
        .select({ gameDayOn: games.gameDayOn })
        .from(games)
        .where(eq(games.id, oldest.flagged?.measuredGameId ?? 0));

      expect(items.map((item) => item.ref)).toStrictEqual([
        { kind: 'case', id: oldest.flagged?.id },
        { kind: 'case', id: middle.flagged?.id },
        { kind: 'case', id: newest.flagged?.id },
      ]);
      expect(items[0]).toStrictEqual({
        ref: { kind: 'case', id: oldest.flagged?.id },
        flagId: oldest.written?.id,
        flag: 'ejection',
        type: { id: MEDIA_STORM, name: 'Media storm' },
        player: { id: world.player.id, displayName: 'Ansel Varga' },
        gameDay: game?.gameDayOn,
        raisedAt: AT - 5 * HOUR,
      });
      expect(items.map((item) => 'flag' in item && item.flag)).toStrictEqual([
        'ejection',
        'manual_decision_to_review',
        'first_game_with_new_team',
      ]);
    });

    it('[IHM-20] [SEN-16] refuses loudly a flag whose type is unknown, which only a bug could read', async () => {
      vi.mocked(reviewFlags).mockResolvedValueOnce([
        {
          id: 1,
          caseId: 1,
          playerId: world.player.id,
          playerName: 'Ansel Varga',
          eventTypeId: 'unknown-type',
          flag: 'ejection',
          measuredGameId: 1,
          gameDay: toIsoDate('2026-11-25'),
          raisedAt: AT,
        },
      ]);

      await expect(reviewItems(db, 1)).rejects.toThrow(
        'The type unknown-type of a review item does not exist.',
      );
    });

    it('[IHM-20] [SEN-16] drops an acknowledged flag from the list while it stays on its case', async () => {
      const kept = await raise(0, 'ejection', 2);
      const acknowledged = await raise(1, 'first_game_with_new_team', 4);

      await db.transaction(async (tx) => acknowledgeReviewFlag(tx, acknowledged.written?.id ?? 0));

      const items = await reviewItems(db, 1);
      expect(items.map((item) => 'flagId' in item && item.flagId)).toStrictEqual([
        kept.written?.id,
      ]);
      const stored = await db
        .select({ id: caseReviewFlags.id })
        .from(caseReviewFlags)
        .where(eq(caseReviewFlags.caseId, acknowledged.flagged?.id ?? 0));
      expect(stored).toHaveLength(1);
    });

    it('[IHM-20] puts the events to review before the flagged cases in the section, and counts both', async () => {
      const flag = await raise(0, 'ejection', 2);
      const [event] = world.events;
      await db
        .update(events)
        .set({ typeLinkMark: 'to_requalify' })
        .where(eq(events.id, event?.id ?? 0));

      const list = await todoList(db, 1);

      expect(list.sections.map(({ section }) => section)).toStrictEqual([
        'events_and_cases_to_review',
      ]);
      expect(list.sections[0]?.items.map((item) => item.ref)).toStrictEqual([
        { kind: 'type_review', id: MEDIA_STORM },
        { kind: 'case', id: flag.flagged?.id },
      ]);
      expect(list.sections[0]?.hiddenCount).toBe(0);
      expect(list.count).toBe(2);
      expect(await todoCount(db, 1)).toBe(2);
    });
  },
);
