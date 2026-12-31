// What became of each article (DET-54, IHM-71): its recognized players, its successive
// classification results with their provenance, the events it is attached to and its
// not-relevant reasons; and the kept articles that hold a not-relevant outcome, with the
// model's answers (DET-24, DET-49, CL-DET-01). Derived at each read from the parts,
// results, facts and attachments (detection data model §4).
import 'server-only';

import { and, arrayContains, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  followedPlayers,
} from '@/lib/db';
import { getParam } from '@/lib/params';
import { toEpochMs } from '@/lib/time';

import { pageOf, pageWindow } from './queries';
import { reportedEvents } from './reported-events';

import type { DetectionListPage, Reader } from './queries';
import type { ReportedEvent } from './reported-events';
import type { ArticlePartRow, ClassificationFactRow, ClassificationResultRow } from './types';
import type { ArticleRow, NotRelevantReason } from '@/lib/collection';
import type { EpochMs } from '@/lib/time';

const MS_PER_DAY = 86_400_000;

const instant = (date: Date): EpochMs => toEpochMs(date.getTime());
const instantOrNull = (date: Date | null): EpochMs | null => (date === null ? null : instant(date));

/**
 * Where a classification result comes from (DET-53, DET-56, CL-DET-07): its origin, the
 * owner's action of a user result, the instant, the instructions version, the provider
 * and model as stored, `<ProviderName>/<model identifier>`, the attempt, and the instant
 * of the player correction that moved it (DET-47), its provenance unchanged.
 */
export type ResultProvenance = Readonly<{
  origin: ClassificationResultRow['origin'];
  userAction: ClassificationResultRow['userAction'];
  classifiedAt: EpochMs;
  instructionsVersion: string | null;
  modelId: string | null;
  attemptNumber: number | null;
  playerCorrectedAt: EpochMs | null;
}>;

/** A player the prefilter or the owner recognized in the article, with his part's reason (DET-54). */
export type RecognizedPlayer = Readonly<{
  playerId: string;
  displayName: string;
  recognizedBy: ArticlePartRow['recognizedBy'];
  notRelevantReason: ArticlePartRow['notRelevantReason'];
}>;

/** A fact of a result, with its outcome and the event it attached (CL-DET-01). */
export type FateFact = Readonly<{
  kind: ClassificationFactRow['kind'];
  eventTypeId: string | null;
  detectionConfidence: number | null;
  justification: string | null;
  outcome: ClassificationFactRow['outcome'];
  notRelevantReason: ClassificationFactRow['notRelevantReason'];
  attachedEventId: number | null;
}>;

/** One classification result of the article, for one player, with its facts (DET-54). */
export type FateResult = ResultProvenance &
  Readonly<{ resultId: number; playerId: string; facts: readonly FateFact[] }>;

/** The fate of an article (DET-54, IHM-71). */
export type ArticleFate = Readonly<{
  articleId: number;
  title: string;
  outletName: string;
  link: string;
  retainedPublishedAt: EpochMs;
  processingStatus: ArticleRow['processingStatus'];
  notRelevantReasons: readonly NotRelevantReason[];
  players: readonly RecognizedPlayer[];
  results: readonly FateResult[];
  attachedEventIds: readonly number[];
}>;

/** What the not-relevant list is filtered by: a reason, any of an article's matching (CL-DET-01). */
export type NotRelevantFilter = Readonly<{ reason?: NotRelevantReason; page?: number }>;

/** A not-relevant answer of the model for one player of the article (DET-24, IHM-71). */
export type NotRelevantAnswer = Readonly<{
  playerId: string;
  displayName: string;
  reason: ClassificationFactRow['notRelevantReason'];
  eventTypeId: string | null;
  detectionConfidence: number | null;
  justification: string | null;
  /** The historical event matched, for a fact already reported by a backtest (DET-58). */
  reportedEvent: ReportedEvent | null;
}>;

/** A kept article holding a not-relevant outcome, with every reason and the model's answers. */
export type NotRelevantArticle = Readonly<{
  articleId: number;
  title: string;
  outletName: string;
  link: string;
  retainedPublishedAt: EpochMs;
  processingStatus: ArticleRow['processingStatus'];
  reasons: readonly NotRelevantReason[];
  /**
   * The instant from which the next purge deletes the article: the start of its retention
   * clock plus `collection.notRelevantRetentionDays` days of 24 hours, by the value in force
   * at the read; null for an article without a clock, which its age never deletes (COL-36,
   * CL-COL-08).
   */
  deletionDueAt: EpochMs | null;
  answers: readonly NotRelevantAnswer[];
}>;

/** The columns of a result's provenance, which the detected-event detail reads too. */
export const provenanceColumns = {
  origin: classificationResults.origin,
  userAction: classificationResults.userAction,
  classifiedAt: classificationResults.classifiedAt,
  instructionsVersion: classificationResults.instructionsVersion,
  modelId: classificationResults.modelId,
  attemptNumber: classificationResults.attemptNumber,
  playerCorrectedAt: classificationResults.playerCorrectedAt,
};

type ProvenanceRow = Readonly<{
  origin: ResultProvenance['origin'];
  userAction: ResultProvenance['userAction'];
  classifiedAt: Date;
  instructionsVersion: string | null;
  modelId: string | null;
  attemptNumber: number | null;
  playerCorrectedAt: Date | null;
}>;

/** The provenance of a result as its columns give it (DET-53). */
export function provenanceOf(row: ProvenanceRow): ResultProvenance {
  return {
    origin: row.origin,
    userAction: row.userAction,
    classifiedAt: instant(row.classifiedAt),
    instructionsVersion: row.instructionsVersion,
    modelId: row.modelId,
    attemptNumber: row.attemptNumber,
    playerCorrectedAt: instantOrNull(row.playerCorrectedAt),
  };
}

const articleColumns = {
  articleId: articles.id,
  title: articles.title,
  outletName: articles.outletName,
  link: articles.link,
  retainedPublishedAt: articles.retainedPublishedAt,
  processingStatus: articles.processingStatus,
  reasons: articles.notRelevantReasons,
};

/** The recognized players of the article, in the order their parts were written. */
async function playersOf(db: Reader, articleId: number): Promise<readonly RecognizedPlayer[]> {
  return db
    .select({
      playerId: articleParts.playerId,
      displayName: followedPlayers.displayName,
      recognizedBy: articleParts.recognizedBy,
      notRelevantReason: articleParts.notRelevantReason,
    })
    .from(articleParts)
    .innerJoin(followedPlayers, eq(followedPlayers.id, articleParts.playerId))
    .where(eq(articleParts.articleId, articleId))
    .orderBy(asc(articleParts.id));
}

/** The facts of the article's results, each with the event its attachment names. */
async function factsOf(db: Reader, articleId: number) {
  return db
    .select({
      resultId: classificationFacts.classificationResultId,
      fact: {
        kind: classificationFacts.kind,
        eventTypeId: classificationFacts.eventTypeId,
        detectionConfidence: classificationFacts.detectionConfidence,
        justification: classificationFacts.justification,
        outcome: classificationFacts.outcome,
        notRelevantReason: classificationFacts.notRelevantReason,
        attachedEventId: articleAttachments.playerEventId,
      },
    })
    .from(classificationFacts)
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .leftJoin(
      articleAttachments,
      eq(articleAttachments.classificationFactId, classificationFacts.id),
    )
    .where(eq(articleParts.articleId, articleId))
    .orderBy(asc(classificationFacts.id));
}

/** The article's results, oldest first, each with its facts (DET-54). */
async function resultsOf(db: Reader, articleId: number): Promise<readonly FateResult[]> {
  const rows = await db
    .select({
      resultId: classificationResults.id,
      playerId: articleParts.playerId,
      ...provenanceColumns,
    })
    .from(classificationResults)
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .where(eq(articleParts.articleId, articleId))
    .orderBy(asc(classificationResults.classifiedAt), asc(classificationResults.id));
  const facts = Map.groupBy(await factsOf(db, articleId), (row) => row.resultId);
  return rows.map((row) => ({
    resultId: row.resultId,
    playerId: row.playerId,
    ...provenanceOf(row),
    facts: (facts.get(row.resultId) ?? []).map(({ fact }) => fact),
  }));
}

/**
 * The fate of an article (DET-54, IHM-71, CL-DET-01): the players recognized in it, its
 * classification results oldest first with their origin, provider and model and their
 * facts, the events it is attached to, and its not-relevant reasons; null for an unknown
 * article, whose results went with it when it was deleted (COL-36). Five statements.
 */
export async function articleFate(db: Reader, articleId: number): Promise<ArticleFate | null> {
  const [article] = await db
    .select(articleColumns)
    .from(articles)
    .where(eq(articles.id, articleId));
  if (article === undefined) {
    return null;
  }
  const players = await playersOf(db, articleId);
  const results = await resultsOf(db, articleId);
  const attachments = await db
    .select({ eventId: articleAttachments.playerEventId })
    .from(articleAttachments)
    .where(eq(articleAttachments.articleId, articleId))
    .orderBy(asc(articleAttachments.id));
  const { reasons, ...fields } = article;
  return {
    ...fields,
    retainedPublishedAt: instant(article.retainedPublishedAt),
    notRelevantReasons: reasons,
    players,
    results,
    attachedEventIds: attachments.map(({ eventId }) => eventId),
  };
}

/** The model's not-relevant answers on the articles `articleIds`, in the order they were given. */
async function answersOf(db: Reader, articleIds: readonly number[]) {
  return db
    .select({
      articleId: articleParts.articleId,
      matchedEventId: classificationFacts.matchedHistoricalEventId,
      answer: {
        playerId: articleParts.playerId,
        displayName: followedPlayers.displayName,
        reason: classificationFacts.notRelevantReason,
        eventTypeId: classificationFacts.eventTypeId,
        detectionConfidence: classificationFacts.detectionConfidence,
        justification: classificationFacts.justification,
      },
    })
    .from(classificationFacts)
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .innerJoin(followedPlayers, eq(followedPlayers.id, articleParts.playerId))
    .where(
      and(
        inArray(articleParts.articleId, [...articleIds]),
        eq(classificationFacts.outcome, 'not_relevant'),
      ),
    )
    .orderBy(asc(classificationFacts.id));
}

/** The instant from which the purge deletes an article whose clock started at `start` (COL-36). */
const deletionDueAt = (start: Date | null, days: number): EpochMs | null =>
  start === null ? null : toEpochMs(start.getTime() + days * MS_PER_DAY);

/**
 * The kept articles that hold a not-relevant outcome, newest collected first, a page of
 * `display.listPageSize` (DET-24, DET-49, IHM-18, IHM-71, CL-DET-01): each with every
 * distinct reason of its parts and facts, filtered by a reason that any of them matches,
 * and the model's answers with its type, confidence and justification. Each article gives the
 * instant from which the purge deletes it (COL-36, CL-COL-08), and each answer already
 * reported by a backtest the historical event it matched (DET-58). Five statements at most.
 */
export async function notRelevant(
  db: Reader,
  filter: NotRelevantFilter = {},
): Promise<DetectionListPage<NotRelevantArticle>> {
  const window = await pageWindow(db, filter.page);
  const rows = await db
    .select({ ...articleColumns, retentionClockStartedAt: articles.retentionClockStartedAt })
    .from(articles)
    .where(
      and(
        sql`cardinality(${articles.notRelevantReasons}) > 0`,
        filter.reason === undefined
          ? undefined
          : arrayContains(articles.notRelevantReasons, [filter.reason]),
      ),
    )
    .orderBy(desc(articles.firstCollectedAt), desc(articles.id))
    .limit(window.limit)
    .offset(window.offset);
  const page = pageOf(rows, window);
  const answerRows = await answersOf(
    db,
    page.items.map(({ articleId }) => articleId),
  );
  const reportedOf = await reportedEvents(
    db,
    answerRows.map(({ matchedEventId }) => matchedEventId),
  );
  const answers = Map.groupBy(answerRows, (row) => row.articleId);
  const retentionDays = await getParam(db, 'collection.notRelevantRetentionDays');
  return {
    ...page,
    items: page.items.map(({ retentionClockStartedAt, ...row }) => ({
      ...row,
      retainedPublishedAt: instant(row.retainedPublishedAt),
      deletionDueAt: deletionDueAt(retentionClockStartedAt, retentionDays),
      answers: (answers.get(row.articleId) ?? []).map(({ answer, matchedEventId }) => ({
        ...answer,
        reportedEvent: reportedOf(matchedEventId, row.link),
      })),
    })),
  };
}
