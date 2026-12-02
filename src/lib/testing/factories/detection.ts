import {
  articleAttachments,
  articleParts,
  classificationFacts,
  classificationResults,
  detectionRuns,
  eventMarks,
  eventStatusChanges,
  exposureCounts,
} from '@/lib/db';
import { now } from '@/lib/time';

import { firstRow } from '../rows';
import { MEDIA_STORM } from './taxonomy';

import type { Database } from '@/lib/db';
import type { IsoDate } from '@/lib/time';
import type { InferInsertModel, InferSelectModel, Table } from 'drizzle-orm';

/** A row of a detection table, as the database holds it. */
type DetectionRow<T extends Table> = InferSelectModel<T>;

/** What a detection factory takes besides its parents: the columns to write otherwise. */
export type DetectionFactoryOptions<T extends Table> = Readonly<{
  overrides?: Partial<InferInsertModel<T>>;
}>;

// The invented provenance of a model's answer.
const INSTRUCTIONS_VERSION = 'classification-v1';
const MODEL_ID = 'invented-model-small';
// A detection confidence under the default threshold of 70 (DET-24).
const BELOW_THRESHOLD_CONFIDENCE = 40;

/** The instant of the clock, as a column takes it. */
const nowDate = (): Date => new Date(now());

/**
 * Writes the part of the article for the player, recognized now by the prefilter and
 * queued now for its first classification (CL-DET-01, CL-DET-13); `overrides` replaces
 * any column.
 */
export async function insertArticlePart(
  db: Database,
  {
    articleId,
    playerId,
    overrides = {},
  }: DetectionFactoryOptions<typeof articleParts> &
    Readonly<{ articleId: number; playerId: string }>,
): Promise<DetectionRow<typeof articleParts>> {
  const rows = await db
    .insert(articleParts)
    .values({
      articleId,
      playerId,
      recognizedBy: 'prefilter',
      recognizedAt: nowDate(),
      status: 'pending',
      queueEntryKind: 'first_classification',
      queuedAt: nowDate(),
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the article part written');
}

/**
 * Writes the model's answer for the part, given now at the first attempt under invented
 * instructions, with no validated type (DET-13, DET-22, CL-DET-07); `overrides` replaces
 * any column.
 */
export async function insertClassificationResult(
  db: Database,
  {
    articlePartId,
    overrides = {},
  }: DetectionFactoryOptions<typeof classificationResults> & Readonly<{ articlePartId: number }>,
): Promise<DetectionRow<typeof classificationResults>> {
  const rows = await db
    .insert(classificationResults)
    .values({
      articlePartId,
      origin: 'model',
      classifiedAt: nowDate(),
      instructionsVersion: INSTRUCTIONS_VERSION,
      modelId: MODEL_ID,
      attemptNumber: 1,
      validatedTypes: [],
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the classification result written');
}

/**
 * Writes a new media-storm fact of the result, below the threshold and so not relevant
 * (DET-16, DET-24, CL-DET-01); `overrides` replaces any column.
 */
export async function insertClassificationFact(
  db: Database,
  {
    classificationResultId,
    overrides = {},
  }: DetectionFactoryOptions<typeof classificationFacts> &
    Readonly<{ classificationResultId: number }>,
): Promise<DetectionRow<typeof classificationFacts>> {
  const rows = await db
    .insert(classificationFacts)
    .values({
      classificationResultId,
      kind: 'validated_type',
      eventTypeId: MEDIA_STORM,
      detectionConfidence: BELOW_THRESHOLD_CONFIDENCE,
      description: 'Several outlets covered the guard after his record night.',
      novelty: 'new_fact',
      justification: 'The article reports the coverage of the record night.',
      outcome: 'not_relevant',
      notRelevantReason: 'below_threshold',
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the classification fact written');
}

/**
 * Writes the attachment of the article to the detected event by the fact, made now and
 * not giving the event's reference date (DET-27, DET-30); `overrides` replaces any column.
 */
export async function insertArticleAttachment(
  db: Database,
  {
    articleId,
    playerEventId,
    classificationFactId,
    overrides = {},
  }: DetectionFactoryOptions<typeof articleAttachments> &
    Readonly<{ articleId: number; playerEventId: number; classificationFactId: number }>,
): Promise<DetectionRow<typeof articleAttachments>> {
  const rows = await db
    .insert(articleAttachments)
    .values({ articleId, playerEventId, classificationFactId, attachedAt: nowDate(), ...overrides })
    .returning();
  return firstRow(rows, 'the article attachment written');
}

/**
 * Writes the player's exposure count of the day, with no article counted (DET-06,
 * DET-56); `overrides` replaces any column.
 */
export async function insertExposureCount(
  db: Database,
  {
    playerId,
    countedOn,
    overrides = {},
  }: DetectionFactoryOptions<typeof exposureCounts> &
    Readonly<{ playerId: string; countedOn: IsoDate }>,
): Promise<DetectionRow<typeof exposureCounts>> {
  const rows = await db
    .insert(exposureCounts)
    .values({ playerId, countedOn, ...overrides })
    .returning();
  return firstRow(rows, 'the exposure count written');
}

/**
 * Writes the counters of the run, each at zero (DET-55, CL-DET-25); `overrides` replaces
 * any column.
 */
export async function insertDetectionRun(
  db: Database,
  {
    taskRunId,
    overrides = {},
  }: DetectionFactoryOptions<typeof detectionRuns> & Readonly<{ taskRunId: number }>,
): Promise<DetectionRow<typeof detectionRuns>> {
  const rows = await db
    .insert(detectionRuns)
    .values({ taskRunId, ...overrides })
    .returning();
  return firstRow(rows, 'the detection run written');
}

/**
 * Writes the mark « datation à vérifier » of the event, set now (DET-32); `overrides`
 * replaces any column.
 */
export async function insertEventMark(
  db: Database,
  {
    playerEventId,
    overrides = {},
  }: DetectionFactoryOptions<typeof eventMarks> & Readonly<{ playerEventId: number }>,
): Promise<DetectionRow<typeof eventMarks>> {
  const rows = await db
    .insert(eventMarks)
    .values({ playerEventId, mark: 'dating_to_verify', setAt: nowDate(), ...overrides })
    .returning();
  return firstRow(rows, 'the event mark written');
}

/**
 * Writes the dismissal of the event now, as not an event (DET-43); `overrides` replaces
 * any column.
 */
export async function insertEventStatusChange(
  db: Database,
  {
    playerEventId,
    overrides = {},
  }: DetectionFactoryOptions<typeof eventStatusChanges> & Readonly<{ playerEventId: number }>,
): Promise<DetectionRow<typeof eventStatusChanges>> {
  const rows = await db
    .insert(eventStatusChanges)
    .values({
      playerEventId,
      changedAt: nowDate(),
      toStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the event status change written');
}
