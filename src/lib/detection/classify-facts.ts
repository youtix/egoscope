// The writing of the facts of a part's new result (DET-16, DET-20, DET-24, DET-34,
// CL-DET-03, CL-DET-18, CL-DET-21): those that close at once, those of a validated type
// through grouping, those without one through the taxonomy, and the earlier facts that the
// result supersedes. Internal to the module, for classify-store.ts, from which it is split
// for its size: that file writes the part and its result before, and the article's status
// after.
import 'server-only';

import { and, eq, inArray, ne } from 'drizzle-orm';

import { classificationFacts, classificationResults, events } from '@/lib/db';
import { err, ok } from '@/lib/result';

import { groupFacts } from './grouping';
import { handOverFact } from './proposal-facts';

import type { ClosedFact, JudgedFacts } from './classify-outcomes';
import type { Grouped } from './grouping';
import type { DetectionCounters } from './runs';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** The counters that the facts of a result add to, each per fact (DET-55, CL-DET-25). */
export type FactCounts = Readonly<
  Pick<
    DetectionCounters,
    | 'eventsCreated'
    | 'factsAttachedToExistingEvent'
    | 'factsBelowThreshold'
    | 'factsBelowCoverageThreshold'
    | 'factsOld'
    | 'factsAlreadyReportedByBacktest'
    | 'proposalsSubmitted'
    | 'occurrencesAdded'
    | 'descriptionsReplaced'
  >
>;

/**
 * What the facts of a result gave: the events created, in the order of their creation, the
 * events that existed before and gained the article, each once, and the counts.
 */
export type StoredFacts = Readonly<{
  createdEventIds: readonly number[];
  attachedEventIds: readonly number[];
  counts: FactCounts;
}>;

/** Why the facts cannot be stored: an entry that one names changed since the lists were sent. */
export type ListsChanged = 'lists_changed';

/** The result that its caller has just written, its part, and the pass that a new proposal names (TEL-19). */
type NewResult = Readonly<{ partId: number; resultId: number; passId: string | undefined }>;

// What grouping would answer for a result that hands it no fact.
const NOTHING_TO_GROUP: Grouped = {
  resultStored: true,
  eventIds: [],
  attachedEventIds: [],
  eventsCreated: 0,
  factsAttachedToExistingEvent: 0,
  factsBelowCoverageThreshold: 0,
  factsAlreadyReportedByBacktest: 0,
};

/**
 * Stores the facts that close before grouping, each whole with its reason, so that the
 * answer stays readable (DET-20, DET-24); an event deleted since the answer is designated no
 * more, as grouping has it.
 */
async function storeClosed(
  tx: Transaction,
  resultId: number,
  closed: readonly ClosedFact[],
): Promise<void> {
  if (closed.length === 0) {
    return;
  }
  const designated = closed.flatMap(({ columns }) => columns.designatedEventId ?? []);
  const rows = await tx
    .select({ id: events.id })
    .from(events)
    .where(inArray(events.id, designated));
  const existing = new Set<number | null>(rows.map(({ id }) => id));
  await tx.insert(classificationFacts).values(
    closed.map(({ reason, columns }) => ({
      ...columns,
      classificationResultId: resultId,
      kind: 'validated_type' as const,
      designatedEventId: existing.has(columns.designatedEventId) ? columns.designatedEventId : null,
      outcome: 'not_relevant' as const,
      notRelevantReason: reason,
    })),
  );
}

/**
 * Hands one fact to the taxonomy; a suggested name that it refuses, blank or without a
 * letter or a digit, is replaced as a name that fails a text check is (CL-DET-18).
 */
async function handOver(
  tx: Transaction,
  fact: Parameters<typeof handOverFact>[1],
  options: Parameters<typeof handOverFact>[2],
): ReturnType<typeof handOverFact> {
  const handed = await handOverFact(tx, fact, options);
  const isNameRefused =
    !handed.ok && handed.error.kind === 'invalid_fields' && handed.error.fields.name !== undefined;
  return isNameRefused && fact.kind === 'new_type'
    ? handOverFact(tx, { ...fact, suggestedTypeName: null }, options)
    : handed;
}

/**
 * Hands `facts`, those of the result without a validated type, to the taxonomy in order,
 * and counts what they gave (DET-34); an entry that changed since the lists were sent is the
 * answer, and any other refusal a bug.
 */
async function handOverAll(
  tx: Transaction,
  { resultId, passId }: NewResult,
  facts: JudgedFacts['toTaxonomy'],
): Promise<Result<Pick<FactCounts, 'proposalsSubmitted' | 'occurrencesAdded'>, ListsChanged>> {
  const options = passId === undefined ? {} : { passId };
  let proposalsSubmitted = 0;
  let occurrencesAdded = 0;
  for (const fact of facts) {
    const handed = await handOver(tx, { ...fact, classificationResultId: resultId }, options);
    if (handed.ok) {
      proposalsSubmitted += handed.value.proposalsSubmitted;
      occurrencesAdded += handed.value.occurrencesAdded;
      continue;
    }
    const { kind } = handed.error;
    if (kind === 'invalid_fields' || kind === 'article_status_refused') {
      throw new Error(`A fact of a classification was not handed over: ${kind}.`);
    }
    return err('lists_changed');
  }
  return ok({ proposalsSubmitted, occurrencesAdded });
}

/**
 * Supersedes what the earlier results of the part left not relevant, now that the new one
 * answers for it: an attached fact and one linked to a proposal stay (CL-DET-03), and no
 * superseded fact keeps a description (DSN-15).
 */
async function supersedeEarlier(tx: Transaction, { partId, resultId }: NewResult): Promise<void> {
  const earlier = tx
    .select({ id: classificationResults.id })
    .from(classificationResults)
    .where(
      and(eq(classificationResults.articlePartId, partId), ne(classificationResults.id, resultId)),
    );
  await tx
    .update(classificationFacts)
    .set({
      outcome: 'superseded',
      notRelevantReason: null,
      matchedHistoricalEventId: null,
      description: null,
    })
    .where(
      and(
        inArray(classificationFacts.classificationResultId, earlier),
        eq(classificationFacts.outcome, 'not_relevant'),
      ),
    );
}

/**
 * Writes, in the caller's transaction `tx`, the judged facts of a part's `result`, which the
 * caller has just written, the part no longer pending, in the order that grouping sets: the
 * facts that close at once, each with its reason (DET-20, DET-24); those of a validated type,
 * through grouping; those without one, through the taxonomy (DET-34), a refused name replaced
 * (CL-DET-18); then the earlier facts of the part that the result supersedes (CL-DET-03). The
 * caller derives the article's status afterwards.
 *
 * Gives what the facts gave, or null when the result matched a withdrawal fingerprint:
 * grouping has then erased it, and nothing more is written for the part (CL-DET-21,
 * CL-COL-16). When an entry of the do-not-repropose list changed since it was sent, the
 * failure leaves the caller to roll back.
 */
export async function storeFacts(
  tx: Transaction,
  result: NewResult,
  judged: JudgedFacts,
): Promise<Result<StoredFacts | null, ListsChanged>> {
  const { resultId } = result;
  const { closed, toGroup, toTaxonomy, descriptionsReplaced } = judged;
  await storeClosed(tx, resultId, closed);
  // Without a fact to group, grouping would derive the article's status before its other
  // facts are stored.
  const { resultStored, eventIds, attachedEventIds, ...groupCounts } =
    toGroup.length === 0
      ? NOTHING_TO_GROUP
      : await groupFacts(tx, { origin: 'model', resultId, facts: toGroup });
  if (!resultStored) {
    return ok(null);
  }
  const handed = await handOverAll(tx, result, toTaxonomy);
  if (!handed.ok) {
    return handed;
  }
  await supersedeEarlier(tx, result);
  const factsOld = closed.filter(({ reason }) => reason === 'old_fact').length;
  const closedCounts = { factsOld, factsBelowThreshold: closed.length - factsOld };
  const counts = { ...groupCounts, ...handed.value, ...closedCounts, descriptionsReplaced };
  return ok({ createdEventIds: eventIds, attachedEventIds, counts });
}
