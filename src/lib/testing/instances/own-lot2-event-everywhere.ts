import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';
import { now } from '@/lib/time';

import {
  insertAlertSheet,
  insertExpectedGame,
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

// When each row was written, as its age before the clock of the seed: both players were
// followed, then the source was registered, then its first read collected the first article, from which the event, its
// case, its sheet and the sheet's first entries date; the alert of the sheet was sent an
// hour later, more than 48 hours before the clock, which Telegram no longer lets the app
// delete (CL-TEL-09); the source's last read collected the second article, which the
// event of the other player is made from and which the update of the sheet adds to the
// first event; the owner withdrew the source; the alert update, which reports that update,
// was sent an hour before the clock, which Telegram still lets the app delete.
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOUR_MS = MS_PER_MINUTE * MINUTES_PER_HOUR;
const PLAYERS_ADDED_AGE_HOURS = 75;
const SOURCE_REGISTERED_AGE_HOURS = 74;
const PRODUCED_AGE_HOURS = 73;
const OLD_MESSAGE_AGE_HOURS = 72;
const SOURCE_ADDED_AGE_HOURS = 2;
const WITHDRAWN_AGE_MINUTES = 90;
const PLAYERS_ADDED_AGE_MS = PLAYERS_ADDED_AGE_HOURS * HOUR_MS;
const SOURCE_REGISTERED_AGE_MS = SOURCE_REGISTERED_AGE_HOURS * HOUR_MS;
const PRODUCED_AGE_MS = PRODUCED_AGE_HOURS * HOUR_MS;
const OLD_MESSAGE_AGE_MS = OLD_MESSAGE_AGE_HOURS * HOUR_MS;
const SOURCE_ADDED_AGE_MS = SOURCE_ADDED_AGE_HOURS * HOUR_MS;
const WITHDRAWN_AGE_MS = WITHDRAWN_AGE_MINUTES * MS_PER_MINUTE;
const RECENT_MESSAGE_AGE_MS = HOUR_MS;
// The invented private chat of the factory's link, which the two messages were sent to.
const CHAT_ID = 700_000_001;
// A detection confidence above the default threshold of 70 (DET-24).
const CONFIDENT = 88;
// The provenance of a classification, as `<ProviderName>/<model identifier>` (decision A-8).
const MODEL_ID = 'workersAi/invented-model-small';
// The invented outlet of the instance's own press source, which the owner withdrew.
const OUTLET = 'Lakeshore Dispatch Sports';

/** The instant `age` milliseconds before the clock of the seed. */
const ago = (age: number): Date => new Date(now() - age);

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Dorian Vale ${key}`;

/** The name of the other player of the instance `key`, an invented one. */
const otherPlayerName = (key: InstanceKey): string => `Marek Quill ${key}`;

/** The Telegram identifier of the first message of the instance `key`: its own, the second being the next. */
const telegramIdOf = (key: InstanceKey): number => Number.parseInt(key, 16);

/** The address of the feed of the instance `key`, which carries the key and which no feed serves. */
const feedUrlOf = (key: InstanceKey): string => `https://feeds.example.test/lakeshore-${key}.xml`;

/** The address of an article of the instance `key`, which carries the key. */
const linkOf = (key: InstanceKey, which: string): string =>
  `https://news.example.test/stories/lakeshore-${key}-${which}`;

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

/** An article of the instance: its source, its title, its address and the age at which the source collected it. */
type ArticleSpec = Readonly<{ sourceId: number; title: string; link: string; age: number }>;

/**
 * An article of `source` titled for the instance, collected `age` before the clock and
 * attached to each event of `attachments` by a fact of its own: a part of the article for
 * the player, its classification result by the model, and the attachment, all made when
 * the article was collected (COL-25, DET-27).
 */
async function writeArticle(
  db: Database,
  { sourceId, title, link, age }: ArticleSpec,
  attachments: readonly Attachment[],
): Promise<Readonly<{ id: number; title: string }>> {
  const at = ago(age);
  const article = await insertArticle(db, {
    pressSourceId: sourceId,
    overrides: {
      title,
      titleKey: title.toLowerCase(),
      link,
      outletName: OUTLET,
      retainedPublishedAt: at,
      firstCollectedAt: at,
      processingStatus: 'attached',
    },
  });
  for (const { playerId, eventId } of attachments) {
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId,
      overrides: {
        recognizedAt: at,
        status: 'classified',
        queueEntryKind: null,
        queuedAt: null,
      },
    });
    const result = await insertClassificationResult(db, {
      articlePartId: part.id,
      overrides: { modelId: MODEL_ID, classifiedAt: at },
    });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { outcome: 'attached', notRelevantReason: null, detectionConfidence: CONFIDENT },
    });
    await insertArticleAttachment(db, {
      articleId: article.id,
      playerEventId: eventId,
      classificationFactId: fact.id,
      overrides: { attachedAt: at },
    });
  }
  return { id: article.id, title };
}

/**
 * The sheet of the event, as the detection pass that recorded it opened it: the initial
 * section, the profile frozen on it, the event and the entry of its expected game, an
 * unknown one, all produced 73 hours before the clock (ALE-05, ALE-08, ALE-15, ALE-20).
 */
async function writeAlertSheet(db: Database, playerId: string, eventId: number) {
  const producedAt = ago(PRODUCED_AGE_MS);
  const sheet = await insertAlertSheet(db, { playerId, overrides: { producedAt } });
  const section = await insertSheetSection(db, {
    alertSheetId: sheet.id,
    overrides: { addedAt: producedAt, frozenAt: producedAt },
  });
  await insertSheetSnapshot(db, {
    owner: { sectionId: section.id },
    overrides: { computedAt: producedAt },
  });
  await insertSheetEvent(db, {
    sectionId: section.id,
    playerEventId: eventId,
    overrides: { addedAt: producedAt },
  });
  await insertExpectedGame(db, {
    alertSheetId: sheet.id,
    gameId: null,
    overrides: { recordedAt: producedAt },
  });
  return { sheet, section };
}

/** The update of the sheet that records the second article as a source of the event, made when that article was collected (ALE-20). */
async function writeSourceAdded(
  db: Database,
  about: Readonly<{ sheetId: number; sectionId: number; eventId: number; articleId: number }>,
) {
  return insertSheetUpdate(db, {
    alertSheetId: about.sheetId,
    overrides: {
      occurredAt: ago(SOURCE_ADDED_AGE_MS),
      kind: 'source_added',
      playerEventId: about.eventId,
      alertSheetSectionId: about.sectionId,
      detail: { articleId: about.articleId },
    },
  });
}

/** The two sent messages of the event: the alert of the sheet, sent 72 hours before the clock, and the alert update, an hour before (TEL-04, TEL-06). */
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
        createdAt: ago(age),
        sentAt: ago(age),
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

/**
 * Writes the paused player `displayName`, followed 75 hours before the clock: as
 * `insertUnmappedPlayer` writes him, but for the date he was added, which falls before
 * everything that follows from him.
 */
async function writePlayer(db: Database, displayName: string) {
  const player = await insertUnmappedPlayer(db, { displayName, status: 'paused' });
  await db
    .update(followedPlayers)
    .set({ addedAt: ago(PLAYERS_ADDED_AGE_MS) })
    .where(eq(followedPlayers.id, player.id));
  return player;
}

/**
 * The two paused players, followed before any article, the event of the first, recorded
 * when its first article was collected, with its case of origin tracked and that case's
 * tracked case, and the event of the second, recorded when the second article was.
 */
async function writePlayersAndEvents(db: Database, key: InstanceKey) {
  await insertEventType(db);
  const player = await writePlayer(db, playerName(key));
  const otherPlayer = await writePlayer(db, otherPlayerName(key));
  const producedAt = ago(PRODUCED_AGE_MS);
  const tracked = await insertAwaitingCase(db, {
    playerId: player.id,
    overrides: { createdAt: producedAt, referenceInstantAt: producedAt, computedAt: producedAt },
  });
  const event = await insertDetectedEvent(db, {
    playerId: player.id,
    overrides: {
      description: `Every outlet covered ${player.displayName}.`,
      detectionConfidence: CONFIDENT,
      caseId: tracked.id,
      referenceAt: producedAt,
      createdAt: producedAt,
    },
  });
  const sourceAddedAt = ago(SOURCE_ADDED_AGE_MS);
  const otherEvent = await insertDetectedEvent(db, {
    playerId: otherPlayer.id,
    overrides: {
      description: `Several outlets covered ${otherPlayer.displayName}.`,
      detectionConfidence: CONFIDENT,
      referenceAt: sourceAddedAt,
      createdAt: sourceAddedAt,
    },
  });
  const trackedCase = await insertTrackedCase(db, { caseId: tracked.id });
  return { player, otherPlayer, tracked, trackedCase, event, otherEvent };
}

/**
 * The press source of the instance, which its articles came from: registered 74 hours
 * before the clock, read successfully when each article was collected, and withdrawn
 * 90 minutes before the clock, so that no collection reads it, which no feed serves, and
 * the sources list leaves it out. Its feed address carries the key.
 */
async function writeSource(db: Database, key: InstanceKey) {
  const feedUrl = feedUrlOf(key);
  return insertPressSource(db, {
    overrides: {
      outletName: OUTLET,
      feedUrl,
      feedUrlKey: feedUrl,
      publicSportsPressAttestedAt: ago(SOURCE_REGISTERED_AGE_MS),
      activationStatus: 'withdrawn',
      withdrawnAt: ago(WITHDRAWN_AGE_MS),
      healthStatus: 'working',
      healthStatusChangedAt: ago(PRODUCED_AGE_MS),
      firstSuccessfulReadAt: ago(PRODUCED_AGE_MS),
      lastSuccessfulReadAt: ago(SOURCE_ADDED_AGE_MS),
      lastNewArticleAt: ago(SOURCE_ADDED_AGE_MS),
    },
  });
}

/**
 * Writes the instance `key`: a detected event of the paused player `Dorian Vale <key>` that
 * every Lot 2 module holds rows of, and a detected event of the paused player `Marek
 * Quill <key>`. The event is in the notifications (two sent messages that name it, the
 * alert of its sheet sent 72 hours before the clock and the alert update of a later source
 * an hour before), the alerts (its sheet produced 73 hours before the clock with its
 * section, profile, sheet event and expected-game entry, and the update that adds the
 * second source), the tracking (its case of origin tracked and that case's tracked case),
 * the detection (the two articles' parts, their classification results and facts, and their
 * attachments) and the collection (the two articles of a withdrawn source of the instance's
 * own, the second collected 2 hours before the clock and also attached to the event of the
 * other player, through a part of his own). Every row dates from the moment it records, so
 * that no row precedes what it follows from. The instance writes no link of the Telegram
 * chat, which is one row for the whole installation, and the Telegram fake holds none of the
 * messages, which the app did not send through it: a deletion of either answers `not_found`,
 * which counts as deleted (CL-TEL-09), so that the old message gives the withdrawal preview
 * its count and the cascade tests their rows, while a refusal seen end to end is arranged by
 * the journey itself. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnLot2EventEverywhere> {
  const base = await writePlayersAndEvents(db, key);
  const { player, otherPlayer, event, otherEvent, tracked } = base;
  const source = await writeSource(db, key);
  const mine: Attachment = { playerId: player.id, eventId: event.id };
  const theirs: Attachment = { playerId: otherPlayer.id, eventId: otherEvent.id };
  const first = {
    sourceId: source.id,
    title: titleOf(key, 'first'),
    link: linkOf(key, 'first'),
    age: PRODUCED_AGE_MS,
  };
  const shared = {
    sourceId: source.id,
    title: titleOf(key, 'shared'),
    link: linkOf(key, 'shared'),
    age: SOURCE_ADDED_AGE_MS,
  };
  const firstArticle = await writeArticle(db, first, [mine]);
  const sharedArticle = await writeArticle(db, shared, [mine, theirs]);
  const { sheet, section } = await writeAlertSheet(db, player.id, event.id);
  const update = await writeSourceAdded(db, {
    sheetId: sheet.id,
    sectionId: section.id,
    eventId: event.id,
    articleId: sharedArticle.id,
  });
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
 * A per-caller scenario (DSN-27, DSN-34, TEL-38): a detected event of a paused
 * player that every Lot 2 module holds rows of, which a journey withdraws and a cascade
 * test erases without touching any other journey or device, and the event of another
 * player that one of its articles is also attached to, which the withdrawal must leave
 * standing (CA-DSN-10, CA-DSN-18). Both players are paused, so that an instance takes no
 * place under `players.maxActive`, and its source is withdrawn, so that no collection of
 * the shared server reads it.
 */
export const ownLot2EventEverywhere: InstanceScenario<OwnLot2EventEverywhere> = {
  exists: isWritten,
  write,
};
