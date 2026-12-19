import { asc, eq } from 'drizzle-orm';

import { classificationResults, eventCorrections, games } from '@/lib/db';
import { getParam } from '@/lib/params';
import { now, userDay } from '@/lib/time';

import { insertArticle, insertCollectionRun, insertPressSource } from '../factories/collection';
import {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectionRun,
  insertEventStatusChange,
} from '../factories/detection';
import { insertDetectedEvent } from '../factories/events';
import { insertLeagueSeason } from '../factories/games';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { insertAwaitingCase } from '../factories/tracking';
import { firstRow } from '../rows';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';
import type { DismissalReason } from '@/lib/events';
import type { IsoDate } from '@/lib/time';

/** The counters of the run that `ownDetectionJournal` wrote, as its journal entry holds them. */
export type OwnRunCounters = Readonly<{
  articlesReceived: number;
  articlesNotPrefilteredIn: number;
  articlesClassified: number;
  articlesClassifiedWithoutFact: number;
  articlesFailed: number;
  articlesStillQueued: number;
  factsAttachedToExistingEvent: number;
  factsBelowThreshold: number;
  factsBelowCoverageThreshold: number;
  factsOld: number;
  factsAlreadyReportedByBacktest: number;
  proposalsSubmitted: number;
  occurrencesAdded: number;
  descriptionsReplaced: number;
  eventsCreated: number;
  quotaCallsUsed: number;
  quotaCallsLeft: number;
}>;

/** What `ownDetectionJournal` wrote under one key: the owner's day of it all, the run and the model. */
export type OwnDetectionJournal = Readonly<{
  /** The owner's day, in `display.timeZone`, on which the run started and every event was written. */
  day: IsoDate;
  counters: OwnRunCounters;
  /** The model of the key, as its writers store a provider and a model identifier (A-8). */
  modelId: string;
}>;

// The season of the invented league whose earliest game the case of the event dismissed
// after tip-off measures: other scenarios store it too, and it is written once.
const SEASON = '2026-27';
// The counters of the run but the articles received, in the order the journal shows them: the n-th
// counts n, so that each has its own value and a counter shown under another's label differs.
type SteppedCounter = Exclude<keyof OwnRunCounters, 'articlesReceived'>;
const STEPPED_COUNTERS = [
  'articlesNotPrefilteredIn',
  'articlesClassified',
  'articlesClassifiedWithoutFact',
  'articlesFailed',
  'articlesStillQueued',
  'factsAttachedToExistingEvent',
  'factsBelowThreshold',
  'factsBelowCoverageThreshold',
  'factsOld',
  'factsAlreadyReportedByBacktest',
  'proposalsSubmitted',
  'occurrencesAdded',
  'descriptionsReplaced',
  'eventsCreated',
  'quotaCallsUsed',
  'quotaCallsLeft',
] as const satisfies readonly SteppedCounter[];
// The articles received start at 1,000, above every other counter, and add the first four
// hexadecimal digits of the key, so that the run of one test differs from another's.
const RECEIVED_FROM = 1000;
const KEY_DIGITS = 4;
const HEXADECIMAL = 16;
// The detection confidences of the model's events, each in another band of ten points.
const KEPT_CONFIDENCE = 92;
const DISMISSED_BEFORE_CONFIDENCE = 74;
const DISMISSED_AFTER_CONFIDENCE = 81;
const CORRECTED_CONFIDENCE = 88;
const RESCUED_CONFIDENCE = 65;

/** The model of the instance `key`, an invented provider and model identifier. */
const modelOf = (key: InstanceKey): string => `Invented/journal-model-${key}`;

/** The articles received by the run of the instance `key`. */
const receivedOf = (key: InstanceKey): number =>
  RECEIVED_FROM + Number.parseInt(key.slice(0, KEY_DIGITS), HEXADECIMAL);

/** The value of the counter `name`: its place in STEPPED_COUNTERS, from 1. */
const stepOf = (name: SteppedCounter): number => STEPPED_COUNTERS.indexOf(name) + 1;

/** The counters of the run of the instance `key`: its own articles received, then the n-th of the others n. */
function countersOf(key: InstanceKey): OwnRunCounters {
  return {
    articlesReceived: receivedOf(key),
    articlesNotPrefilteredIn: stepOf('articlesNotPrefilteredIn'),
    articlesClassified: stepOf('articlesClassified'),
    articlesClassifiedWithoutFact: stepOf('articlesClassifiedWithoutFact'),
    articlesFailed: stepOf('articlesFailed'),
    articlesStillQueued: stepOf('articlesStillQueued'),
    factsAttachedToExistingEvent: stepOf('factsAttachedToExistingEvent'),
    factsBelowThreshold: stepOf('factsBelowThreshold'),
    factsBelowCoverageThreshold: stepOf('factsBelowCoverageThreshold'),
    factsOld: stepOf('factsOld'),
    factsAlreadyReportedByBacktest: stepOf('factsAlreadyReportedByBacktest'),
    proposalsSubmitted: stepOf('proposalsSubmitted'),
    occurrencesAdded: stepOf('occurrencesAdded'),
    descriptionsReplaced: stepOf('descriptionsReplaced'),
    eventsCreated: stepOf('eventsCreated'),
    quotaCallsUsed: stepOf('quotaCallsUsed'),
    quotaCallsLeft: stepOf('quotaCallsLeft'),
  };
}

/** Whether an answer of the model of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const answers = await db
    .select({ id: classificationResults.id })
    .from(classificationResults)
    .where(eq(classificationResults.modelId, modelOf(key)))
    .limit(1);
  return answers.length > 0;
}

type Writer = Readonly<{ db: Database; playerId: string; sourceId: number; at: Date }>;

/**
 * Writes the answer of `modelId` to an article of the player of `writer`, at its instant,
 * with one fact that attached the article to the event `eventId`, which gives the event
 * that model (DET-56). The article was classified, so that it waits in no queue.
 */
async function writeAnswer(writer: Writer, eventId: number, modelId: string): Promise<void> {
  const { db, playerId, sourceId, at } = writer;
  const article = await insertArticle(db, { pressSourceId: sourceId });
  const part = await insertArticlePart(db, {
    articleId: article.id,
    playerId,
    overrides: { status: 'classified', queueEntryKind: null, queuedAt: null },
  });
  const result = await insertClassificationResult(db, {
    articlePartId: part.id,
    overrides: { modelId, classifiedAt: at },
  });
  const fact = await insertClassificationFact(db, {
    classificationResultId: result.id,
    overrides: { outcome: 'attached', notRelevantReason: null },
  });
  await insertArticleAttachment(db, {
    articleId: article.id,
    playerEventId: eventId,
    classificationFactId: fact.id,
  });
}

type ModelEvent = Readonly<{
  confidence: number;
  dismissal?: DismissalReason;
  caseId?: number;
}>;

/** Writes a detected event of the player at the writer's instant, of `modelId`, dismissed then when asked. */
async function writeEvent(writer: Writer, modelId: string, event: ModelEvent): Promise<number> {
  const { db, playerId, at } = writer;
  const { confidence, dismissal, caseId } = event;
  const written = await insertDetectedEvent(db, {
    playerId,
    overrides: {
      createdAt: at,
      referenceAt: at,
      classificationOrigin: 'model',
      detectionConfidence: confidence,
      ...(caseId !== undefined && { caseId }),
      ...(dismissal !== undefined && {
        detectedStatus: 'dismissed',
        dismissalReason: dismissal,
        dismissedAt: at,
      }),
    },
  });
  if (dismissal !== undefined) {
    await insertEventStatusChange(db, {
      playerEventId: written.id,
      overrides: { changedAt: at, dismissalReason: dismissal },
    });
  }
  await writeAnswer(writer, written.id, modelId);
  return written.id;
}

/**
 * A case of the player whose measured game is the earliest of the stored 2026-27 season, so
 * that an event of that case dismissed now is dismissed after tip-off (CL-DET-15).
 */
async function caseOfAnEarlyGame(db: Database, playerId: string): Promise<number> {
  await insertLeagueSeason(db, SEASON);
  const game = firstRow(
    await db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.season, SEASON))
      .orderBy(asc(games.scheduledStartAt), asc(games.id))
      .limit(1),
    `the earliest game of ${SEASON}`,
  );
  const written = await insertAwaitingCase(db, {
    playerId,
    overrides: { measuredGameId: game.id },
  });
  return written.id;
}

/**
 * Writes the events of the model of `key` and one of the owner's own, every one created now:
 * one kept, one dismissed before tip-off, one dismissed after it, one corrected and one
 * rescued, each with its confidence; and one that the owner classified, without a confidence.
 */
async function writeEvents(writer: Writer, key: InstanceKey): Promise<void> {
  const { db, playerId, at } = writer;
  const modelId = modelOf(key);
  await writeEvent(writer, modelId, { confidence: KEPT_CONFIDENCE });
  await writeEvent(writer, modelId, {
    confidence: DISMISSED_BEFORE_CONFIDENCE,
    dismissal: 'not_an_event',
  });
  await writeEvent(writer, modelId, {
    confidence: DISMISSED_AFTER_CONFIDENCE,
    dismissal: 'old_fact',
    caseId: await caseOfAnEarlyGame(db, playerId),
  });
  const corrected = await writeEvent(writer, modelId, { confidence: CORRECTED_CONFIDENCE });
  const rescued = await writeEvent(writer, modelId, { confidence: RESCUED_CONFIDENCE });
  await db.insert(eventCorrections).values([
    { playerEventId: corrected, field: 'description', correctedAt: at },
    { playerEventId: rescued, field: 'rescued', correctedAt: at },
  ]);
  await insertDetectedEvent(db, {
    playerId,
    overrides: { createdAt: at, referenceAt: at, classificationOrigin: 'user' },
  });
}

/**
 * Writes the instance `key`: a run of `detection` started now, with its journal entry,
 * whose counters all differ; and, written now too, the events of the model
 * `Invented/journal-model-<key>` of a paused player `Ilmar Quenby <key>`, from articles of
 * a withdrawn source of the key, and one event that the owner classified. Answers the
 * owner's day of it all, the counters and the model.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnDetectionJournal> {
  const instant = now();
  const at = new Date(instant);
  const zone = await getParam(db, 'display.timeZone');
  const run = await insertCollectionRun(db, {
    overrides: { taskKey: 'detection', dueAt: at, startedAt: at, finishedAt: at },
  });
  const counters = countersOf(key);
  await insertDetectionRun(db, { taskRunId: run.id, overrides: counters });
  await insertEventType(db);
  const player = await insertUnmappedPlayer(db, {
    displayName: `Ilmar Quenby ${key}`,
    status: 'paused',
  });
  const source = await insertPressSource(db, {
    overrides: {
      outletName: `Quenby Courier ${key}`,
      activationStatus: 'withdrawn',
      withdrawnAt: at,
    },
  });
  await writeEvents({ db, playerId: player.id, sourceId: source.id, at }, key);
  return { day: userDay(instant, zone), counters, modelId: modelOf(key) };
}

/**
 * The rows of the detection journal's own journey (DET-55, DET-56, CA-DET-33): one run of
 * the detection whose entry the journey finds by its articles received, the key's own, and
 * the events of a model of the key alone, kept, dismissed before and after tip-off,
 * corrected and rescued, beside one of the owner's own, so that a period of that day
 * gives that model's row of the quality indicators, which no other journey writes to.
 */
export const ownDetectionJournal: InstanceScenario<OwnDetectionJournal> = {
  exists: isWritten,
  write,
};
