// The composition of an alert update (TEL-12, TEL-23, DSN-35, CL-TEL-21): the update entry
// of the sheet as `alerts.get` reads it now, its expected-game entries, and the event that
// the message's rows hold.

import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { get } from '@/lib/alerts';
import { alertSheetUpdates } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { ok } from '@/lib/result';
import { valueLabel } from '@/lib/wording';

import { entryGame, expectedGameOf } from './compose-alerts';
import {
  designations,
  factState,
  hasStarted,
  messageGameOf,
  present,
  typeNames,
} from './compose-reads';

import type { ComposeContext, ComposeOutcome, FactRow } from './compose-reads';
import type { AlertUpdateData } from './templates/data';
import type { AlertSheetDetail } from '@/lib/alerts';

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
  // an added event, the only other entry that sends a message: the event of its entry, which
  // the message's rows hold too, since a merge repoints both (alert-sheets §1.9,
  // notifications domain model §1.5, §1.8)
  const eventId = present(update.playerEventId, 'added event');
  const named = await designations(context.db, [eventId]);
  return { kind: 'new_event', event: present(named.get(eventId), 'added event') };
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
