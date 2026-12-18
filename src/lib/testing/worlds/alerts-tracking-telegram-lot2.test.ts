import { createHash } from 'node:crypto';

import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { get, lateSheets, list, openSheets } from '@/lib/alerts';
import {
  alertSheets,
  createTestDatabase,
  events,
  eventTypes,
  games,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
  telegramLinkCodes,
  telegramLinks,
} from '@/lib/db';
import { linkStatus, messages } from '@/lib/notifications';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { trackedCasesOfPlayer } from '@/lib/tracking';

import { leaguePlayerId } from '../factories/players';
import { teamOneGameOn } from '../factories/tracking';
import { applyScenarios, profiledPlayer } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { alertsTrackingTelegramLot2 } from './alerts-tracking-telegram-lot2';

import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// Noon, US Eastern, on Friday 20 November 2026, after every game of the league that a sheet
// expects; tonight's 19:30 tip-off, and the next night's.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 17, 0));
const TONIGHT = toEpochMs(Date.UTC(2026, 10, 21, 0, 30));
const NEXT_NIGHT = toEpochMs(Date.UTC(2026, 10, 22, 0, 30));
const SHEETS = [
  'open-alert-sheet',
  'below-threshold-and-not-covered',
  'closed-sheet-with-outcome',
  'late-and-canceled-sheets',
];
const LINK_STATES = ['telegram-linked', 'telegram-awaiting-confirmation', 'telegram-not-linked'];
const P01 = leaguePlayerId('p01');
const LINKED_CHAT_ID = 700_000_101;
const LINK_CODE = 'World-Awaiting-Link-Code-000000000000000000';
const CODE_VALIDITY_MS = 900_000;
const LATE_EVENT = 'Every outlet covered the player on the morning of the game.';
const CANCELED_EVENT = 'One outlet reported a rumor about the player that nobody confirmed.';
// The frozen profile of the factories, seven historical media storms, a possible increase.
const ISSUED_PROFILE = {
  validCount: 7,
  historicalCount: 7,
  trackedCount: 0,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  validCaseThreshold: 5,
};
/** Orders sheet numbers from the lowest. */
function byNumber(left: number, right: number): number {
  return left - right;
}
const PROFILE_FORECAST = {
  source: 'player_profile',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: 0.42,
  caseCount: 7,
  profileConfidence: 'medium',
};

describe(
  'the world of alerts, tracking and Telegram, Lot 2',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let clock: FixedClock;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      clock = fixedClock(AT);
      const restoreClock = installFakeClock(clock);
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** Applies `names` as `/api/test/seed` does, after the reference data. */
    async function seed(...names: readonly string[]): Promise<void> {
      await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });
    }

    /** The sheet whose number is `number`, read whole. */
    async function sheet(number: number) {
      const detail = await get(db, number);
      if (!detail.ok) {
        throw new Error(`Expected the sheet ${String(number)}.`);
      }
      return detail.value;
    }

    /** The game of team 1 on the US date `day`, as a sheet expects it. */
    async function gameOn(day: string): Promise<{ gameId: number; scheduledStartAt: number }> {
      const { gameId, scheduledStartAt } = await teamOneGameOn(db, day);
      return { gameId, scheduledStartAt };
    }

    it('names its seven scenarios', () => {
      expect(Object.keys(alertsTrackingTelegramLot2({ profiledPlayer }))).toStrictEqual([
        ...SHEETS,
        ...LINK_STATES,
      ]);
    });

    it('[ALE-01] [ALE-15] [ALE-16] loads the open sheet of the profiled player, which expects tonight’s game, with its caveats and its alert sent', async () => {
      await seed('open-alert-sheet');

      const tonight = await gameOn('2026-11-20');
      const history = await list(db);
      expect(history).toMatchObject({ closed: [], canceled: [] });
      expect(history.open).toMatchObject([
        {
          player: { id: P01, displayName: 'Ansel Varga' },
          producedAt: AT,
          eventTypes: [{ id: 'media-storm', name: 'Media storm' }],
          issuedProfile: ISSUED_PROFILE,
          expectedGame: { state: 'current', ...tonight, isHome: true },
          status: 'open',
          isLate: false,
        },
      ]);
      await expect(
        db
          .select({ status: games.status, season: games.season, ref: games.sourceGameRef })
          .from(games)
          .where(eq(games.id, tonight.gameId)),
      ).resolves.toStrictEqual([{ status: 'scheduled', season: '2026-27', ref: 'world-tonight' }]);
      const [line] = history.open;
      const detail = await sheet(line?.number ?? 0);
      expect(
        detail.caveats.map(({ kind, knownContextReasons }) => ({ kind, knownContextReasons })),
      ).toStrictEqual([
        { kind: 'effect_direction', knownContextReasons: null },
        { kind: 'known_context', knownContextReasons: ['high_stakes'] },
      ]);
      const [section] = detail.sections;
      expect(section?.events).toMatchObject([
        {
          description: 'Every outlet covered the player after a heated press conference.',
          referenceAt: AT - 2 * HOUR_MS,
          addedAt: AT,
          detectedStatus: 'detected',
        },
      ]);
    });

    it('[TEL-01] [TEL-06] loads the alert of the open sheet, sent now to the linked chat', async () => {
      await seed('open-alert-sheet');

      const { open } = await list(db);
      const [line] = open;
      const detail = await sheet(line?.number ?? 0);
      await expect(messages(db)).resolves.toMatchObject([
        {
          kind: 'alert',
          status: 'sent',
          createdAt: AT,
          scheduledSendAt: null,
          sentAt: AT,
          lastFailureAt: null,
          lastFailureReason: null,
          discardReason: null,
        },
      ]);
      await expect(
        db
          .select({
            playerId: notificationMessages.playerId,
            text: notificationMessages.text,
            chatId: notificationMessages.chatId,
            telegramMessageId: notificationMessages.telegramMessageId,
            sheet: notificationMessageFacts.alertSheetId,
            event: notificationMessageEvents.playerEventId,
          })
          .from(notificationMessages)
          .innerJoin(
            notificationMessageFacts,
            eq(notificationMessageFacts.messageId, notificationMessages.id),
          )
          .innerJoin(
            notificationMessageEvents,
            eq(notificationMessageEvents.messageId, notificationMessages.id),
          ),
      ).resolves.toStrictEqual([
        {
          playerId: P01,
          text: 'New alert sheet: a media storm before tonight’s game.',
          chatId: LINKED_CHAT_ID,
          telegramMessageId: 101,
          sheet: detail.number,
          event: detail.sections[0]?.events[0]?.eventId,
        },
      ]);
    });

    it.each([
      {
        when: 'an hour before its tip-off',
        at: TONIGHT - HOUR_MS,
        tipOff: TONIGHT,
        day: '2026-11-20',
      },
      { when: 'at its tip-off', at: TONIGHT, tipOff: NEXT_NIGHT, day: '2026-11-21' },
      { when: 'once it has started', at: TONIGHT + HOUR_MS, tipOff: NEXT_NIGHT, day: '2026-11-21' },
    ])(
      '[ALE-15] schedules tonight’s game for a clock $when at the 19:30 US Eastern of that night, or of the next once it has come',
      async ({ at, tipOff, day }) => {
        clock.advance(at - AT);

        await seed('open-alert-sheet');

        const { open } = await list(db);
        const [line] = open;
        expect(line?.expectedGame?.scheduledStartAt).toBe(tipOff);
        await expect(gameOn(day)).resolves.toStrictEqual({
          gameId: line?.expectedGame?.gameId,
          scheduledStartAt: tipOff,
        });
      },
    );

    it('[ALE-12] [ALE-14] [ALE-16] [SEN-46] loads an open sheet of a type his backtest does not cover, its profile below the case threshold', async () => {
      await seed('below-threshold-and-not-covered');

      const { open } = await list(db);
      const [line] = open;
      expect(line).toMatchObject({
        producedAt: AT,
        eventTypes: [{ id: 'player-conflict', name: 'Conflict between players' }],
        expectedGame: { state: 'unknown', gameId: null, unknownReason: 'schedule_not_published' },
      });
      const detail = await sheet(line?.number ?? 0);
      expect(detail.sections).toMatchObject([
        {
          eventTypeId: 'player-conflict',
          typeNotCovered: true,
          profile: {
            validCount: 2,
            historicalCount: 0,
            trackedCount: 2,
            excludedCount: 0,
            verdictLevel: 'inconclusive',
            verdictDirection: null,
            profileConfidence: 'low',
            validCaseThreshold: 5,
          },
          events: [
            {
              eventTypeId: 'player-conflict',
              description:
                'The player and an opponent shouted at each other after the final whistle.',
            },
          ],
        },
      ]);
      expect(detail.caveats.map(({ kind, eventTypeId }) => ({ kind, eventTypeId }))).toStrictEqual([
        { kind: 'effect_direction', eventTypeId: null },
        { kind: 'small_sample', eventTypeId: null },
        { kind: 'type_not_covered', eventTypeId: 'player-conflict' },
      ]);
      await expect(
        db
          .select({
            status: eventTypes.status,
            version: eventTypes.currentVersionNumber,
            definition: eventTypes.definition,
          })
          .from(eventTypes)
          .where(eq(eventTypes.id, 'player-conflict')),
      ).resolves.toStrictEqual([
        {
          status: 'validated',
          version: 1,
          definition:
            'A public clash, verbal or physical, between the followed player and another player, opponent or teammate.',
        },
      ]);
    });

    it('[ALE-26] [ALE-27] [SUI-22] loads a closed sheet whose tracked case, measured at its game, confirmed the forecast', async () => {
      await seed('closed-sheet-with-outcome');

      const game = await gameOn('2026-10-20');
      const history = await list(db);
      expect(history.open).toStrictEqual([]);
      expect(history.closed).toMatchObject([
        {
          producedAt: game.scheduledStartAt - DAY_MS + HOUR_MS,
          issuedProfile: ISSUED_PROFILE,
          expectedGame: { state: 'current', ...game },
          status: 'closed',
          outcomes: [{ gap: 0.5, gapStatus: 'final', category: 'confirmed' }],
        },
      ]);
      const [line] = history.closed;
      const detail = await sheet(line?.number ?? 0);
      expect(detail.outcomes).toMatchObject([
        { recordedAt: game.scheduledStartAt + DAY_MS, currentCase: { status: 'measured' } },
      ]);
      expect(detail.updates).toMatchObject([
        { kind: 'outcome_recorded', occurredAt: game.scheduledStartAt + DAY_MS },
      ]);
      await expect(trackedCasesOfPlayer(db, P01)).resolves.toMatchObject([
        {
          status: 'measured',
          createdAt: game.scheduledStartAt - DAY_MS,
          measuredGame: game,
          recordingTiming: 'recorded_in_time',
          forecastVersions: [
            { effectiveAt: game.scheduledStartAt - DAY_MS, forecast: PROFILE_FORECAST },
          ],
          forecast: {
            state: 'frozen',
            forecast: PROFILE_FORECAST,
            frozenAt: game.scheduledStartAt,
          },
          category: 'confirmed',
          categoryHistory: [
            {
              changedAt: game.scheduledStartAt + DAY_MS,
              category: 'confirmed',
              normalizedGap: 0.5,
              gapStatus: 'final',
            },
          ],
        },
      ]);
    });

    it('[ALE-26] expects a final game of the league for a closed sheet, never tonight’s, even before the season', async () => {
      clock.advance(toEpochMs(Date.UTC(2026, 9, 1, 16, 0)) - AT);

      await seed('open-alert-sheet', 'closed-sheet-with-outcome');

      const game = await gameOn('2026-10-20');
      const { closed } = await list(db);
      const [line] = closed;
      expect(line?.expectedGame).toMatchObject(game);
    });

    it('[ALE-24] [ALE-26] loads a late sheet, produced an hour after the tip-off of his second game, and a canceled one expecting the same game', async () => {
      await seed('late-and-canceled-sheets');

      const game = await gameOn('2026-10-23');
      const history = await list(db);
      const late = { producedAt: game.scheduledStartAt + HOUR_MS, isLate: true, status: 'open' };
      expect(history.open).toMatchObject([{ ...late, expectedGame: game }]);
      await expect(lateSheets(db)).resolves.toMatchObject([late]);
      expect(history.canceled).toMatchObject([
        {
          producedAt: game.scheduledStartAt - DAY_MS,
          expectedGame: game,
          status: 'canceled',
          cancellationReason: 'all_events_dismissed',
          isLate: false,
        },
      ]);
      const [lateLine] = history.open;
      const lateSheet = await sheet(lateLine?.number ?? 0);
      expect(lateSheet.caveats.map(({ kind }) => kind)).toStrictEqual([
        'effect_direction',
        'late_sheet',
      ]);
      expect(lateSheet.sections[0]?.events).toMatchObject([
        {
          description: LATE_EVENT,
          referenceAt: game.scheduledStartAt - 2 * HOUR_MS,
          detectedStatus: 'detected',
        },
      ]);
    });

    it('[ALE-24] writes every part of the late sheet at its production, after the tip-off, and each event at the instant it was recorded', async () => {
      await seed('late-and-canceled-sheets');

      const game = await gameOn('2026-10-23');
      const lateAt = game.scheduledStartAt + HOUR_MS;
      const { open } = await list(db);
      const lateSheet = await sheet(open[0]?.number ?? 0);
      expect(lateSheet.sections).toMatchObject([
        { addedAt: lateAt, frozenAt: lateAt, profile: { computedAt: lateAt } },
      ]);
      expect(lateSheet.sections[0]?.events).toMatchObject([{ addedAt: lateAt }]);
      expect(lateSheet.expectedGames.map(({ recordedAt }) => recordedAt)).toStrictEqual([lateAt]);
      expect(lateSheet.caveats.map(({ computedAt }) => computedAt)).toStrictEqual([lateAt, lateAt]);
      await expect(
        db
          .select({ createdAt: events.createdAt })
          .from(events)
          .where(inArray(events.description, [LATE_EVENT, CANCELED_EVENT]))
          .orderBy(asc(events.id)),
      ).resolves.toStrictEqual([
        { createdAt: new Date(lateAt) },
        { createdAt: new Date(game.scheduledStartAt - DAY_MS) },
      ]);
    });

    it('[ALE-22] [ALE-26] loads the canceled sheet with its one event, dismissed', async () => {
      await seed('late-and-canceled-sheets');

      const game = await gameOn('2026-10-23');
      const { canceled } = await list(db);
      const [canceledLine] = canceled;
      const canceledSheet = await sheet(canceledLine?.number ?? 0);
      expect(canceledSheet.caveats.map(({ kind }) => kind)).toStrictEqual(['effect_direction']);
      expect(canceledSheet.sections[0]?.events).toMatchObject([
        {
          description: CANCELED_EVENT,
          referenceAt: game.scheduledStartAt - DAY_MS,
          detectedStatus: 'dismissed',
          dismissalReason: 'not_an_event',
          dismissedAt: game.scheduledStartAt - DAY_MS + HOUR_MS,
        },
      ]);
    });

    it('combines its sheets in any order and leaves each as it is once applied', async () => {
      await seed(...SHEETS);
      clock.advance(HOUR_MS);
      await seed(...SHEETS.toReversed(), ...SHEETS);

      const { open, closed, canceled } = await list(db);
      expect([open.length, closed.length, canceled.length]).toStrictEqual([3, 1, 1]);
      const openNow = await openSheets(db);
      expect(openNow.map(({ number }) => number).toSorted(byNumber)).toStrictEqual(
        open.map(({ number }) => number).toSorted(byNumber),
      );
      await expect(db.$count(alertSheets)).resolves.toBe(SHEETS.length + 1);
      await expect(messages(db)).resolves.toHaveLength(1);
      await expect(db.$count(games, eq(games.sourceGameRef, 'world-tonight'))).resolves.toBe(1);
    });

    it('[TEL-29] [TEL-32] loads the link linked to an invented private chat', async () => {
      await seed('telegram-linked');

      await expect(linkStatus(db)).resolves.toStrictEqual({
        status: 'linked',
        since: AT,
        codeExpiresAt: null,
        lastSuccessfulSendAt: null,
      });
      await expect(
        db
          .select({ chatId: telegramLinks.chatId, linkedAt: telegramLinks.linkedAt })
          .from(telegramLinks),
      ).resolves.toStrictEqual([{ chatId: LINKED_CHAT_ID, linkedAt: new Date(AT) }]);
    });

    it('[TEL-29] [TEL-32] loads the link awaiting the confirmation of a code valid 15 minutes, renewed at each seed', async () => {
      await seed('telegram-awaiting-confirmation');

      await expect(linkStatus(db)).resolves.toStrictEqual({
        status: 'awaiting_confirmation',
        codeExpiresAt: AT + CODE_VALIDITY_MS,
        lastSuccessfulSendAt: null,
      });
      clock.advance(HOUR_MS);
      await seed('telegram-awaiting-confirmation');

      const renewed = AT + HOUR_MS + CODE_VALIDITY_MS;
      await expect(linkStatus(db)).resolves.toStrictEqual({
        status: 'awaiting_confirmation',
        codeExpiresAt: renewed,
        lastSuccessfulSendAt: null,
      });
      await expect(
        db
          .select({
            code: telegramLinkCodes.codeSha256,
            createdAt: telegramLinkCodes.createdAt,
            expiresAt: telegramLinkCodes.expiresAt,
            usedAt: telegramLinkCodes.usedAt,
          })
          .from(telegramLinkCodes),
      ).resolves.toStrictEqual([
        {
          code: new Uint8Array(createHash('sha256').update(LINK_CODE).digest()),
          createdAt: new Date(AT + HOUR_MS),
          expiresAt: new Date(renewed),
          usedAt: null,
        },
      ]);
    });

    it('[TEL-29] [TEL-32] writes each state of the link over the one row, a new version of it each time', async () => {
      await seed('telegram-awaiting-confirmation');
      clock.advance(HOUR_MS);
      await seed('telegram-linked');

      await expect(linkStatus(db)).resolves.toStrictEqual({
        status: 'linked',
        since: AT + HOUR_MS,
        codeExpiresAt: null,
        lastSuccessfulSendAt: null,
      });
      clock.advance(HOUR_MS);
      await seed('telegram-not-linked');

      await expect(linkStatus(db)).resolves.toStrictEqual({
        status: 'not_linked',
        lastSuccessfulSendAt: null,
      });
      await expect(
        db
          .select({
            id: telegramLinks.id,
            status: telegramLinks.status,
            statusChangedAt: telegramLinks.statusChangedAt,
            chatId: telegramLinks.chatId,
            linkedAt: telegramLinks.linkedAt,
            rowVersion: telegramLinks.rowVersion,
          })
          .from(telegramLinks)
          .orderBy(asc(telegramLinks.id)),
      ).resolves.toStrictEqual([
        {
          id: 1,
          status: 'not_linked',
          statusChangedAt: new Date(AT + 2 * HOUR_MS),
          chatId: null,
          linkedAt: null,
          rowVersion: 3,
        },
      ]);
    });
  },
);
