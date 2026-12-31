import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  createTestDatabase,
  events,
  notificationMessageFacts,
  notificationMessages,
  outboxFacts,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addSource, lockSheetOfEvent, onContextCorrected } from './update-context';

import type { AlertSheetRow } from './types';
import type { Database, Transaction } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th.
const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR_MS = 3_600_000;
const ARTICLE_ID = 41;
const CHAT_ID = 700_000_001;
const TELEGRAM_MESSAGE_ID = 4101;
const UNKNOWN_EVENT_ID = 999_999;
/** A statement that ends with a lock clause. */
const LOCK_CLAUSE = / for (?:update|no key update|share)$/;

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

/** A statement that locks the row of one sheet. */
const SHEET_LOCK = /^select .* from "alert_sheets" where "alert_sheets"\."id" = \$1 for update$/;

/** How a step of the locked read reads: a lock as it is written, or the name of its statement. */
function stepNameOf(query: string): string {
  if (SHEET_LOCK.test(query)) {
    return 'the lock of the sheet';
  }
  return query.includes('from "alert_sheet_events"') ? 'the sheet of the event' : query;
}

/** The locks among `statements`, and where the sheet of the event is looked up between them. */
function locksAndLookup(statements: readonly Statement[]) {
  return statements
    .filter(({ query }) => LOCK_CLAUSE.test(query) || query.includes('from "alert_sheet_events"'))
    .map(({ query, params }) => ({ query: stepNameOf(query), params }));
}

/** The statements that `work` sends inside one transaction of `db`, and what it answers. */
async function recorded<T>(db: Database, work: (tx: Transaction) => Promise<T>) {
  const statements: Statement[] = [];
  const answer = await db.transaction(async (tx) => {
    recordStatements(tx, statements);
    return work(tx);
  });
  return { statements, answer };
}

/** The player's lock, the lookup of the sheet of the event, then the sheet's lock. */
function expectedSteps(
  ids: Readonly<{ playerId: string; playerEventId: number; sheetId: number }>,
) {
  return [
    {
      query:
        'select "id" from "followed_players" where "followed_players"."id" = $1 for no key update',
      params: [ids.playerId],
    },
    { query: 'the sheet of the event', params: [ids.playerEventId] },
    { query: 'the lock of the sheet', params: [ids.sheetId] },
  ];
}

describe(
  'the dated updates of a sheet’s sources and context',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let clock: ReturnType<typeof fixedClock>;
    let gameId: number;
    let tipOff: number;
    let playerId: string;
    let sheet: AlertSheetRow;
    let sectionId: number;
    let playerEventId: number;

    /** An open sheet of the player with its frozen profile, one event, its expected game and its one caveat. */
    async function insertWholeSheet(ofPlayerId: string) {
      const written = await insertAlertSheet(db, { playerId: ofPlayerId });
      const section = await insertSheetSection(db, { alertSheetId: written.id });
      await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
      const event = await insertDetectedEvent(db, { playerId: ofPlayerId });
      await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
      await insertExpectedGame(db, { alertSheetId: written.id, gameId });
      await insertSheetCaveat(db, {
        alertSheetId: written.id,
        overrides: { kind: 'effect_direction', eventTypeId: MEDIA_STORM },
      });
      return { sheet: written, sectionId: section.id, playerEventId: event.id };
    }

    beforeEach(async () => {
      clock = fixedClock(AT);
      const restoreClock = installFakeClock(clock);
      const database = await createTestDatabase();
      db = database.db;
      await insertEventType(db);
      await insertLeagueSeason(db, '2026-27');
      const game = await teamOneGameOn(db, '2026-11-10');
      ({ gameId, scheduledStartAt: tipOff } = game);
      ({ id: playerId } = await insertPlayer(db));
      ({ sheet, sectionId, playerEventId } = await insertWholeSheet(playerId));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** Every row that an update of a sheet could touch, the update journal apart. */
    const otherRows = async () => ({
      sheets: await db.select().from(alertSheets).orderBy(asc(alertSheets.id)),
      sections: await db.select().from(alertSheetSections).orderBy(asc(alertSheetSections.id)),
      snapshots: await db.select().from(alertSheetSnapshots).orderBy(asc(alertSheetSnapshots.id)),
      sheetEvents: await db.select().from(alertSheetEvents).orderBy(asc(alertSheetEvents.id)),
      expectedGames: await db
        .select()
        .from(alertSheetExpectedGames)
        .orderBy(asc(alertSheetExpectedGames.id)),
      caveats: await db.select().from(alertSheetCaveats).orderBy(asc(alertSheetCaveats.id)),
      outcomes: await db.select().from(alertSheetOutcomes),
      events: await db.select().from(events).orderBy(asc(events.id)),
      outbox: await db.select().from(outboxFacts),
      messages: await db.select().from(notificationMessages),
      messageFacts: await db.select().from(notificationMessageFacts),
    });
    /** The update journal in the order written, every column but the identifier. */
    const journal = async () =>
      db
        .select({
          alertSheetId: alertSheetUpdates.alertSheetId,
          occurredAt: alertSheetUpdates.occurredAt,
          kind: alertSheetUpdates.kind,
          playerEventId: alertSheetUpdates.playerEventId,
          alertSheetSectionId: alertSheetUpdates.alertSheetSectionId,
          detail: alertSheetUpdates.detail,
        })
        .from(alertSheetUpdates)
        .orderBy(asc(alertSheetUpdates.id));
    /** A journal entry of the sheet, which names no section and, unless said otherwise, no event. */
    const entry = (kind: string, { at = AT, eventId = null, detail = {} }: EntryValues = {}) => ({
      alertSheetId: sheet.id,
      occurredAt: new Date(at),
      kind,
      playerEventId: eventId,
      alertSheetSectionId: null,
      detail,
    });
    type EntryValues = Readonly<{ at?: number; eventId?: number | null; detail?: object }>;

    const raiseStakes = async (eventId: number) =>
      db
        .update(events)
        .set({ gameStakes: 'high', gameStakesOrigin: 'user' })
        .where(eq(events.id, eventId));
    const flagInjuryReturn = async (eventId: number) =>
      db
        .update(events)
        .set({ injuryReturn: 'yes', injuryReturnOrigin: 'user' })
        .where(eq(events.id, eventId));
    const addArticle = async (eventId: number) =>
      addSource(db, { playerEventId: eventId, articleId: ARTICLE_ID });

    /** The sheet's alert message, sent: the sheet is already notified. */
    async function notifySheet() {
      const sent = { sentAt: new Date(AT), text: 'Egoscope · An alert' } as const;
      const message = await insertNotificationMessage(db, {
        overrides: {
          kind: 'alert',
          status: 'sent',
          ...sent,
          chatId: CHAT_ID,
          telegramMessageId: TELEGRAM_MESSAGE_ID,
        },
      });
      await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.id } });
    }

    describe('a new source', () => {
      it('[ALE-21] [CA-TEL-10] adds one dated entry to a sheet already notified, and changes nothing else: no fact, no message', async () => {
        await notifySheet();
        // An input of the caveats that changed: a new source recomputes none of them.
        await raiseStakes(playerEventId);
        const before = await otherRows();
        clock.advance(HOUR_MS);

        await addArticle(playerEventId);

        expect(await journal()).toStrictEqual([
          entry('source_added', {
            at: AT + HOUR_MS,
            eventId: playerEventId,
            detail: { articleId: ARTICLE_ID },
          }),
        ]);
        expect(await otherRows()).toStrictEqual(before);
      });
    });

    describe('a corrected context', () => {
      it('[ALE-25] records each corrected indication before the start and recomputes the caveats, the frozen values unchanged and no fact emitted', async () => {
        const before = await otherRows();
        clock.advance(HOUR_MS);
        await raiseStakes(playerEventId);
        await onContextCorrected(db, playerEventId);

        const reasonsOf = async () => {
          const rows = await otherRows();
          return rows.caveats.map((row) => [row.kind, row.knownContextReasons]);
        };
        expect(await reasonsOf()).toStrictEqual([
          ['effect_direction', null],
          ['known_context', ['high_stakes']],
        ]);

        clock.advance(HOUR_MS);
        await flagInjuryReturn(playerEventId);
        await onContextCorrected(db, playerEventId);

        expect(await reasonsOf()).toStrictEqual([
          ['effect_direction', null],
          ['known_context', ['high_stakes', 'injury_return_flagged']],
        ]);
        expect(await journal()).toStrictEqual([
          entry('context_corrected', { at: AT + HOUR_MS, eventId: playerEventId }),
          entry('caveats_changed', { at: AT + HOUR_MS }),
          entry('context_corrected', { at: AT + HOUR_MS + HOUR_MS, eventId: playerEventId }),
          entry('caveats_changed', { at: AT + HOUR_MS + HOUR_MS }),
        ]);
        // The caveats and the corrected event apart, no row changed.
        const after = await otherRows();
        expect({ ...after, caveats: [], events: [] }).toStrictEqual({
          ...before,
          caveats: [],
          events: [],
        });
      });

      it('[ALE-25] records a correction that leaves the caveats as they were alone', async () => {
        await db
          .update(events)
          .set({ injuryReturn: 'no', injuryReturnOrigin: 'user' })
          .where(eq(events.id, playerEventId));
        const before = await otherRows();

        await onContextCorrected(db, playerEventId);

        expect(await journal()).toStrictEqual([
          entry('context_corrected', { eventId: playerEventId }),
        ]);
        expect(await otherRows()).toStrictEqual(before);
      });

      it.each([
        { when: 'after the start, before any run records the freeze', frozenAt: null, late: 0 },
        { when: 'after a recorded freeze', frozenAt: new Date(AT), late: -HOUR_MS },
      ])(
        '[ALE-25] [CL-ALE-07] records the correction alone $when, the caveats unchanged',
        async ({ frozenAt, late }) => {
          await db
            .update(alertSheets)
            .set({ caveatsFrozenAt: frozenAt })
            .where(eq(alertSheets.id, sheet.id));
          await raiseStakes(playerEventId);
          const before = await otherRows();
          clock.advance(tipOff + late - AT);

          await onContextCorrected(db, playerEventId);

          expect(await journal()).toStrictEqual([
            entry('context_corrected', { at: tipOff + late, eventId: playerEventId }),
          ]);
          expect(await otherRows()).toStrictEqual(before);
        },
      );

      it('[ALE-25] names the corrected event of the two that its sheet holds, and leaves another player’s sheet as it was', async () => {
        const second = await insertDetectedEvent(db, { playerId });
        await insertSheetEvent(db, { sectionId, playerEventId: second.id });
        const other = await insertPlayer(db, { source: 'p02' });
        const otherSheet = await insertWholeSheet(other.id);
        await raiseStakes(second.id);
        await raiseStakes(otherSheet.playerEventId);
        const ofOther = async () => {
          const rows = await otherRows();
          return rows.caveats.filter((row) => row.alertSheetId === otherSheet.sheet.id);
        };
        const before = await ofOther();

        await onContextCorrected(db, second.id);

        const written = await journal();
        expect(written).toStrictEqual([
          entry('context_corrected', { eventId: second.id }),
          entry('caveats_changed'),
        ]);
        expect(await ofOther()).toStrictEqual(before);
      });

      it('[ALE-25] leaves two entries and one set of caveats after two calls on one sheet started together', async () => {
        await raiseStakes(playerEventId);

        await Promise.all([
          onContextCorrected(db, playerEventId),
          onContextCorrected(db, playerEventId),
        ]);

        const written = await journal();
        expect(written.map((row) => row.kind)).toStrictEqual([
          'context_corrected',
          'caveats_changed',
          'context_corrected',
        ]);
        const { caveats } = await otherRows();
        expect(caveats.map((row) => row.kind)).toStrictEqual(['effect_direction', 'known_context']);
      });
    });

    describe('both of them', () => {
      it.each([
        { status: 'open', cancellationReason: null },
        { status: 'closed', cancellationReason: null },
        { status: 'canceled', cancellationReason: 'all_events_dismissed' },
      ] as const)(
        '[ALE-21] [ALE-25] [CA-TEL-10] record on a $status sheet already notified, for the second of its two events, the source and the correction, with no fact and no message',
        async (state) => {
          await notifySheet();
          const second = await insertDetectedEvent(db, { playerId });
          await insertSheetEvent(db, { sectionId, playerEventId: second.id });
          await db
            .update(alertSheets)
            .set({ ...state, isLate: true })
            .where(eq(alertSheets.id, sheet.id));
          await raiseStakes(second.id);
          const before = await otherRows();

          await addArticle(second.id);
          await onContextCorrected(db, second.id);

          expect(await journal()).toStrictEqual([
            entry('source_added', { eventId: second.id, detail: { articleId: ARTICLE_ID } }),
            entry('context_corrected', { eventId: second.id }),
            entry('caveats_changed'),
          ]);
          const after = await otherRows();
          expect({ ...after, caveats: [] }).toStrictEqual({ ...before, caveats: [] });
          // The late mark of the sheet's row reaches the recomputation.
          expect(after.caveats.map((row) => row.kind)).toContain('late_sheet');
        },
      );

      it('[ALE-21] [ALE-25] record nothing for an event that is on no sheet, and change no row', async () => {
        const event = await insertDetectedEvent(db, { playerId });
        await raiseStakes(event.id);
        const before = await otherRows();

        await addArticle(event.id);
        await onContextCorrected(db, event.id);
        await addArticle(UNKNOWN_EVENT_ID);
        await onContextCorrected(db, UNKNOWN_EVENT_ID);

        expect(await journal()).toStrictEqual([]);
        expect(await otherRows()).toStrictEqual(before);
      });

      it('[ALE-21] [ALE-25] leave nothing when the caller’s transaction rolls back', async () => {
        await raiseStakes(playerEventId);
        const before = await otherRows();

        await expect(
          db.transaction(async (tx) => {
            await addSource(tx, { playerEventId, articleId: ARTICLE_ID });
            await onContextCorrected(tx, playerEventId);
            throw new Error('the caller fails');
          }),
        ).rejects.toThrow('the caller fails');

        expect(await journal()).toStrictEqual([]);
        expect(await otherRows()).toStrictEqual(before);
      });
    });

    describe('the read that locks the sheet of an event', () => {
      it('[ALE-21] [ALE-25] locks the row of the event’s player, then looks the sheet up, then locks its row', async () => {
        const { statements, answer } = await recorded(db, async (tx) =>
          lockSheetOfEvent(tx, playerEventId),
        );

        expect(answer).toStrictEqual(sheet);
        expect(locksAndLookup(statements)).toStrictEqual(
          expectedSteps({ playerId, playerEventId, sheetId: sheet.id }),
        );
      });

      it.each([
        {
          operation: 'addSource',
          run: async (tx: Transaction) => addSource(tx, { playerEventId, articleId: ARTICLE_ID }),
        },
        {
          operation: 'onContextCorrected',
          run: async (tx: Transaction) => onContextCorrected(tx, playerEventId),
        },
      ])('[ALE-21] [ALE-25] locks them in that order in $operation', async ({ run }) => {
        const { statements } = await recorded(db, run);

        const steps = expectedSteps({ playerId, playerEventId, sheetId: sheet.id });
        expect(locksAndLookup(statements).slice(0, steps.length)).toStrictEqual(steps);
      });

      it('[ALE-21] [ALE-25] answers null, and locks no sheet, for an event on no sheet or gone', async () => {
        const event = await insertDetectedEvent(db, { playerId });

        const { statements, answer } = await recorded(db, async (tx) => [
          await lockSheetOfEvent(tx, event.id),
          await lockSheetOfEvent(tx, UNKNOWN_EVENT_ID),
        ]);

        expect(answer).toStrictEqual([null, null]);
        expect(statements.filter(({ query }) => SHEET_LOCK.test(query))).toStrictEqual([]);
      });
    });
  },
);
