// The request of the classification of one item of the queue, built from the current state of
// the item before the language model is called (DET-12, DET-14, DET-29, CL-DET-03,
// CL-DET-06, CL-DET-11, CL-DET-22, CL-DET-23). Internal to the module, for the
// classification of the queue. It calls no provider and takes no quota.
import 'server-only';

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import {
  buildClassificationRequest,
  CLASSIFICATION_ANSWER_SCHEMA,
  classificationInstructions,
  classificationRequestText,
  estimateRequestTokens,
} from '@/lib/ai-exchange';
import { articleParts, articles, pressSources } from '@/lib/db';
import { eventsOfPlayer } from '@/lib/events';
import { getParams } from '@/lib/params';
import { variantsOfActivePlayers } from '@/lib/players';
import { doNotReproposeList, handledByCalendarList, validatedSheets } from '@/lib/taxonomy';
import { offsetMinutesAt, toEpochMs } from '@/lib/time';

import type { SubmittedPart } from './classify-outcomes';
import type { QueueItem } from './queue';
import type {
  ClassificationArticleInput,
  ClassificationEventInput,
  ClassificationEventReference,
  ClassificationListEntry,
  ClassificationPlayerInput,
  ClassificationRequest,
  ClassificationTypeSheet,
  InstructionsParameters,
} from '@/lib/ai-exchange';
import type { Database, Transaction } from '@/lib/db';
import type { PlayerEvent } from '@/lib/events';
import type { ClassificationRequest as ModelRequest } from '@/lib/language-model';
import type { ActivePlayerNames } from '@/lib/players';
import type { NamedType, ValidatedSheet } from '@/lib/taxonomy';

type Reader = Database | Transaction;

/**
 * What one call to the language model is made of (DET-12, DET-14, DET-53): the parts
 * submitted, in ascending identifier; the request against which the answer is checked and
 * the one that the chain sends; the validated types sent, which each stored result keeps; the
 * longest description that the answer check takes; and an upper estimate of the tokens of the
 * call.
 */
export type PreparedRequest = Readonly<{
  parts: readonly SubmittedPart[];
  request: ClassificationRequest;
  modelRequest: ModelRequest;
  validatedTypes: readonly Readonly<{ eventTypeId: string; sheetVersion: number }>[];
  maxDescriptionLength: number;
  estimatedTokens: number;
}>;

/** The parts of `item` that the call submits, each with its article, in ascending identifier. */
function submittedRows(db: Reader, item: QueueItem, activeIds: string[]) {
  return db
    .select({
      part: {
        id: articleParts.id,
        articleId: articleParts.articleId,
        playerId: articleParts.playerId,
        cycleAttempts: articleParts.cycleAttempts,
        queuedAt: articleParts.queuedAt,
      },
      article: {
        title: articles.title,
        excerpt: articles.excerpt,
        outletName: articles.outletName,
        publishedAt: articles.retainedPublishedAt,
        precision: articles.retainedPublishedAtPrecision,
        outletTimeZone: pressSources.outletTimeZone,
      },
    })
    .from(articleParts)
    .innerJoin(articles, eq(articles.id, articleParts.articleId))
    .innerJoin(pressSources, eq(pressSources.id, articles.firstPressSourceId))
    .where(
      and(
        inArray(articleParts.id, [...item.partIds]),
        eq(articleParts.status, 'pending'),
        isNull(articleParts.classificationFailedAt),
        inArray(articleParts.playerId, activeIds),
      ),
    )
    .orderBy(asc(articleParts.id));
}

/**
 * The article as the request is built from it: the zone of the retained instant is the outlet
 * zone of the article's first press source, unknown when that source has none (CL-DET-06).
 */
function articleInputOf(
  row: Awaited<ReturnType<typeof submittedRows>>[number],
  players: readonly ClassificationPlayerInput[],
): ClassificationArticleInput {
  const { article, part } = row;
  const publishedAt = toEpochMs(article.publishedAt.getTime());
  return {
    id: String(part.articleId),
    title: article.title,
    excerpt: article.excerpt,
    outletName: article.outletName,
    retainedPublishedAt: publishedAt,
    outletOffsetMinutes:
      article.outletTimeZone === null ? null : offsetMinutesAt(publishedAt, article.outletTimeZone),
    retainedPublishedAtPrecision: article.precision,
    players,
  };
}

/**
 * The reference date of an event: a day for one dated without a time, otherwise its instant
 * with no offset, so written at `+00:00`, since an event's zone is not sent (CL-DET-06).
 */
function referenceOf(event: PlayerEvent): ClassificationEventReference {
  if (event.origin === 'calendar') {
    return { kind: 'day', on: event.referenceDate };
  }
  const { at } = event.referenceDate;
  return at === null
    ? { kind: 'day', on: event.referenceDate.on }
    : { kind: 'instant', at, offsetMinutes: null };
}

/** An event as the request is built from it, which `buildClassificationRequest` filters. */
function eventInputOf(event: PlayerEvent): ClassificationEventInput {
  return {
    id: String(event.playerEventId),
    eventType: event.eventTypeId,
    origin: event.origin,
    detectedStatus: event.origin === 'detected' ? event.detectedStatus : null,
    referenceDate: referenceOf(event),
    description: event.description,
  };
}

/** The players of the submitted parts, each with all their events, of every origin. */
async function playerInputs(
  db: Reader,
  names: readonly ActivePlayerNames[],
): Promise<readonly ClassificationPlayerInput[]> {
  const players: ClassificationPlayerInput[] = [];
  for (const { playerId, displayName, variants } of names) {
    const events = await eventsOfPlayer(db, playerId);
    players.push({
      id: playerId,
      displayName,
      variants: variants.map(({ text }) => text),
      events: events.map((event) => eventInputOf(event)),
    });
  }
  return players;
}

/**
 * A validated type as the builder receives it. `validatedSheets` has already added the
 * coverage-threshold sentence to the dating rule (CL-TAX-14), so the builder is given no
 * threshold, which would add it again.
 */
function typeSheetOf(sheet: ValidatedSheet): ClassificationTypeSheet {
  return {
    ...sheet,
    isCalendarDerived: sheet.calendarDerivation !== null,
    coverageThreshold: null,
  };
}

/**
 * A type of the lists, with an empty definition for a proposal without one: it stays in the
 * list, or the model could propose it again (TAX-18).
 */
function listEntryOf({ id, name, definition }: NamedType): ClassificationListEntry {
  return { id, name, definition: definition ?? '' };
}

/** The request of the language model, its one article the whole request text (DET-12, DET-14). */
function modelRequestOf(
  request: ClassificationRequest,
  articleId: string,
  parameters: InstructionsParameters,
): ModelRequest {
  return {
    staticPart: {
      instructions: classificationInstructions(parameters),
      typeSheets: '',
      doNotRepropose: '',
    },
    articles: [{ id: articleId, text: classificationRequestText(request) }],
    schema: CLASSIFICATION_ANSWER_SCHEMA,
  };
}

/** The call for `parts` of `article`, built from the taxonomy and the parameters in force. */
async function preparedOf(
  db: Reader,
  parts: readonly SubmittedPart[],
  article: ClassificationArticleInput,
): Promise<PreparedRequest> {
  const params = await getParams(db);
  const parameters = {
    groupingWindowHours: params.get('detection.groupingWindowHours'),
    maxDescriptionLength: params.get('events.maxDescriptionLength'),
  };
  const sheets = await validatedSheets(db, 'classification');
  const notRepropose = await doNotReproposeList(db, 'classification');
  const handled = await handledByCalendarList(db);
  const request = buildClassificationRequest({
    validatedTypes: sheets.map((sheet) => typeSheetOf(sheet)),
    doNotRepropose: notRepropose.map((type) => listEntryOf(type)),
    calendarHandledTypes: handled.map((type) => listEntryOf(type)),
    articles: [article],
    groupingWindowHours: parameters.groupingWindowHours,
  });
  const modelRequest = modelRequestOf(request, article.id, parameters);
  return {
    parts,
    request,
    modelRequest,
    validatedTypes: sheets.map(({ id, versionNumber }) => ({
      eventTypeId: id,
      sheetVersion: versionNumber,
    })),
    maxDescriptionLength: parameters.maxDescriptionLength,
    estimatedTokens: estimateRequestTokens([
      modelRequest.staticPart.instructions,
      ...modelRequest.articles.map(({ text }) => text),
      JSON.stringify(modelRequest.schema),
    ]),
  };
}

/**
 * The request of the classification of `item`, built from its current state since the queue
 * was read before (CL-DET-03): its parts still pending, not marked failed, of players active
 * now (CL-DET-23), with what `buildClassificationRequest` sends of each of their events
 * (DET-29, CL-DET-11), the validated types, the lists (CL-DET-22) and the article's retained
 * instant at the offset of its outlet's zone (CL-DET-06). Null when no part is left. It takes
 * no lock.
 */
export async function prepareRequest(db: Reader, item: QueueItem): Promise<PreparedRequest | null> {
  const names = await variantsOfActivePlayers(db);
  const rows = await submittedRows(
    db,
    item,
    names.map(({ playerId }) => playerId),
  );
  const [first] = rows;
  if (first === undefined) {
    return null;
  }
  const parts = rows.map(({ part }) => part);
  const submitted = new Set(parts.map(({ playerId }) => playerId));
  const players = await playerInputs(
    db,
    names.filter(({ playerId }) => submitted.has(playerId)),
  );
  return preparedOf(db, parts, articleInputOf(first, players));
}
