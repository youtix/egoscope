// The grouping of a part's new classification result into detected events (DET-27 to
// DET-32, DET-58, detection.md section 2.2), internal to the module: the classification pass
// and the owner's actions call it in their transaction, then route the events it created.
// What becomes of each fact is decided in grouping-plan.ts, the coverage wait sits in
// grouping-coverage.ts, the fingerprint and historical checks in grouping-checks.ts, the
// creation of an event in grouping-create.ts and its recomputation in grouping-reference.ts.
import 'server-only';

import { and, eq, inArray } from 'drizzle-orm';

import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
} from '@/lib/db';
import { now, toEpochMs } from '@/lib/time';

import {
  eraseMatchedResults,
  historicalCheck,
  historicalEvents,
  recomputeStatuses,
} from './grouping-checks';
import { createEvent, settingsOf, storeFact } from './grouping-create';
import { planFacts, withdrawnMatch } from './grouping-plan';
import { refreshEvent } from './grouping-reference';

import type { HistoricalEvent } from './grouping-checks';
import type { CoverageGroup } from './grouping-coverage';
import type { Fact, Outcome, ResultSource, Settings } from './grouping-create';
import type { GroupingRequest, Planned } from './grouping-plan';
import type { Transaction } from '@/lib/db';
import type { DetectedEvent } from '@/lib/events';

/**
 * What grouping did with the result (DET-55, CL-DET-25): whether it is stored, the events
 * it created, for their routing, the existing events to which it attached the article, and
 * the counts of its facts by what became of them.
 */
export type Grouped = Readonly<{
  resultStored: boolean;
  eventIds: readonly number[];
  attachedEventIds: readonly number[];
  eventsCreated: number;
  factsAttachedToExistingEvent: number;
  factsBelowCoverageThreshold: number;
  factsAlreadyReportedByBacktest: number;
}>;

/**
 * What became of one fact: the count it joins, if any, the event it created, if any, and
 * the existing event to which it attached the article, if it did.
 */
type Applied = Readonly<{
  counted: 'attached' | 'waiting' | 'reported' | null;
  eventId: number | null;
  attachedEventId?: number;
}>;

/**
 * A fact to store, in the result of `source`, under the settings of this grouping, with
 * the player's historical events, read once for the result (DET-58).
 */
type Storing = Readonly<{
  source: ResultSource;
  fact: Fact;
  settings: Settings;
  historical: readonly HistoricalEvent[];
}>;

const NOT_STORED: Grouped = {
  resultStored: false,
  eventIds: [],
  attachedEventIds: [],
  eventsCreated: 0,
  factsAttachedToExistingEvent: 0,
  factsBelowCoverageThreshold: 0,
  factsAlreadyReportedByBacktest: 0,
};

/** The part and article of the result `resultId`, which the caller has just written. */
async function sourceOf(tx: Transaction, resultId: number): Promise<ResultSource> {
  const [row] = await tx
    .select({
      resultId: classificationResults.id,
      partId: articleParts.id,
      playerId: articleParts.playerId,
      articleId: articles.id,
      outletName: articles.outletName,
      link: articles.link,
      at: articles.retainedPublishedAt,
      precision: articles.retainedPublishedAtPrecision,
    })
    .from(classificationResults)
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .innerJoin(articles, eq(articles.id, articleParts.articleId))
    .where(eq(classificationResults.id, resultId));
  if (row === undefined) {
    throw new Error('Grouping groups a result that its caller has just written.');
  }
  return { ...row, at: toEpochMs(row.at.getTime()) };
}

/** The outcome of a fact that a backtest already reported, linked to its historical event (DET-58). */
const reported = (historicalEventId: number, fact: Fact): Outcome => ({
  outcome: 'not_relevant',
  notRelevantReason: 'already_reported_by_backtest',
  matchedHistoricalEventId: historicalEventId,
  description: fact.columns.description,
});

/**
 * Attaches the article to the designated event, its type unchanged and a dismissed event
 * staying dismissed (DET-28, DET-44), then recomputes the event (DET-31); a fact
 * designating an event that the article already sources is superseded into it instead,
 * with no new attachment (CL-DET-03).
 */
async function attachTo(
  tx: Transaction,
  { source, fact, settings }: Storing,
  event: DetectedEvent,
): Promise<Applied> {
  const eventId = event.playerEventId;
  const sourced = await tx
    .select({ id: articleAttachments.id })
    .from(articleAttachments)
    .where(
      and(
        eq(articleAttachments.articleId, source.articleId),
        eq(articleAttachments.playerEventId, eventId),
      ),
    );
  if (sourced.length > 0) {
    const superseded = { outcome: 'superseded', supersededIntoEventId: eventId } as const;
    await storeFact(tx, { source, fact }, { ...superseded, description: null });
    return { counted: null, eventId: null };
  }
  const outcome = { outcome: 'attached', description: null } as const;
  const factId = await storeFact(tx, { source, fact }, outcome);
  await tx.insert(articleAttachments).values({
    articleId: source.articleId,
    playerEventId: eventId,
    classificationFactId: factId,
    attachedAt: new Date(now()),
  });
  await refreshEvent(tx, event, settings.thresholds);
  return { counted: 'attached', eventId: null, attachedEventId: eventId };
}

/**
 * Creates the event of a fact, alone or with its coverage group, unless a historical
 * event of its type is the same fact (DET-58, CA-DET-34): then the fact and its group are
 * already reported, linked to it. The owner's fact skips that match, which he has
 * confirmed or declined (DET-13, DET-49), but not the possible duplicate (CL-DET-10).
 */
async function createOrReport(
  tx: Transaction,
  storing: Storing,
  group: CoverageGroup<ResultSource> | null,
): Promise<Applied> {
  const { source, fact, settings, historical } = storing;
  const wouldBe = { source, eventTypeId: fact.columns.eventTypeId, group };
  const check = historicalCheck(historical, wouldBe, settings.windowDays);
  const sameFact = fact.origin === 'model' ? check.sameFactAs : null;
  if (sameFact === null) {
    const creation = { ...storing, group, possibleDuplicate: check.possibleDuplicate };
    return { counted: null, eventId: await createEvent(tx, creation) };
  }
  await storeFact(tx, { source, fact }, reported(sameFact, fact));
  const memberIds = (group?.members ?? []).map(({ factId }) => factId);
  await tx
    .update(classificationFacts)
    .set({ notRelevantReason: 'already_reported_by_backtest', matchedHistoricalEventId: sameFact })
    .where(inArray(classificationFacts.id, memberIds));
  return { counted: 'reported', eventId: null };
}

/** Stores one planned fact with its outcome, and says what became of it. */
async function apply(tx: Transaction, storing: Storing, { plan }: Planned): Promise<Applied> {
  const { source, fact } = storing;
  switch (plan.kind) {
    case 'designated': {
      return attachTo(tx, storing, plan.event);
    }
    case 'reported': {
      await storeFact(tx, { source, fact }, reported(plan.historicalEventId, fact));
      return { counted: 'reported', eventId: null };
    }
    case 'wait': {
      const waiting: Outcome = {
        outcome: 'not_relevant',
        notRelevantReason: 'below_coverage_threshold',
      };
      await storeFact(tx, { source, fact }, waiting);
      return { counted: 'waiting', eventId: null };
    }
    case 'create': {
      return createOrReport(tx, storing, plan.group);
    }
  }
}

/**
 * Stores each planned fact in its order, with the player's historical events read once for
 * the result when one of its facts would create an event (DET-58), and says what became
 * of each.
 */
async function applyAll(
  tx: Transaction,
  { source, settings }: Pick<Storing, 'source' | 'settings'>,
  planned: readonly Planned[],
): Promise<readonly Applied[]> {
  const isCreating = planned.some(({ plan }) => plan.kind === 'create');
  const historical = isCreating ? await historicalEvents(tx, source.playerId) : [];
  const applied: Applied[] = [];
  for (const each of planned) {
    applied.push(await apply(tx, { source, fact: each.fact, settings, historical }, each));
  }
  return applied;
}

/**
 * The counts of the facts by what became of them, the events created (DET-55) and the
 * existing events that gained the article, each once, since a second fact that designates
 * one is superseded into it (CL-DET-03).
 */
function tally(applied: readonly Applied[]): Grouped {
  const count = (counted: Applied['counted']): number =>
    applied.filter((each) => each.counted === counted).length;
  const eventIds = applied.flatMap(({ eventId }) => eventId ?? []);
  return {
    resultStored: true,
    eventIds,
    attachedEventIds: applied.flatMap(({ attachedEventId }) => attachedEventId ?? []),
    eventsCreated: eventIds.length,
    factsAttachedToExistingEvent: count('attached'),
    factsBelowCoverageThreshold: count('waiting'),
    factsAlreadyReportedByBacktest: count('reported'),
  };
}

/**
 * Groups, in the caller's transaction `tx`, the facts of a part's new result into detected
 * events, in the order of detection.md section 2.2, the caller having applied the
 * detection threshold and the old-fact rule (DET-17, DET-27 to DET-32, DET-58, CL-DET-01,
 * CL-DET-03, CL-DET-06, CL-DET-07, CL-DET-10, CL-DET-21, CL-DET-27, CL-COL-16). Each fact
 * is stored with its outcome: attached to the event it designates, or superseded into it
 * when the article already sources it; already reported by a backtest; waiting for its
 * coverage threshold; or attached to a new event of its player and type, dated at its
 * article's retained instant, or at the article that brings its group to the threshold.
 * When a model's fact that would create an event matches a live withdrawal fingerprint,
 * nothing of the result is stored, which the caller then leaves alone: grouping erases it
 * with its facts before the transaction commits (CL-COL-16). The status of every article
 * whose facts changed is recomputed. Gives the events created, for their routing, the
 * existing events that gained the article, and the counts of the request's facts (DET-55).
 */
export async function groupFacts(tx: Transaction, request: GroupingRequest): Promise<Grouped> {
  const source = await sourceOf(tx, request.resultId);
  const settings = await settingsOf(tx);
  const planned = await planFacts(tx, { source, settings }, request);
  const withdrawn = await withdrawnMatch(tx, source, planned);
  if (withdrawn.matches) {
    const earlier = withdrawn.groups.flatMap(({ members }) => members);
    await eraseMatchedResults(tx, source, earlier);
    return NOT_STORED;
  }
  const applied = await applyAll(tx, { source, settings }, planned);
  const grouped = planned.flatMap(({ plan }) =>
    plan.kind === 'create' ? (plan.group?.members ?? []) : [],
  );
  const articleIds = new Set([source.articleId, ...grouped.map(({ articleId }) => articleId)]);
  await recomputeStatuses(tx, [...articleIds]);
  return tally(applied);
}
