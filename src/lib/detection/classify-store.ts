// The writing of what a classification decided for one item of the queue (DET-20 to DET-26,
// DET-34, DET-53, CL-DET-01, CL-DET-03): each part judged again under its lock, then its
// result with its facts, or its attempts and its mark of failure, and the status of the
// article. What the answers make of each part comes from classify-outcomes.ts, the facts are
// written by classify-facts.ts, and the caller routes the created events. Internal to the
// module, for the classification of the queue.
import 'server-only';

import { asc, eq, inArray, is, TransactionRollbackError } from 'drizzle-orm';

import { INSTRUCTIONS_VERSION } from '@/lib/ai-exchange';
import { articleParts, articles, classificationResults } from '@/lib/db';
import { getParam } from '@/lib/params';
import { variantsOfActivePlayers } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { validatedSheets } from '@/lib/taxonomy';
import { now } from '@/lib/time';

import { storeFacts } from './classify-facts';
import { judgeFacts } from './classify-outcomes';
import { recomputeStatuses } from './grouping-checks';

import type { FactCounts, ListsChanged, StoredFacts } from './classify-facts';
import type { PartOutcome } from './classify-outcomes';
import type { DetectionCounters } from './runs';
import type { NewArticlePartRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Err, Result } from '@/lib/result';

/**
 * What the classification of one item hands over to be written: the outcome of each
 * submitted part of its one article, the validated types that were sent, each with the
 * version of its sheet (DET-53), and the pass that the fact of a new proposal names (TEL-19).
 */
export type ClassifiedItem = Readonly<{
  outcomes: readonly PartOutcome[];
  validatedTypes: readonly Readonly<{ eventTypeId: string; sheetVersion: number }>[];
  passId?: string;
}>;

/** The counters of the item: those of its facts, and those of its article, each 0 or 1 (CL-DET-25). */
type ItemCounts = FactCounts &
  Readonly<
    Pick<
      DetectionCounters,
      'articlesClassified' | 'articlesClassifiedWithoutFact' | 'articlesFailed'
    >
  >;

/**
 * What the item gave: the events created, in the order of their creation, which the caller
 * routes in the same transaction; the events that existed before and gained the article,
 * each once; and what the item adds to the counters of the run (DET-55).
 */
export type StoredItem = Readonly<{
  createdEventIds: readonly number[];
  attachedEventIds: readonly number[];
  counters: ItemCounts;
}>;

/**
 * What became of a part: classified, with what its facts gave and whether its answer holds
 * one; marked failed; erased, when its result matched a withdrawal fingerprint (CL-COL-16);
 * or left without a result, waiting or closed.
 */
type StoredPart =
  | (Readonly<{ kind: 'classified'; hasFact: boolean }> & StoredFacts)
  | Readonly<{ kind: 'failed' | 'erased' | 'without_result' }>;

/** What the parts of an item are judged by, read once under their locks. */
type Judging = Readonly<{
  item: ClassifiedItem;
  activePlayerIds: ReadonlySet<string>;
  validatedTypeIds: ReadonlySet<string>;
  threshold: number;
}>;

type Answer = Extract<PartOutcome, Readonly<{ kind: 'answered' }>>;

// A part that leaves the queue holds neither a place in it nor a mark of failure.
const OUT_OF_QUEUE = {
  queueEntryKind: null,
  queuedAt: null,
  classificationFailedAt: null,
} as const;

/**
 * Locks the rows of the submitted parts, in ascending id, and gives in that order the
 * outcomes that still stand: those of a part that is still pending, at the place in the
 * queue that it had when the request was built. An outcome of a part gone, classified
 * meanwhile or queued again since is dropped, whatever it says.
 */
async function standingOutcomes(
  tx: Transaction,
  outcomes: readonly PartOutcome[],
): Promise<readonly PartOutcome[]> {
  const partIds = outcomes.map(({ part }) => part.id);
  const rows = await tx
    .select({ id: articleParts.id, status: articleParts.status, queuedAt: articleParts.queuedAt })
    .from(articleParts)
    .where(inArray(articleParts.id, partIds))
    .orderBy(asc(articleParts.id))
    .for('update');
  return rows
    .filter(({ status }) => status === 'pending')
    .flatMap(({ id, queuedAt }) =>
      outcomes.filter(
        ({ part }) => part.id === id && part.queuedAt?.getTime() === queuedAt?.getTime(),
      ),
    );
}

/** Reads what the parts of `item` are judged by: the active players, the validated types, the threshold. */
async function readJudging(tx: Transaction, item: ClassifiedItem): Promise<Judging> {
  const active = await variantsOfActivePlayers(tx);
  const sheets = await validatedSheets(tx, 'classification');
  return {
    item,
    activePlayerIds: new Set(active.map(({ playerId }) => playerId)),
    validatedTypeIds: new Set(sheets.map(({ id }) => id)),
    threshold: await getParam(tx, 'detection.threshold'),
  };
}

/** Writes `columns` on the part `partId`. */
async function setPart(
  tx: Transaction,
  partId: number,
  columns: Partial<NewArticlePartRow>,
): Promise<void> {
  await tx.update(articleParts).set(columns).where(eq(articleParts.id, partId));
}

/** Stores the model's result of a part with its provenance, and gives its identifier (DET-53). */
async function storeResult(
  tx: Transaction,
  { part, modelId, attemptNumber }: Answer,
  validatedTypes: ClassifiedItem['validatedTypes'],
): Promise<number> {
  const [row] = await tx
    .insert(classificationResults)
    .values({
      articlePartId: part.id,
      origin: 'model',
      classifiedAt: new Date(now()),
      instructionsVersion: INSTRUCTIONS_VERSION,
      modelId,
      attemptNumber,
      validatedTypes,
    })
    .returning({ id: classificationResults.id });
  if (row === undefined) {
    throw new Error('The insert of a classification result returned no row.');
  }
  return row.id;
}

/**
 * Writes a usable answer: the part leaves the queue, then its result, its facts and the
 * status of the article (DET-16, DET-53, CL-DET-01). Nothing more is written for a part
 * whose result grouping has erased (CL-COL-16).
 */
async function writeAnswer(
  tx: Transaction,
  answer: Answer,
  { item, threshold }: Judging,
): Promise<Result<StoredPart, ListsChanged>> {
  const { part, facts, attemptNumber } = answer;
  const hasFact = facts.length > 0;
  await setPart(tx, part.id, {
    ...OUT_OF_QUEUE,
    status: 'classified',
    cycleAttempts: attemptNumber,
    notRelevantReason: hasFact ? null : 'no_fact',
  });
  const resultId = await storeResult(tx, answer, item.validatedTypes);
  const result = { partId: part.id, resultId, passId: item.passId };
  const stored = await storeFacts(tx, result, judgeFacts(facts, threshold));
  if (!stored.ok) {
    return stored;
  }
  if (stored.value === null) {
    return ok({ kind: 'erased' });
  }
  await recomputeStatuses(tx, [part.articleId]);
  return ok({ kind: 'classified', hasFact, ...stored.value });
}

/** Runs `write` in a savepoint of `tx`: its failure undoes what it wrote, and nothing else. */
async function inSavepoint<T, E>(
  tx: Transaction,
  write: (savepoint: Transaction) => Promise<Result<T, E>>,
): Promise<Result<T, E>> {
  let failure: Err<E> | undefined;
  try {
    return await tx.transaction(async (savepoint) => {
      const written = await write(savepoint);
      if (!written.ok) {
        failure = written;
        savepoint.rollback();
      }
      return written;
    });
  } catch (error) {
    // The driver signals the rollback asked above with this error, and the failure is the answer.
    // The error can come from another copy of drizzle-orm, so `is` knows it by its kind.
    if (failure !== undefined && is(error, TransactionRollbackError)) {
      return failure;
    }
    throw error;
  }
}

/**
 * Stores a usable answer in a savepoint of its own. When a type or an entry that it names
 * changed during the call, nothing of it is written, and the part waits for the refreshed
 * lists with the unusable submissions that preceded this answer as its attempts.
 */
async function storeAnswer(tx: Transaction, answer: Answer, judging: Judging): Promise<StoredPart> {
  const isTypeChanged = answer.facts.some(
    (fact) => fact.kind === 'validated_type' && !judging.validatedTypeIds.has(fact.eventTypeId),
  );
  const written = isTypeChanged
    ? err('lists_changed')
    : await inSavepoint(tx, async (savepoint) => writeAnswer(savepoint, answer, judging));
  if (written.ok) {
    return written.value;
  }
  await setPart(tx, answer.part.id, { cycleAttempts: answer.attemptNumber - 1 });
  return { kind: 'without_result' };
}

/**
 * Writes what `outcome` makes of its part: closed, its answer dropped, when its player is no
 * longer active (CL-DET-23); its answer stored; or, without a usable one, its attempts and,
 * once it has no submission left, the mark of its failure, its place in the queue unchanged
 * (DET-22, CL-DET-03).
 */
async function storePart(
  tx: Transaction,
  outcome: PartOutcome,
  judging: Judging,
): Promise<StoredPart> {
  const { part } = outcome;
  if (!judging.activePlayerIds.has(part.playerId)) {
    const notRelevantReason = 'no_followed_player';
    await setPart(tx, part.id, { ...OUT_OF_QUEUE, status: 'closed', notRelevantReason });
    await recomputeStatuses(tx, [part.articleId]);
    return { kind: 'without_result' };
  }
  if (outcome.kind === 'answered') {
    return storeAnswer(tx, outcome, judging);
  }
  if (outcome.kind === 'waiting') {
    await setPart(tx, part.id, { cycleAttempts: outcome.attempts });
    return { kind: 'without_result' };
  }
  const classificationFailedAt = new Date(now());
  await setPart(tx, part.id, { cycleAttempts: outcome.attempts, classificationFailedAt });
  return { kind: 'failed' };
}

/** What the parts of the item gave together: their events, and their counters per fact and per article. */
function storedItemOf(parts: readonly StoredPart[]): StoredItem {
  const classified = parts.filter((part) => part.kind === 'classified');
  const isClassified = classified.length > 0;
  const total = (counter: keyof FactCounts): number =>
    classified.reduce((sum, { counts }) => sum + counts[counter], 0);
  return {
    createdEventIds: classified.flatMap(({ createdEventIds }) => createdEventIds),
    attachedEventIds: classified.flatMap(({ attachedEventIds }) => attachedEventIds),
    counters: {
      articlesClassified: Number(isClassified),
      articlesClassifiedWithoutFact: Number(
        isClassified && classified.every(({ hasFact }) => !hasFact),
      ),
      articlesFailed: Number(parts.some(({ kind }) => kind === 'failed')),
      eventsCreated: total('eventsCreated'),
      factsAttachedToExistingEvent: total('factsAttachedToExistingEvent'),
      factsBelowThreshold: total('factsBelowThreshold'),
      factsBelowCoverageThreshold: total('factsBelowCoverageThreshold'),
      factsOld: total('factsOld'),
      factsAlreadyReportedByBacktest: total('factsAlreadyReportedByBacktest'),
      proposalsSubmitted: total('proposalsSubmitted'),
      occurrencesAdded: total('occurrencesAdded'),
      descriptionsReplaced: total('descriptionsReplaced'),
    },
  };
}

/**
 * Writes, in the caller's transaction `tx`, what the classification of one item decided for
 * the parts of its article (DET-20 to DET-26, DET-34, DET-53, CL-DET-01, CL-DET-03). It locks
 * the rows of these parts first, in ascending id, reads them again and handles them in that
 * order, since the call lasted and the world may have moved. An outcome is dropped, and
 * nothing written, for a part gone, no longer pending or queued again since its request was
 * built; the part of a player no longer active is closed (CL-DET-23); an answer that names a
 * type no longer validated, or an entry of the list that changed, leaves its part waiting for
 * the refreshed lists. Every other answer is stored whole, in a savepoint of its own, unless
 * it matches a withdrawal fingerprint, when nothing of it stays (CL-DET-21, CL-COL-16); a part
 * without a usable answer keeps its place in the queue with its attempts, marked once it has
 * failed (DET-22). A fact at `detection.threshold`, read here, passes; a change of it reaches
 * no earlier event (DET-24, DET-26).
 *
 * The caller holds the rows of the players of these parts `for no key update`, taken in
 * ascending id at the start of the transaction, before any part or event is locked
 * (CL-BKT-32): this function locks no player's row. It routes nothing and records no
 * recalculation, which grouping records itself when an attachment moves the reference date
 * of an event (DET-31). Gives the events created, for their routing, the existing events that
 * gained the article, and the counters of the item (DET-55, CL-DET-25): a result erased for a
 * fingerprint counts nowhere, nor do the other results of an article erased with it.
 */
export async function storeItem(tx: Transaction, item: ClassifiedItem): Promise<StoredItem> {
  const standing = await standingOutcomes(tx, item.outcomes);
  const [first] = standing;
  if (first === undefined) {
    return storedItemOf([]);
  }
  const judging = await readJudging(tx, item);
  const parts: StoredPart[] = [];
  for (const outcome of standing) {
    parts.push(await storePart(tx, outcome, judging));
  }
  const isArticleErased =
    parts.some(({ kind }) => kind === 'erased') &&
    (await tx.$count(articles, eq(articles.id, first.part.articleId))) === 0;
  return storedItemOf(isArticleErased ? [] : parts);
}
