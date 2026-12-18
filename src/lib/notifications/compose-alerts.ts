// The composition of an alert (TEL-11, TEL-23, DSN-35, CL-TEL-13, CL-TEL-14): the sheet as
// `alerts.get` reads it now, its frozen values and its live expected-game entry, and only
// the events that the message's rows hold.

import { get } from '@/lib/alerts';
import { requestsOfPlayer } from '@/lib/backtests';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { err, ok } from '@/lib/result';

import {
  designations,
  factState,
  hasStarted,
  messageGame,
  present,
  typeNames,
} from './compose-reads';

import type { ComposeContext, ComposeOutcome, FactRow } from './compose-reads';
import type {
  AlertSection,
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

/** The game of an expected-game entry, null while it is unknown (ALE-03, ALE-15, C-44). */
export function entryGame(entry: ExpectedGameEntry | undefined): MessageGame | null {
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
export const expectedGameOf = (sheet: AlertSheetDetail): MessageGame | null =>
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
