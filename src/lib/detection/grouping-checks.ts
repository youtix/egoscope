// The two checks grouping runs before a model's fact creates an event (CL-DET-21, DET-58),
// and the erasure of a result that matches a withdrawal fingerprint (CL-COL-16).
import 'server-only';

import { and, eq, inArray, ne, notExists, notInArray } from 'drizzle-orm';

import { eraseArticlesWithoutRole } from '@/lib/collection';
import {
  articleParts,
  classificationFacts,
  classificationResults,
  events,
  eventSources,
} from '@/lib/db';
import { fingerprintSubjectOf, matchesWithdrawalFingerprint } from '@/lib/events';
import { classify, cleanLink } from '@/lib/stats-engine';

import { deriveArticleStatus } from './article-status';

import type { Transaction } from '@/lib/db';
import type { FingerprintSubject } from '@/lib/events';
import type { ComparedEvent } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * The event that a fact would create, as the checks compare it: the article of its result,
 * its type, and the coverage group it brings to its threshold, if any, whose reference
 * article dates the event and whose articles all source it (CL-DET-27).
 */
type WouldBeEvent = Readonly<{
  source: Readonly<{ playerId: string; at: EpochMs; link: string }>;
  eventTypeId: string;
  group: Readonly<{
    reference: Readonly<{ at: EpochMs }>;
    members: readonly Readonly<{ link: string }>[];
  }> | null;
}>;

/** A historical event of the player as the correspondence compares it, with its identifier. */
export type HistoricalEvent = ComparedEvent & Readonly<{ id: number }>;

/**
 * What the player's historical events are to the would-be event (DET-58, CL-DET-10): the
 * first recorded of those of its type that correspond to it, or null, and whether one of
 * another type is close to it.
 */
type HistoricalCheck = Readonly<{
  sameFactAs: number | null;
  possibleDuplicate: boolean;
}>;

/** A stored result that an erasure of CL-COL-16 reaches, with its part and article. */
type ResultOfPart = Readonly<{ resultId: number; partId: number; articleId: number }>;

// The outcomes that keep their fact, and its result, beyond an erasure (CL-COL-16).
const KEPT_OUTCOMES = ['attached', 'linked_to_proposal'] as const;

/**
 * Whether each subject matches a live withdrawal fingerprint of the ledger, in its order:
 * on its own day or on another day of the window, each a match (CL-DET-21, CL-DSN-06).
 */
export async function matchesFingerprint(
  tx: Transaction,
  subjects: readonly FingerprintSubject[],
): Promise<readonly boolean[]> {
  const matches = await matchesWithdrawalFingerprint(tx, subjects);
  return matches.map((match) => match !== 'none');
}

/**
 * The player's historical events as the correspondence compares them (DET-58, IMP-25,
 * CL-IMP-14): each dated as the ledger dates it, by its instant when it has one, otherwise
 * by its date as written, with the cleaned links of its sources. Grouping reads them once
 * for a result, whatever the number of its facts.
 */
export async function historicalEvents(
  tx: Transaction,
  playerId: string,
): Promise<readonly HistoricalEvent[]> {
  const rows = await tx
    .select({
      id: events.id,
      playerId: events.playerId,
      eventTypeId: events.eventTypeId,
      referenceAt: events.referenceAt,
      referenceDateOn: events.referenceDateOn,
    })
    .from(events)
    .where(and(eq(events.playerId, playerId), eq(events.origin, 'historical')));
  const sources = await tx
    .select({ playerEventId: eventSources.playerEventId, cleanedUrl: eventSources.cleanedUrl })
    .from(eventSources)
    .where(
      inArray(
        eventSources.playerEventId,
        rows.map(({ id }) => id),
      ),
    );
  return rows.map((row) => {
    const { reference } = fingerprintSubjectOf(row);
    return {
      id: row.id,
      playerId,
      eventTypeId: row.eventTypeId,
      origin: 'historical',
      referenceDate: typeof reference === 'number' ? { at: reference } : { on: reference },
      cleanedUrls: sources
        .filter(({ playerEventId }) => playerEventId === row.id)
        .map(({ cleanedUrl }) => cleanedUrl),
    };
  });
}

/**
 * Compares the would-be event, at its reference instant, its group's reference article
 * when it brings one to its threshold, and with the cleaned links of its article and of
 * every article of its group, with each of the player's `historical` events, at its public
 * date and with the cleaned links of its sources, by the import's rule (DET-58, IMP-25,
 * CL-IMP-12, CL-IMP-13, CL-DET-10, CL-DET-27): within `windowDays`, read by the caller from
 * `imports.duplicateMaxDateGapDays` (CL-IMP-34), or through a shared link, one of its type
 * is the same fact, one of another type a possible duplicate. Calendar-derived events are
 * never compared (CL-IMP-29).
 */
export function historicalCheck(
  historical: readonly HistoricalEvent[],
  { source, eventTypeId, group }: WouldBeEvent,
  windowDays: number,
): HistoricalCheck {
  const links = [source.link, ...(group?.members ?? []).map(({ link }) => link)];
  const compared: ComparedEvent = {
    playerId: source.playerId,
    eventTypeId,
    origin: 'detected',
    referenceDate: { at: (group?.reference ?? source).at },
    cleanedUrls: links.map((link) => cleanLink(link)),
  };
  const kinds = historical.map((other) => ({
    id: other.id,
    kind: classify(compared, other, windowDays),
  }));
  const same = kinds.filter(({ kind }) => kind === 'duplicate').map(({ id }) => id);
  return {
    sameFactAs: same.length === 0 ? null : Math.min(...same),
    possibleDuplicate: kinds.some(({ kind }) => kind === 'possible_duplicate'),
  };
}

/**
 * Erases the earlier result `resultId` of a group that matched as CL-COL-16 erases a
 * result, but for its facts that keep a role, attached to an event or linked to a pending
 * proposal, which stay with their result.
 */
async function eraseEarlierResult(tx: Transaction, resultId: number): Promise<void> {
  const ofResult = eq(classificationFacts.classificationResultId, resultId);
  await tx
    .delete(classificationFacts)
    .where(and(ofResult, notInArray(classificationFacts.outcome, [...KEPT_OUTCOMES])));
  const keeps = tx.select().from(classificationFacts).where(ofResult);
  await tx
    .delete(classificationResults)
    .where(and(eq(classificationResults.id, resultId), notExists(keeps)));
}

/**
 * Recomputes the processing status of each of `articleIds` (CL-DET-01). Grouping leaves
 * every fact it writes with its outcome and reason, so a refusal is a bug.
 */
export async function recomputeStatuses(
  tx: Transaction,
  articleIds: readonly number[],
): Promise<void> {
  for (const articleId of articleIds) {
    const derived = await deriveArticleStatus(tx, articleId);
    if (!derived.ok) {
      throw new Error(
        `Grouping left article ${String(articleId)} with no status: ${derived.error}.`,
      );
    }
  }
}

/**
 * Erases what a model's result matching a withdrawal fingerprint left, before its
 * transaction commits, so that none of it is ever stored (CL-DET-21, CL-COL-16, DSN-34):
 * the `matched` result with all its facts; the `earlier` results of a coverage group that
 * matched as it reached its threshold, but for their facts that keep a role; each of their
 * parts that holds no result and is not pending; then each of their articles left with no
 * role, through `collection.eraseArticlesWithoutRole`; and the status of every other one is
 * recomputed (CL-DET-01). Nothing about the match is written anywhere.
 */
export async function eraseMatchedResults(
  tx: Transaction,
  matched: ResultOfPart,
  earlier: readonly ResultOfPart[],
): Promise<void> {
  await tx.delete(classificationResults).where(eq(classificationResults.id, matched.resultId));
  for (const { resultId } of earlier) {
    await eraseEarlierResult(tx, resultId);
  }
  const reached = [matched, ...earlier];
  const partIds = reached.map(({ partId }) => partId);
  const holdsResult = tx
    .select()
    .from(classificationResults)
    .where(eq(classificationResults.articlePartId, articleParts.id));
  await tx
    .delete(articleParts)
    .where(
      and(
        inArray(articleParts.id, partIds),
        ne(articleParts.status, 'pending'),
        notExists(holdsResult),
      ),
    );
  const articleIds = [...new Set(reached.map(({ articleId }) => articleId))];
  const erased = new Set(await eraseArticlesWithoutRole(tx, articleIds));
  const kept = articleIds.filter((id) => !erased.has(id));
  await recomputeStatuses(tx, kept);
}
