import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';
import { parseTimestamp } from '@/lib/time';

import { insertArticle, insertPressSource } from '../factories/collection';
import {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
} from '../factories/detection';
import { insertDetectedEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownArticleFate` wrote under one key: the article and what its screen shows of it. */
export type OwnArticleFate = Readonly<{
  article: Readonly<{ id: number; title: string; outlet: string; link: string }>;
  /** The player of the first part, whom the owner's correction moved, and the one the owner added. */
  players: Readonly<{
    recognized: Readonly<{ id: string; name: string }>;
    added: Readonly<{ id: string; name: string }>;
  }>;
  /** The detected event that the article is attached to. */
  event: Readonly<{ id: number }>;
  /** The provider and model of each of the two model results, as stored. */
  models: Readonly<{ first: string; second: string }>;
}>;

/** The instant that `text`, ISO 8601 with its offset, writes; a malformed one is a bug of this file. */
function instantAt(text: string): Date {
  const parsed = parseTimestamp(text);
  if (!parsed.ok || parsed.timestamp.kind !== 'instant') {
    throw new Error(`The article-fate instance holds an instant that is not one: ${text}.`);
  }
  return new Date(parsed.timestamp.at);
}

// The instants of the rows, on 9 November 2026 (UTC): the article's retained publication
// instant and its first collection, then the three results and the player correction, so
// that the screen's order is the results' own. A journey writes them in Paris time, 10:00,
// 12:30, 13:00, 14:00, 15:15 and 16:00.
const AT = {
  retained: instantAt('2026-11-09T09:00:00Z'),
  collected: instantAt('2026-11-09T11:30:00Z'),
  firstResult: instantAt('2026-11-09T12:00:00Z'),
  secondResult: instantAt('2026-11-09T13:00:00Z'),
  correction: instantAt('2026-11-09T14:15:00Z'),
  userResult: instantAt('2026-11-09T15:00:00Z'),
} as const;
const FIRST_MODEL = 'workersAi/@cf/invented-lab/model-small';
const SECOND_MODEL = 'groq/invented-model-large';
const INSTRUCTIONS_VERSION = 'classification-v3';
const ATTACHED_CONFIDENCE = 88;
const ATTACHED_JUSTIFICATION = 'Four outlets repeat the guard’s record night within a day.';
// A part that the classification closed, with no queue entry left.
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Corvin Ashdale ${key}`;
/** The name of the second player of the instance `key`, an invented one. */
const addedPlayerName = (key: InstanceKey): string => `Dorian Wexley ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/** The article of the instance, found by the prefilter and dated approximately. */
async function writeArticle(db: Database, key: InstanceKey): Promise<OwnArticleFate['article']> {
  const outlet = `Harbor Ledger ${key}`;
  const source = await insertPressSource(db, { overrides: { outletName: outlet } });
  const article = await insertArticle(db, {
    pressSourceId: source.id,
    overrides: {
      title: `Harbor City guard covered by the press ${key}`,
      titleKey: `harbor city guard covered by the press ${key}`,
      outletName: outlet,
      link: `https://news.example.test/stories/own-article-fate-${key}`,
      retainedPublishedAt: AT.retained,
      retainedPublishedAtPrecision: 'approximate',
      firstCollectedAt: AT.collected,
      processingStatus: 'attached',
    },
  });
  return { id: article.id, title: article.title, outlet, link: article.link };
}

/** Where a part of the article was classified: the article, the player and the event it ends in. */
type PartPlace = Readonly<{ articleId: number; playerId: string; eventId: number }>;

/**
 * The two model results of the part of the first player, the second moved by a player
 * correction: the first holds a fact below the threshold, the second one that attached the
 * article to the event.
 */
async function writeModelResults(db: Database, place: PartPlace): Promise<void> {
  const part = await insertArticlePart(db, {
    articleId: place.articleId,
    playerId: place.playerId,
    overrides: CLASSIFIED,
  });
  const first = await insertClassificationResult(db, {
    articlePartId: part.id,
    overrides: { modelId: FIRST_MODEL, classifiedAt: AT.firstResult },
  });
  await insertClassificationFact(db, { classificationResultId: first.id });
  const second = await insertClassificationResult(db, {
    articlePartId: part.id,
    overrides: {
      modelId: SECOND_MODEL,
      instructionsVersion: INSTRUCTIONS_VERSION,
      attemptNumber: 2,
      classifiedAt: AT.secondResult,
      playerCorrectedAt: AT.correction,
    },
  });
  const attached = await insertClassificationFact(db, {
    classificationResultId: second.id,
    overrides: {
      detectionConfidence: ATTACHED_CONFIDENCE,
      description: null,
      justification: ATTACHED_JUSTIFICATION,
      outcome: 'attached',
      notRelevantReason: null,
    },
  });
  await insertArticleAttachment(db, {
    articleId: place.articleId,
    playerEventId: place.eventId,
    classificationFactId: attached.id,
  });
}

/** The result of origin `user` of the part that the owner added, whose fact is superseded into the event. */
async function writeOwnersResult(db: Database, place: PartPlace): Promise<void> {
  const part = await insertArticlePart(db, {
    articleId: place.articleId,
    playerId: place.playerId,
    overrides: { ...CLASSIFIED, recognizedBy: 'owner' },
  });
  const result = await insertClassificationResult(db, {
    articlePartId: part.id,
    overrides: {
      origin: 'user',
      userAction: 'added_player',
      instructionsVersion: null,
      modelId: null,
      attemptNumber: null,
      classifiedAt: AT.userResult,
    },
  });
  await insertClassificationFact(db, {
    classificationResultId: result.id,
    overrides: {
      detectionConfidence: null,
      description: null,
      novelty: null,
      justification: null,
      outcome: 'superseded',
      notRelevantReason: null,
      supersededIntoEventId: place.eventId,
    },
  });
}

/**
 * Writes the instance `key`: two paused players, `Corvin Ashdale <key>` and
 * `Dorian Wexley <key>`, a press source `Harbor Ledger <key>` and one article of it, dated
 * approximately, that the prefilter found the first player in and the owner added the
 * second to. The first player has two model results of two providers; the second player
 * has a result of origin `user`. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnArticleFate> {
  await insertEventType(db);
  const recognized = await insertUnmappedPlayer(db, {
    displayName: playerName(key),
    status: 'paused',
  });
  const added = await insertUnmappedPlayer(db, {
    displayName: addedPlayerName(key),
    status: 'paused',
  });
  const article = await writeArticle(db, key);
  const event = await insertDetectedEvent(db, { playerId: recognized.id });
  const articleId = article.id;
  await writeModelResults(db, { articleId, playerId: recognized.id, eventId: event.id });
  await writeOwnersResult(db, { articleId, playerId: added.id, eventId: event.id });
  return {
    article,
    players: {
      recognized: { id: recognized.id, name: recognized.displayName },
      added: { id: added.id, name: added.displayName },
    },
    event: { id: event.id },
    models: { first: FIRST_MODEL, second: SECOND_MODEL },
  };
}

/**
 * A per-caller scenario (TRV-76, DET-54, DET-53, DET-47, CL-DET-07): an article with a
 * history of its own that a journey only reads, without touching any other journey or
 * device. Its players are paused, so that an instance takes no place under
 * `players.maxActive`.
 */
export const ownArticleFate: InstanceScenario<OwnArticleFate> = {
  exists: isWritten,
  write,
};
