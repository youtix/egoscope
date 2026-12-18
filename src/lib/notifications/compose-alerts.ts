// The composition of an alert and of an alert update (TEL-11, TEL-12, TEL-23, DSN-35,
// CL-TEL-13, CL-TEL-14, CL-TEL-21): the sheet as `alerts.get` reads it now, its frozen values
// and its live expected-game entry, and only the events that the message's rows hold.

import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { get } from '@/lib/alerts';
import { requestsOfPlayer } from '@/lib/backtests';
import { alertSheetUpdates } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { valueLabel } from '@/lib/wording';

import {
  designations,
  factState,
  hasStarted,
  messageGame,
  messageGameOf,
  present,
  typeNames,
} from './compose-reads';

import type { ComposeContext, ComposeOutcome, FactRow } from './compose-reads';
import type {
  AlertSection,
  AlertUpdateData,
  EventDesignation,
  MessageGame,
  MessageProfile,
  MessageTrend,
} from './templates/data';
import type {
  AlertSheetDetail,
  ExpectedGameEntry,
  SheetSection,
  SheetSnapshot,
} from '@/lib/alerts';

type Sheet = AlertSheetDetail;

// The details of the two update entries that send a message (alert-sheets.md §1.7).
const GAME_CHANGE = z.object({
  fromEntryId: z.number().int(),
  toEntryId: z.number().int(),
  reason: z.enum(['postponed', 'brought_forward', 'canceled', 'player_did_not_play']),
});
const NO_LONGER_APPLIES = z.object({
  eventTypeId: z.string(),
  gameId: z.number().int(),
  reason: z.enum([
    'date_changed',
    'opponent_changed',
    'game_canceled',
    'player_left_team',
    'birthday_corrected',
    'team_history_corrected',
    'mapping_changed',
  ]),
});

/** The game of an expected-game entry, null while it is unknown (ALE-03, ALE-15, C-44). */
function entryGame(entry: ExpectedGameEntry | undefined): MessageGame | null {
  if (entry === undefined) {
    return null;
  }
  const { gameId, scheduledStartAt, opponent } = entry;
  if (gameId === null || scheduledStartAt === null || opponent === null) {
    return null;
  }
  const tipOff = { gameId, scheduledStartAt, isStartTimeTbd: entry.isStartTimeTbd };
  return messageGame(tipOff, opponent.name, entry.isHome);
}

/** The game the sheet expects now: its current entry, never its first one (ALE-23, C-44). */
const expectedGameOf = (sheet: Sheet): MessageGame | null =>
  entryGame(sheet.expectedGames.find((entry) => entry.state === 'current'));

/** A frozen profile as a message writes it, null when one of its values is missing. */
function profileOf(snapshot: SheetSnapshot): MessageProfile | null {
  const { meanGap, rangeLow, rangeHigh, historicalCount, trackedCount } = snapshot;
  if (
    meanGap === null ||
    rangeLow === null ||
    rangeHigh === null ||
    historicalCount === null ||
    trackedCount === null
  ) {
    return null;
  }
  return {
    meanGap,
    rangeLow,
    rangeHigh,
    validCount: snapshot.validCount,
    historicalCount,
    trackedCount,
    verdictLevel: snapshot.verdictLevel,
    direction: snapshot.verdictDirection,
    profileConfidence: snapshot.profileConfidence,
  };
}

/** A type's frozen trend as a message writes it, null when one of its values is missing (SEN-31). */
function trendOf(snapshot: SheetSnapshot | null): MessageTrend | null {
  if (snapshot === null) {
    return null;
  }
  const { meanGap, rangeLow, rangeHigh, playerCount } = snapshot;
  if (meanGap === null || rangeLow === null || rangeHigh === null || playerCount === null) {
    return null;
  }
  return {
    meanGap,
    rangeLow,
    rangeHigh,
    validCount: snapshot.validCount,
    playerCount,
    verdictLevel: snapshot.verdictLevel,
    direction: snapshot.verdictDirection,
    profileConfidence: snapshot.profileConfidence,
  };
}

/**
 * A section's values: its frozen profile when it reaches its case threshold with every value
 * set, else the SEN-31 label with the type's trend (TEL-11, SEN-31, ALE-12, ALE-14).
 */
function sectionValues(section: SheetSection, minValidCases: number): AlertSection['values'] {
  const snapshot = section.profile;
  const threshold = snapshot?.validCaseThreshold ?? minValidCases;
  const profile = snapshot === null ? null : profileOf(snapshot);
  if (profile !== null && profile.validCount >= threshold) {
    return { kind: 'profile', profile };
  }
  const validCount = snapshot?.validCount ?? 0;
  return { kind: 'below_threshold', validCount, threshold, trend: trendOf(section.trend) };
}

/** The events of the sheet that the message's rows hold and that are not dismissed, in sheet order. */
async function alertEvents(
  context: ComposeContext,
  sheet: Sheet,
): Promise<readonly EventDesignation[]> {
  const named = new Set(context.eventIds);
  const ids = sheet.sections
    .flatMap((section) => section.events)
    .filter((event) => named.has(event.eventId) && event.detectedStatus !== 'dismissed')
    .map((event) => event.eventId);
  const designated = await designations(context.db, ids);
  return ids.flatMap((id) => designated.get(id) ?? []);
}

/** Whether the player has a request still to do, which an uncovered type points to (ALE-14, BKT-07). */
async function hasRequestToDo(context: ComposeContext, playerId: string): Promise<boolean> {
  const requests = await requestsOfPlayer(context.db, playerId);
  return requests.some((request) => request.status === 'to_do');
}

/**
 * The alert of a sheet (TEL-11, TEL-21, CL-TEL-13, CL-TEL-14, DSN-35): its frozen sections,
 * the events of the message's rows, its current expected game, its caveats and marks; at most
 * `notifications.maxDetailedFacts` events and as many sections, the others counted. A sheet
 * whose profile values are not in yet is not composed (`profile_pending`). The fact holds
 * while the sheet is not canceled (TEL-23).
 */
export async function composeAlert(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const read = await get(context.db, present(fact.alertSheetId, 'sheet'));
  const sheet = present(read.ok ? read.value : null, 'sheet');
  if (sheet.sections.some((section) => section.profileState === 'pending')) {
    return err('profile_pending');
  }
  const max = await getParam(context.db, 'notifications.maxDetailedFacts');
  const minValidCases = await getParam(context.db, 'sensitivity.minValidCases');
  const names = await typeNames(
    context.db,
    sheet.sections.map((section) => section.eventTypeId),
  );
  const sections = sheet.sections.map((section) => ({
    typeName: names.get(section.eventTypeId) ?? null,
    values: sectionValues(section, minValidCases),
  }));
  const events = await alertEvents(context, sheet);
  const isTypeNotCovered = sheet.sections.some((section) => section.typeNotCovered);
  const expectedGame = expectedGameOf(sheet);
  const hasGameStarted = hasStarted(expectedGame?.scheduledStartAt, context.now);
  const sheetUrl = context.url(paths.alertSheet(sheet.number));
  return ok({
    data: {
      kind: 'alert',
      sheetNumber: sheet.number,
      playerName: sheet.player.displayName,
      events: events.slice(0, max),
      sections: sections.slice(0, max),
      moreCount: Math.max(0, events.length - max) + Math.max(0, sections.length - max),
      expectedGame,
      caveatKinds: [...new Set(sheet.caveats.map((caveat) => caveat.kind))],
      isLate: sheet.isLate,
      isUrgent: context.message.isUrgent,
      typeNotCovered: isTypeNotCovered,
      complementaryRequest: isTypeNotCovered && (await hasRequestToDo(context, sheet.player.id)),
      sheetUrl,
    },
    url: sheetUrl,
    facts: [factState(fact, sheet.status !== 'canceled', hasGameStarted)],
  });
}

/** The change an update entry records, as its message says it (TEL-12, CL-TEL-21). */
async function changeOf(
  context: ComposeContext,
  sheet: Sheet,
  update: Sheet['updates'][number],
): Promise<AlertUpdateData['change']> {
  if (update.kind === 'expected_game_changed') {
    const detail = GAME_CHANGE.parse(update.detail);
    const entry = (id: number) => sheet.expectedGames.find((candidate) => candidate.id === id);
    return {
      kind: 'expected_game_changed',
      previousGame: entryGame(entry(detail.fromEntryId)),
      reason: detail.reason,
      expectedGame: entryGame(entry(detail.toEntryId)),
    };
  }
  if (update.kind === 'event_no_longer_applies') {
    const detail = NO_LONGER_APPLIES.parse(update.detail);
    const names = await typeNames(context.db, [detail.eventTypeId]);
    return {
      kind: 'event_no_longer_applies',
      typeName: names.get(detail.eventTypeId) ?? null,
      game: await messageGameOf(context.db, detail.gameId, sheet.player.id),
      reason: valueLabel('DerivationDropReason', detail.reason),
    };
  }
  const eventId = update.kind === 'event_added' ? update.playerEventId : null;
  const named =
    eventId !== null && context.eventIds.includes(eventId)
      ? await designations(context.db, [eventId])
      : new Map<number, EventDesignation>();
  const event = eventId === null ? undefined : named.get(eventId);
  if (event === undefined) {
    throw new Error(`The update ${String(update.id)} names no event of its message to send.`);
  }
  return { kind: 'new_event', event };
}

/** Whether the event an update adds is dismissed now, which makes its message moot (TEL-23). */
function isAddedEventDismissed(sheet: Sheet, update: Sheet['updates'][number]): boolean {
  return sheet.sections.some((section) =>
    section.events.some(
      (event) => event.eventId === update.playerEventId && event.detectedStatus === 'dismissed',
    ),
  );
}

/**
 * The update of a sheet (TEL-12, CL-TEL-21): a new event, a change of expected game with its
 * reason, or a calendar-derived event that no longer applies, with the sheet's status now.
 * The fact holds while the sheet is not canceled and the event it adds is not dismissed (TEL-23).
 */
export async function composeAlertUpdate(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const updateId = present(fact.alertSheetUpdateId, 'sheet update');
  const [row] = await context.db
    .select({ sheetId: alertSheetUpdates.alertSheetId })
    .from(alertSheetUpdates)
    .where(eq(alertSheetUpdates.id, updateId));
  const read = await get(context.db, present(row, 'sheet update').sheetId);
  const sheet = present(read.ok ? read.value : null, 'sheet');
  const update = present(
    sheet.updates.find((entry) => entry.id === updateId),
    'sheet update',
  );
  const expectedGame = expectedGameOf(sheet);
  const doesHold = sheet.status !== 'canceled' && !isAddedEventDismissed(sheet, update);
  const hasGameStarted = hasStarted(expectedGame?.scheduledStartAt, context.now);
  const sheetUrl = context.url(paths.alertSheet(sheet.number));
  return ok({
    data: {
      kind: 'alert_update',
      sheetNumber: sheet.number,
      playerName: sheet.player.displayName,
      change: await changeOf(context, sheet, update),
      sheetStatus: sheet.status,
      isUrgent: context.message.isUrgent,
      sheetUrl,
    },
    url: sheetUrl,
    facts: [factState(fact, doesHold, hasGameStarted)],
  });
}
