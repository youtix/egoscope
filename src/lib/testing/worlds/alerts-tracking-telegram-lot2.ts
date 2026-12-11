// The world of alerts, tracking and Telegram, Lot 2 (module map, testing): the profiled
// player's alert sheets, open before tonight's game, below the case threshold of a type that
// his backtest does not cover, closed with its outcome, late and canceled, and the Telegram
// link in each of its three states. Its validation table and tonight's game sit in the
// -validation file.
import { createHash } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';

import { events, eventTypes, telegramLinkCodes, telegramLinks } from '@/lib/db';
import { now, toEpochMs } from '@/lib/time';

import {
  insertAlertSheet,
  insertExpectedGame,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
} from '../factories/alerts';
import { insertDetectedEvent } from '../factories/events';
import {
  insertMessageEvent,
  insertMessageFact,
  insertNotificationMessage,
} from '../factories/notifications';
import { insertEventType, MEDIA_STORM } from '../factories/taxonomy';
import { firstRow } from '../rows';
import {
  finalTeamGames,
  insertMeasuredTrackedCase,
  scheduleTonight,
  testingSetPlan,
} from './alerts-tracking-telegram-lot2-validation';

import type { EventRow } from '../factories/events';
import type { Scenario, World } from '../scenarios';
import type { WorldBase } from './statistics-sensitivity-lot1';
import type {
  alertSheetCaveats,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  Database,
} from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// The season of the league whose games the profiled player's team 1 plays, which a sheet expects.
const CURRENT_SEASON = '2026-27';
// The type that the profiled player's backtest does not cover: a seeded proposal, validated.
const PLAYER_CONFLICT = 'player-conflict';
// The invented private chat of the link and of the alert sent to it, never the smoke
// journey's 9100001, and the message's identifier in that chat.
const LINKED_CHAT_ID = 700_000_101;
const ALERT_MESSAGE_ID = 101;
const ALERT_TEXT = 'New alert sheet: a media storm before tonight’s game.';
// The code of a pending link, 43 base64url characters, valid 15 minutes from its issue
// (`notifications.linkCodeValidityMinutes`, TEL-29).
const LINK_CODE = 'World-Awaiting-Link-Code-000000000000000000';
const CODE_VALIDITY_MS = 900_000;
// A profile frozen below the default case threshold of five: two tracked cases, none
// historical, an inconclusive verdict of low confidence (SEN-46, ALE-14, ALE-16).
const BELOW_THRESHOLD = {
  validCount: 2,
  historicalCount: 0,
  trackedCount: 2,
  excludedCount: 0,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'low',
} as const;
// The description of each sheet's detected event, which marks its scenario as applied.
const DESCRIPTIONS = {
  open: 'Every outlet covered the player after a heated press conference.',
  belowThreshold: 'The player and an opponent shouted at each other after the final whistle.',
  closed: 'Every outlet covered the player after his comments on the coach.',
  late: 'Every outlet covered the player on the morning of the game.',
  canceled: 'One outlet reported a rumor about the player that nobody confirmed.',
} as const;

/** A detected event of the player, public and recorded at `at` unless `overrides` says otherwise. */
async function detectedAt(
  db: Database,
  playerId: string,
  { at, ...overrides }: Partial<typeof events.$inferInsert> & Readonly<{ at: EpochMs }>,
): Promise<EventRow> {
  const instant = new Date(at);
  return insertDetectedEvent(db, {
    playerId,
    overrides: { referenceAt: instant, createdAt: instant, ...overrides },
  });
}

/** What `writeSheet` writes: a sheet produced at `at` on `event`, which expects `gameId`. */
type SheetPlan = Readonly<{
  event: EventRow;
  eventTypeId?: string;
  at: EpochMs;
  gameId: number | null;
  sheet?: Partial<typeof alertSheets.$inferInsert>;
  section?: Partial<typeof alertSheetSections.$inferInsert>;
  snapshot?: Partial<typeof alertSheetSnapshots.$inferInsert>;
  caveats?: readonly Partial<typeof alertSheetCaveats.$inferInsert>[];
}>;

/**
 * Writes a sheet of the event's player produced at `at` (ALE-01, ALE-05, ALE-15, ALE-16): its
 * initial section of the event's type with its profile frozen then, the event on it, its live
 * expected game, and its caveats, the direction of the effect first, which is always there.
 */
async function writeSheet(db: Database, plan: SheetPlan) {
  const { event } = plan;
  const at = new Date(plan.at);
  const sheet = await insertAlertSheet(db, {
    playerId: event.playerId,
    overrides: { producedAt: at, ...plan.sheet },
  });
  const section = await insertSheetSection(db, {
    alertSheetId: sheet.id,
    overrides: {
      eventTypeId: plan.eventTypeId ?? MEDIA_STORM,
      addedAt: at,
      frozenAt: at,
      ...plan.section,
    },
  });
  await insertSheetSnapshot(db, {
    owner: { sectionId: section.id },
    overrides: { computedAt: at, ...plan.snapshot },
  });
  const sheetEvent = await insertSheetEvent(db, {
    sectionId: section.id,
    playerEventId: event.id,
    overrides: { addedAt: at },
  });
  await insertExpectedGame(db, {
    alertSheetId: sheet.id,
    gameId: plan.gameId,
    overrides: { recordedAt: at },
  });
  for (const caveat of [{ kind: 'effect_direction' } as const, ...(plan.caveats ?? [])]) {
    await insertSheetCaveat(db, {
      alertSheetId: sheet.id,
      overrides: { computedAt: at, ...caveat },
    });
  }
  return { sheet, sheetEvent };
}

/**
 * An open sheet produced now on a media storm of two hours ago (ALE-01, ALE-15, ALE-16,
 * TEL-06): it expects tonight's game, with a known context of high stakes, and its alert was
 * sent now to the linked chat.
 */
async function openAlertSheet(db: Database, playerId: string) {
  const at = now();
  const event = await detectedAt(db, playerId, {
    at: toEpochMs(at - 2 * HOUR_MS),
    description: DESCRIPTIONS.open,
  });
  const gameId = await scheduleTonight(db);
  const written = await writeSheet(db, {
    event,
    at,
    gameId,
    caveats: [{ kind: 'known_context', knownContextReasons: ['high_stakes'] }],
  });
  const sentAt = new Date(at);
  const alert = await insertNotificationMessage(db, {
    overrides: {
      kind: 'alert',
      status: 'sent',
      playerId,
      createdAt: sentAt,
      sentAt,
      text: ALERT_TEXT,
      chatId: LINKED_CHAT_ID,
      telegramMessageId: ALERT_MESSAGE_ID,
    },
  });
  await insertMessageFact(db, { message: alert, overrides: { alertSheetId: written.sheet.id } });
  await insertMessageEvent(db, { messageId: alert.id, playerEventId: event.id });
  return { ...written, gameId, alert };
}

/**
 * An open sheet produced now on a conflict between players, a type that the player's backtest
 * does not cover, validated from its seeded proposal (ALE-14, ALE-16, SEN-46): its profile
 * frozen below the case threshold, its game unknown, with the small-sample and the
 * not-covered caveats.
 */
async function belowThresholdAndNotCovered(db: Database, playerId: string) {
  const seeded = firstRow(
    await db.select().from(eventTypes).where(eq(eventTypes.id, PLAYER_CONFLICT)),
    'the seeded conflict between players',
  );
  await insertEventType(db, { ...seeded, status: 'validated', currentVersionNumber: undefined });
  const of = { eventTypeId: PLAYER_CONFLICT, sheetEventTypeId: PLAYER_CONFLICT };
  const event = await detectedAt(db, playerId, {
    at: now(),
    ...of,
    description: DESCRIPTIONS.belowThreshold,
  });
  return writeSheet(db, {
    event,
    eventTypeId: PLAYER_CONFLICT,
    at: now(),
    gameId: null,
    section: { typeNotCovered: true },
    snapshot: BELOW_THRESHOLD,
    caveats: [{ kind: 'small_sample' }, { kind: 'type_not_covered', eventTypeId: PLAYER_CONFLICT }],
  });
}

/**
 * A closed sheet with its outcome (ALE-22, ALE-27, SUI-22): produced an hour after a media
 * storm detected the day before the first final game of team 1 in 2026-27, at which its
 * tracked case was measured and confirmed its frozen forecast; the outcome recorded the day
 * after that game.
 */
async function closedSheetWithOutcome(db: Database, playerId: string) {
  const game = firstRow(await finalTeamGames(db, CURRENT_SEASON, '1'), 'a final game of team 1');
  const plan = { ...testingSetPlan(playerId, game), event: { description: DESCRIPTIONS.closed } };
  const { tracked, event } = await insertMeasuredTrackedCase(db, plan);
  const written = await writeSheet(db, {
    event,
    at: toEpochMs(plan.createdAt + HOUR_MS),
    gameId: game.id,
    sheet: { status: 'closed' },
  });
  const outcome = await insertSheetOutcome(db, {
    sheetEventId: written.sheetEvent.id,
    overrides: { recordedAt: new Date(game.startAt + DAY_MS) },
  });
  return { ...written, tracked, outcome };
}

/**
 * A late sheet and a canceled one, both expecting the second final game of team 1 in 2026-27
 * (ALE-16, ALE-26, ALE-31): the late one produced an hour after its tip-off on a media storm
 * public two hours before it, with the late-sheet caveat; the canceled one produced the day
 * before, on a media storm dismissed an hour later as no event.
 */
async function lateAndCanceledSheets(db: Database, playerId: string) {
  const teamGames = await finalTeamGames(db, CURRENT_SEASON, '1');
  const game = firstRow(teamGames.slice(1), 'the second final game of team 1');
  const lateAt = toEpochMs(game.startAt + HOUR_MS);
  const lateEvent = await detectedAt(db, playerId, {
    at: lateAt,
    description: DESCRIPTIONS.late,
    referenceAt: new Date(game.startAt - 2 * HOUR_MS),
  });
  const canceledAt = toEpochMs(game.startAt - DAY_MS);
  const canceledEvent = await detectedAt(db, playerId, {
    at: canceledAt,
    description: DESCRIPTIONS.canceled,
    detectedStatus: 'dismissed',
    dismissalReason: 'not_an_event',
    dismissedAt: new Date(canceledAt + HOUR_MS),
  });
  return {
    late: await writeSheet(db, {
      event: lateEvent,
      at: lateAt,
      gameId: game.id,
      sheet: { isLate: true },
      caveats: [{ kind: 'late_sheet' }],
    }),
    canceled: await writeSheet(db, {
      event: canceledEvent,
      at: canceledAt,
      gameId: game.id,
      sheet: { status: 'canceled', cancellationReason: 'all_events_dismissed' },
    }),
  };
}

/** The state of the link that a scenario writes. */
type LinkState = Pick<typeof telegramLinks.$inferInsert, 'status' | 'chatId' | 'linkedAt'>;

/**
 * Writes the one link row in `state`, changed now, over the row that holds it, a new version
 * of it (TEL-29, TEL-32), so that a state combines with the other scenarios and is written
 * again at each seed.
 */
async function writeLink(db: Database, state: LinkState) {
  const values = { ...state, statusChangedAt: new Date(now()) };
  const rows = await db
    .insert(telegramLinks)
    .values(values)
    .onConflictDoUpdate({
      target: telegramLinks.id,
      set: { ...values, rowVersion: sql`${telegramLinks.rowVersion} + 1` },
    })
    .returning();
  return firstRow(rows, 'the Telegram link written');
}

/** A link awaiting the confirmation of `LINK_CODE`, issued now and valid 15 minutes (TEL-29). */
async function awaitingConfirmation(db: Database) {
  const link = await writeLink(db, {
    status: 'awaiting_confirmation',
    chatId: null,
    linkedAt: null,
  });
  const code = {
    codeSha256: createHash('sha256').update(LINK_CODE).digest(),
    createdAt: new Date(now()),
    expiresAt: new Date(now() + CODE_VALIDITY_MS),
    usedAt: null,
  };
  await db
    .insert(telegramLinkCodes)
    .values(code)
    .onConflictDoUpdate({ target: telegramLinkCodes.codeSha256, set: code });
  return { link, code: LINK_CODE };
}

/**
 * The world of alerts, tracking and Telegram, Lot 2, built on `base`, the profiled player of
 * the testing module (ALE-01, ALE-28, TEL-32): `open-alert-sheet`,
 * `below-threshold-and-not-covered`, `closed-sheet-with-outcome` and
 * `late-and-canceled-sheets`, his sheets, each left as it is once applied, so that scenarios
 * combine; and `telegram-linked`, `telegram-awaiting-confirmation` and `telegram-not-linked`,
 * the one link row written in that state at each seed. The three states cannot coexist, so no
 * journey of the shared Lot 2 server seeds one: the journeys that need one run where they own
 * the installation, and each state is proven by a unit test of its own.
 */
export function alertsTrackingTelegramLot2(base: WorldBase): World {
  const onProfiled =
    (mark: string, write: (db: Database, playerId: string) => Promise<unknown>): Scenario =>
    async (db) => {
      const { player } = await base.profiledPlayer(db);
      const written = await db.$count(events, eq(events.description, mark));
      return written > 0 ? null : write(db, player.id);
    };
  return {
    'open-alert-sheet': onProfiled(DESCRIPTIONS.open, openAlertSheet),
    'below-threshold-and-not-covered': onProfiled(
      DESCRIPTIONS.belowThreshold,
      belowThresholdAndNotCovered,
    ),
    'closed-sheet-with-outcome': onProfiled(DESCRIPTIONS.closed, closedSheetWithOutcome),
    'late-and-canceled-sheets': onProfiled(DESCRIPTIONS.late, lateAndCanceledSheets),
    'telegram-linked': async (db) =>
      writeLink(db, { status: 'linked', chatId: LINKED_CHAT_ID, linkedAt: new Date(now()) }),
    'telegram-awaiting-confirmation': awaitingConfirmation,
    'telegram-not-linked': async (db) =>
      writeLink(db, { status: 'not_linked', chatId: null, linkedAt: null }),
  };
}
