import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';
import { now } from '@/lib/time';

import {
  insertAlertSheet,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
} from '../factories/alerts';
import { insertArticle, insertPressSource } from '../factories/collection';
import {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
} from '../factories/detection';
import { insertDetectedEvent } from '../factories/events';
import {
  insertMessageEvent,
  insertMessageFact,
  insertNotificationMessage,
} from '../factories/notifications';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { insertAwaitingCase, insertTrackedCase } from '../factories/tracking';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownLot2EventEverywhere` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnLot2EventEverywhere = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  otherPlayer: Readonly<{ id: string; name: string; status: 'paused' }>;
  event: Readonly<{ id: number; description: string }>;
  otherEvent: Readonly<{ id: number; description: string }>;
  firstArticle: Readonly<{ id: number; title: string }>;
  sharedArticle: Readonly<{ id: number; title: string }>;
  alertSheet: Readonly<{ id: number }>;
  trackedCase: Readonly<{ id: number; caseId: number }>;
  oldMessage: Readonly<{ id: number; telegramMessageId: number }>;
  recentMessage: Readonly<{ id: number; telegramMessageId: number }>;
}>;

// How long before the clock of the seed the two sent messages were sent: the first more
// than 48 hours before, which Telegram no longer lets the app delete (CL-TEL-09), the
// second an hour before, which it does.
const HOUR_MS = 3_600_000;
const OLD_MESSAGE_AGE_HOURS = 72;
const OLD_MESSAGE_AGE_MS = OLD_MESSAGE_AGE_HOURS * HOUR_MS;
const RECENT_MESSAGE_AGE_MS = HOUR_MS;
// The invented private chat of the factory's link, which the two messages were sent to.
const CHAT_ID = 700_000_001;
// A detection confidence above the default threshold of 70 (DET-24).
const CONFIDENT = 88;
// The provenance of a classification, as `<ProviderName>/<model identifier>` (decision A-8).
const MODEL_ID = 'workersAi/invented-model-small';
// The invented outlet of the instance's own press source.
const OUTLET = 'Lakeshore Dispatch Sports';

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Dorian Vale ${key}`;

/** The name of the other player of the instance `key`, an invented one. */
const otherPlayerName = (key: InstanceKey): string => `Marek Quill ${key}`;

/** The Telegram identifier of the first message of the instance `key`: its own, the second being the next. */
const telegramIdOf = (key: InstanceKey): number => Number.parseInt(key, 16);

/** The title of an article of the instance `key`, which only the instance's own articles carry. */
const titleOf = (key: InstanceKey, which: string): string =>
  `Harbor City guard in the news, ${which} report, instance ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/** The event of a player that an article is attached to. */
type Attachment = Readonly<{ playerId: string; eventId: number }>;

/**
 * An article of `source` titled for the instance, attached to each event of `attachments`
 * by a fact of its own: a part of the article for the player, its classification result by
 * the model, and the attachment (COL-25, DET-27).
 */
async function writeArticle(
  db: Database,
  { sourceId, title }: Readonly<{ sourceId: number; title: string }>,
  attachments: readonly Attachment[],
): Promise<Readonly<{ id: number; title: string }>> {
  const article = await insertArticle(db, {
    pressSourceId: sourceId,
    overrides: {
      title,
      titleKey: title.toLowerCase(),
      outletName: OUTLET,
      processingStatus: 'attached',
    },
  });
  for (const { playerId, eventId } of attachments) {
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId,
      overrides: { status: 'classified', queueEntryKind: null, queuedAt: null },
    });
    const result = await insertClassificationResult(db, {
      articlePartId: part.id,
      overrides: { modelId: MODEL_ID },
    });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { outcome: 'attached', notRelevantReason: null, detectionConfidence: CONFIDENT },
    });
    await insertArticleAttachment(db, {
      articleId: article.id,
      playerEventId: eventId,
      classificationFactId: fact.id,
    });
  }
  return { id: article.id, title };
}

/** The sheet of the event, its section, the profile frozen on it, the event and the update that recorded it (ALE-05, ALE-08, ALE-20). */
async function writeAlertSheet(db: Database, playerId: string, eventId: number) {
  const sheet = await insertAlertSheet(db, { playerId });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
  await insertSheetEvent(db, { sectionId: section.id, playerEventId: eventId });
  const update = await insertSheetUpdate(db, {
    alertSheetId: sheet.id,
    overrides: { playerEventId: eventId, alertSheetSectionId: section.id },
  });
  return { sheet, update };
}

/** The two sent messages of the event: the alert, sent 72 hours before the clock, and the alert update, an hour before (TEL-04, TEL-06). */
async function writeMessages(
  db: Database,
  key: InstanceKey,
  about: Readonly<{ playerId: string; eventId: number; sheetId: number; updateId: number }>,
) {
  const sent = async (kind: 'alert' | 'alert_update', age: number, telegramMessageId: number) =>
    insertNotificationMessage(db, {
      overrides: {
        kind,
        status: 'sent',
        playerId: about.playerId,
        createdAt: new Date(now() - age),
        sentAt: new Date(now() - age),
        text: `A sensitive event of ${playerName(key)} is on its alert sheet.`,
        chatId: CHAT_ID,
        telegramMessageId,
      },
    });
  const old = await sent('alert', OLD_MESSAGE_AGE_MS, telegramIdOf(key));
  const recent = await sent('alert_update', RECENT_MESSAGE_AGE_MS, telegramIdOf(key) + 1);
  await insertMessageFact(db, { message: old, overrides: { alertSheetId: about.sheetId } });
  await insertMessageFact(db, {
    message: recent,
    overrides: { alertSheetUpdateId: about.updateId },
  });
  await insertMessageEvent(db, { messageId: old.id, playerEventId: about.eventId });
  await insertMessageEvent(db, { messageId: recent.id, playerEventId: about.eventId });
  return { old, recent };
}

/** The two paused players, the event of the first with its case of origin tracked and that case's tracked case, and the event of the second (TRV-76). */
async function writePlayersAndEvents(db: Database, key: InstanceKey) {
  await insertEventType(db);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const otherPlayer = await insertUnmappedPlayer(db, {
    displayName: otherPlayerName(key),
    status: 'paused',
  });
  const createdAt = new Date(now());
  const tracked = await insertAwaitingCase(db, { playerId: player.id });
  const event = await insertDetectedEvent(db, {
    playerId: player.id,
    overrides: {
      description: `Every outlet covered ${player.displayName}.`,
      detectionConfidence: CONFIDENT,
      caseId: tracked.id,
      referenceAt: tracked.referenceInstantAt,
      createdAt,
    },
  });
  const otherEvent = await insertDetectedEvent(db, {
    playerId: otherPlayer.id,
    overrides: {
      description: `Several outlets covered ${otherPlayer.displayName}.`,
      detectionConfidence: CONFIDENT,
      createdAt,
    },
  });
  const trackedCase = await insertTrackedCase(db, { caseId: tracked.id });
  return { player, otherPlayer, tracked, trackedCase, event, otherEvent };
}

/**
 * Writes the instance `key`: a detected event of the paused player `Dorian Vale <key>` that
 * every Lot 2 module holds rows of, and a detected event of the paused player `Marek
 * Quill <key>`. The event is in the notifications (two sent messages that name it, one of
 * the alert sent 72 hours before the clock and one of an alert update an hour before), the
 * alerts (its sheet, section, sheet event and update), the tracking (its case of origin
 * tracked and that case's tracked case), the detection (the two articles' parts, their
 * classification results and facts, and their attachments) and the collection (the two
 * articles of a source of the instance's own, the second also attached to the event of the
 * other player, through a part of his own). The instance writes no link of the Telegram
 * chat, which is one row for the whole installation, and the Telegram fake holds none of the
 * messages, which the app did not send through it: a deletion of either answers `not_found`,
 * which counts as deleted (CL-TEL-09), so that the old message gives the withdrawal preview
 * its count and the cascade tests their rows, while a refusal seen end to end is arranged by
 * the journey itself. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnLot2EventEverywhere> {
  const base = await writePlayersAndEvents(db, key);
  const { player, otherPlayer, event, otherEvent, tracked } = base;
  const source = await insertPressSource(db, { overrides: { outletName: OUTLET } });
  const mine: Attachment = { playerId: player.id, eventId: event.id };
  const theirs: Attachment = { playerId: otherPlayer.id, eventId: otherEvent.id };
  const first = { sourceId: source.id, title: titleOf(key, 'first') };
  const shared = { sourceId: source.id, title: titleOf(key, 'shared') };
  const firstArticle = await writeArticle(db, first, [mine]);
  const sharedArticle = await writeArticle(db, shared, [mine, theirs]);
  const { sheet, update } = await writeAlertSheet(db, player.id, event.id);
  const sentTo = { playerId: player.id, eventId: event.id, sheetId: sheet.id, updateId: update.id };
  const { old, recent } = await writeMessages(db, key, sentTo);
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    otherPlayer: { id: otherPlayer.id, name: otherPlayer.displayName, status: 'paused' },
    event: { id: event.id, description: event.description },
    otherEvent: { id: otherEvent.id, description: otherEvent.description },
    firstArticle,
    sharedArticle,
    alertSheet: { id: sheet.id },
    trackedCase: { id: base.trackedCase.id, caseId: tracked.id },
    oldMessage: { id: old.id, telegramMessageId: telegramIdOf(key) },
    recentMessage: { id: recent.id, telegramMessageId: telegramIdOf(key) + 1 },
  };
}

/**
 * A per-caller scenario (TRV-76, DSN-10, DSN-18, TEL-38): a detected event of a paused
 * player that every Lot 2 module holds rows of, which a journey withdraws and a cascade
 * test erases without touching any other journey or device, and the event of another
 * player that one of its articles is also attached to, which the withdrawal must leave
 * standing. Both players are paused, so that an instance takes no place under
 * `players.maxActive`.
 */
export const ownLot2EventEverywhere: InstanceScenario<OwnLot2EventEverywhere> = {
  exists: isWritten,
  write,
};
