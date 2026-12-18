// The coverage wait of grouping (CL-DET-27): the facts of a type whose sheet carries a
// coverage threshold of N distinct outlets within D days wait, grouped per player and type,
// until their articles reach it, and the article that brings the N-th outlet dates the event.
import 'server-only';

import { and, eq, gte, lte } from 'drizzle-orm';

import { articleParts, articles, classificationFacts, classificationResults } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import type { ClassificationFactRow } from './types';
import type { Transaction } from '@/lib/db';
import type { DetectedReference } from '@/lib/events';
import type { CoverageThreshold } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

const MS_PER_DAY = 86_400_000;

/** An article as grouping dates it: its outlet name and its retained instant with its precision (COL-25, DET-30). */
export type DatedArticle = Readonly<{
  articleId: number;
  outletName: string;
  at: EpochMs;
  precision: DetectedReference['precision'];
}>;

/** A stored fact waiting for its coverage threshold, with its article and what an event takes from it. */
export type WaitingFact = DatedArticle &
  Pick<
    ClassificationFactRow,
    'description' | 'detectionConfidence' | 'injuryReturn' | 'gameStakes'
  > &
  Readonly<{ factId: number; resultId: number; partId: number; link: string }>;

/** A group that reaches its threshold: the article that dates its event, and the waiting facts it holds. */
export type CoverageGroup<N extends DatedArticle> = Readonly<{
  reference: WaitingFact | N;
  members: readonly WaitingFact[];
}>;

/**
 * Orders articles for the coverage threshold and the reference date (DET-30, CL-DET-27):
 * the earlier instant first and, at one instant, the article collected first.
 */
export function byInstant(left: DatedArticle, right: DatedArticle): number {
  return left.at === right.at ? left.articleId - right.articleId : left.at - right.at;
}

/** Whether `article` lies within `days` days of `at`, both bounds included (CL-DET-27). */
const isWithin = (article: DatedArticle, at: EpochMs, days: number): boolean =>
  Math.abs(article.at - at) <= days * MS_PER_DAY;

/**
 * The article at which `dated` first meets `threshold` (CL-DET-27): the earliest one whose
 * window, the articles from D days before it up to it, holds N distinct outlet names; at
 * one instant, the article collected first comes first. Null while no window does.
 */
export function thresholdArticle<A extends DatedArticle>(
  dated: readonly A[],
  threshold: CoverageThreshold,
): A | null {
  const ordered = dated.toSorted(byInstant);
  const found = ordered.find((article, index) => {
    const window = ordered
      .slice(0, index + 1)
      .filter((earlier) => isWithin(earlier, article.at, threshold.days));
    return new Set(window.map(({ outletName }) => outletName)).size >= threshold.outlets;
  });
  return found ?? null;
}

/**
 * The group that `newcomer` brings to its threshold, or null when it waits (CL-DET-27): the
 * waiting facts within D days of it, with it, reach N distinct outlets within D days; the
 * article that brings the N-th outlet is the reference, and the group holds every waiting
 * fact within D days of that article.
 */
export function coverageGroup<N extends DatedArticle>(
  waiting: readonly WaitingFact[],
  newcomer: N,
  threshold: CoverageThreshold,
): CoverageGroup<N> | null {
  const near = waiting.filter((fact) => isWithin(fact, newcomer.at, threshold.days));
  const reference = thresholdArticle<WaitingFact | N>([...near, newcomer], threshold);
  if (reference === null) {
    return null;
  }
  const members = waiting.filter((fact) => isWithin(fact, reference.at, threshold.days));
  return { reference, members };
}

/**
 * The facts of `playerId` and `eventTypeId` waiting for their coverage threshold whose
 * articles lie within twice `days` days of `around`, every one that a group around it can
 * hold (CL-DET-27), each with its article.
 */
export async function waitingFacts(
  tx: Transaction,
  {
    playerId,
    eventTypeId,
    around,
    days,
  }: Readonly<{ playerId: string; eventTypeId: string; around: EpochMs; days: number }>,
): Promise<readonly WaitingFact[]> {
  const reach = 2 * days * MS_PER_DAY;
  const from = new Date(around - reach);
  const to = new Date(around + reach);
  const rows = await tx
    .select({
      factId: classificationFacts.id,
      resultId: classificationResults.id,
      partId: articleParts.id,
      articleId: articles.id,
      outletName: articles.outletName,
      link: articles.link,
      at: articles.retainedPublishedAt,
      precision: articles.retainedPublishedAtPrecision,
      description: classificationFacts.description,
      detectionConfidence: classificationFacts.detectionConfidence,
      injuryReturn: classificationFacts.injuryReturn,
      gameStakes: classificationFacts.gameStakes,
    })
    .from(classificationFacts)
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .innerJoin(articles, eq(articles.id, articleParts.articleId))
    .where(
      and(
        eq(classificationFacts.notRelevantReason, 'below_coverage_threshold'),
        eq(classificationFacts.eventTypeId, eventTypeId),
        eq(articleParts.playerId, playerId),
        gte(articles.retainedPublishedAt, from),
        lte(articles.retainedPublishedAt, to),
      ),
    );
  return rows.map((row) => ({ ...row, at: toEpochMs(row.at.getTime()) }));
}
