// The correspondences of a research result, shared by the check and the save, so that the
// save recomputes exactly what the preview showed (IMP-25): the duplicates of the saved
// events, historical (IMP-26) or detected (IMP-27), and within the result (IMP-26), the
// possible duplicates of a saved event (CL-IMP-13), the accepted events that match a
// withdrawal (CL-IMP-28) and the scope of a replacement (IMP-29, CL-IMP-20). Internal to the
// module, out of its barrel.
import 'server-only';

import { and, asc, between, eq, exists, or, sql } from 'drizzle-orm';

import { eventCorrections, events } from '@/lib/db';
import { eventsOfPlayer, matchesWithdrawalFingerprint } from '@/lib/events';
import { getParam } from '@/lib/params';
import { classify, duplicatesInResult } from '@/lib/stats-engine';
import { toEpochMs, toIsoDate } from '@/lib/time';

import { detectedCandidates } from './detected-duplicates';

import type { SavedEvent } from './detected-duplicates';
import type { AcceptedEvent } from '@/lib/ai-exchange';
import type { Database, Transaction } from '@/lib/db';
import type { FingerprintSubject, HistoricalEvent } from '@/lib/events';
import type { ComparedEvent, RetainedPeriod } from '@/lib/stats-engine';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/**
 * An accepted event of the result with the type it would be recorded under, after any
 * attachment to a merge's surviving type or to the resulting type the owner chose for a
 * split type (IMP-11, CL-IMP-21), which the caller resolves; null while that choice awaits
 * the owner, until when the event is neither compared nor checked against the withdrawals.
 */
export type ResultEvent = Readonly<{ event: AcceptedEvent; eventTypeId: string | null }>;

/** The historical events of one type that a replacement deletes (IMP-29, CL-IMP-20). */
type ScopedType = Readonly<{
  eventTypeId: string;
  /** The events deleted, in the order recorded. */
  playerEventIds: readonly number[];
  /** How many of them were corrected by hand, whose corrections are lost. */
  correctedCount: number;
}>;

/**
 * What a replacement deletes (IMP-29, CL-IMP-20): for each type of the new import's
 * retained coverage, which gives one period per type, in the order of its retained periods;
 * and the counts that the preview
 * announces and the import stores, `deleted_by_replacement_count` and
 * `deleted_corrected_count`.
 */
export type ReplacementScope = Readonly<{
  types: readonly ScopedType[];
  deletedCount: number;
  correctedCount: number;
}>;

/** What the correspondences of a result are searched with (IMP-25). */
export type DuplicateSearch = Readonly<{
  playerId: string;
  /** The accepted events of the result, in the order of its list. */
  results: readonly ResultEvent[];
  /**
   * The indexes in `results` of the duplicates of a saved historical event that the owner
   * adds all the same, by the override "Distinct events" (`keep_as_distinct`, IMP-26). It
   * never adds the duplicate of a detected event (IMP-27).
   */
  keptAsDistinct: ReadonlySet<number>;
  /**
   * The scope of a replacement, whose events the same save deletes and which are thus no
   * candidates; null for a first import or an addition.
   */
  replacement: ReplacementScope | null;
}>;

/**
 * What a result event is (IMP-19, IMP-25, IMP-26): awaiting the owner's split choice; the
 * duplicate of an earlier event of the result, by its index, that event being added or the
 * duplicate of a saved event, whose sources the duplicate's join; the duplicate of a saved
 * event, the first recorded that it corresponds to; in both cases not added; or added, with
 * the saved event it corresponds to when the owner kept it as distinct, the saved events it
 * is a possible duplicate of, in the order recorded, on which saving waits, and whether it
 * matches a live withdrawal fingerprint, a flag with no other detail (CL-IMP-28, ADR 0017).
 */
export type ResultMatch =
  | Readonly<{ kind: 'awaiting_type' }>
  | Readonly<{ kind: 'saved_duplicate'; playerEventId: number }>
  | Readonly<{ kind: 'result_duplicate'; index: number }>
  | Readonly<{
      kind: 'added';
      keptDistinctFrom: number | null;
      possibleDuplicates: readonly number[];
      flagged: boolean;
    }>;

/**
 * A result event whose type is known, by its index in the result, as the correspondence
 * compares it and as the withdrawal ledger checks it.
 */
type TypedResult = Readonly<{
  index: number;
  compared: ComparedEvent;
  subject: FingerprintSubject;
}>;

const NO_SCOPE: ReplacementScope = { types: [], deletedCount: 0, correctedCount: 0 };

/**
 * The scope of a replacement for the player `playerId` (IMP-29, CL-IMP-20): for each type
 * of the retained coverage `retainedPeriods`, his historical events of that type, every one
 * brought by an earlier import whatever its request, whose calendar date as written lies in
 * that type's retained period, bounds included (CL-IMP-09), with how many were corrected by
 * hand; detected and calendar-derived events, other types and other dates stay out. One
 * query, none without a retained period.
 */
export async function replacementScope(
  db: Reader,
  playerId: string,
  retainedPeriods: readonly RetainedPeriod[],
): Promise<ReplacementScope> {
  if (retainedPeriods.length === 0) {
    return NO_SCOPE;
  }
  const corrections = db
    .select({ id: eventCorrections.id })
    .from(eventCorrections)
    .where(eq(eventCorrections.playerEventId, events.id));
  const inPeriods = retainedPeriods.map((period) =>
    and(
      eq(events.eventTypeId, period.eventTypeId),
      between(events.referenceDateOn, period.startOn, period.endOn),
    ),
  );
  const rows = await db
    .select({
      id: events.id,
      eventTypeId: events.eventTypeId,
      corrected: sql<boolean>`${exists(corrections)}`,
    })
    .from(events)
    .where(and(eq(events.playerId, playerId), eq(events.origin, 'historical'), or(...inPeriods)))
    .orderBy(asc(events.id));
  return {
    types: retainedPeriods.map(({ eventTypeId }) => {
      const ofType = rows.filter((row) => row.eventTypeId === eventTypeId);
      return {
        eventTypeId,
        playerEventIds: ofType.map((row) => row.id),
        correctedCount: ofType.filter((row) => row.corrected).length,
      };
    }),
    deletedCount: rows.length,
    correctedCount: rows.filter((row) => row.corrected).length,
  };
}

/** A saved historical event as the correspondence compares it (CL-IMP-12, CL-IMP-14). */
function savedOf(event: HistoricalEvent): SavedEvent {
  const { on, at } = event.referenceDate;
  return {
    playerEventId: event.playerEventId,
    compared: {
      playerId: event.playerId,
      eventTypeId: event.eventTypeId,
      origin: event.origin,
      referenceDate: at === null ? { on } : { at },
      cleanedUrls: event.sources.map((source) => source.cleanedUrl),
    },
  };
}

/**
 * The saved events that a result event may correspond to (IMP-25), in the order recorded:
 * the player's historical events, but those that the same save deletes in a replacement, and
 * the player's detected events, the dismissed ones included, which no replacement deletes
 * (IMP-27); never a calendar-derived event (CL-IMP-29).
 */
async function candidates(db: Reader, search: DuplicateSearch): Promise<readonly SavedEvent[]> {
  const deleted = new Set(search.replacement?.types.flatMap((type) => type.playerEventIds));
  const recorded = await eventsOfPlayer(db, search.playerId);
  const historical = recorded.flatMap((event) =>
    event.origin !== 'historical' || deleted.has(event.playerEventId) ? [] : [savedOf(event)],
  );
  const detected = await detectedCandidates(db, recorded);
  return [...historical, ...detected].toSorted(
    (event, other) => event.playerEventId - other.playerEventId,
  );
}

/**
 * The result events whose type is known, with their indexes: compared by the date as
 * written, or the instant of a timed one (CL-IMP-12), and the cleaned links of their
 * sources; checked by that date, or that instant, whose day the ledger takes in the
 * owner's zone (CL-DSN-06, CL-IMP-28).
 */
function typedResults(search: DuplicateSearch): readonly TypedResult[] {
  return search.results.flatMap(({ event, eventTypeId }, index): TypedResult[] => {
    if (eventTypeId === null) {
      return [];
    }
    const date = event.publicDate;
    const { playerId } = search;
    const compared: ComparedEvent = {
      playerId,
      eventTypeId,
      origin: 'historical',
      referenceDate: date.kind === 'date' ? { on: date.on } : { at: date.at },
      cleanedUrls: event.sources.map((source) => source.cleanedUrl),
    };
    const reference = date.kind === 'date' ? toIsoDate(date.on) : toEpochMs(date.at);
    return [{ index, compared, subject: { playerId, eventTypeId, reference } }];
  });
}

/**
 * For each result event that corresponds to a saved event, by its index, the first saved
 * event in the order recorded that it corresponds to, so that the preview and the save
 * agree (IMP-26).
 */
function savedDuplicatesOf(
  typed: readonly TypedResult[],
  saved: readonly SavedEvent[],
  windowDays: number,
): ReadonlyMap<number, number> {
  return new Map(
    typed.flatMap(({ index, compared }): [number, number][] => {
      const original = saved.find(
        (event) => classify(compared, event.compared, windowDays) === 'duplicate',
      );
      return original === undefined ? [] : [[index, original.playerEventId]];
    }),
  );
}

/**
 * For each result event that the save leaves out as the duplicate of a saved event, by its
 * index, that saved event: the first one that it corresponds to or, once the owner kept it
 * as a distinct event, the first detected one, since a detected event is never added a
 * second time, whatever the owner answered on another (IMP-26, IMP-27).
 */
function leftOutOf(
  typed: readonly TypedResult[],
  saved: readonly SavedEvent[],
  {
    keptAsDistinct,
    windowDays,
  }: Readonly<{ keptAsDistinct: ReadonlySet<number>; windowDays: number }>,
): ReadonlyMap<number, number> {
  const detected = saved.filter(({ compared }) => compared.origin === 'detected');
  const byDefault = typed.filter(({ index }) => !keptAsDistinct.has(index));
  const kept = typed.filter(({ index }) => keptAsDistinct.has(index));
  return new Map([
    ...savedDuplicatesOf(byDefault, saved, windowDays),
    ...savedDuplicatesOf(kept, detected, windowDays),
  ]);
}

/**
 * For each event of `typed` that duplicates an earlier one of them (IMP-26, CL-IMP-13), by
 * its index in the result, the index of the event kept, the first of the list, which is
 * never itself such a duplicate, from `originals`, the engine's answer by position among
 * `typed`. Every typed event takes part, the duplicates of a saved event included, so that
 * a result pasted again finds the same chains (IMP-28).
 */
function resultDuplicatesOf(
  typed: readonly TypedResult[],
  originals: readonly (number | undefined)[],
): ReadonlyMap<number, number> {
  return new Map(
    typed.flatMap(({ index }, position): [number, number][] => {
      const original = originals[position];
      const kept = original === undefined ? undefined : typed[original];
      return kept === undefined ? [] : [[index, kept.index]];
    }),
  );
}

/**
 * The events of `typed`, the first of each chain of the result with the links of its result
 * duplicates after its own, as the engine builds the kept event and as the save records it,
 * whose sources join it (IMP-26, CL-IMP-13): it is compared with the saved events by them.
 */
function chained(
  typed: readonly TypedResult[],
  originals: readonly (number | undefined)[],
): readonly TypedResult[] {
  return typed.map((event, position) => {
    const joined = typed.flatMap((other, at) =>
      originals[at] === position ? other.compared.cleanedUrls : [],
    );
    const cleanedUrls = [...event.compared.cleanedUrls, ...joined];
    return { ...event, compared: { ...event.compared, cleanedUrls } };
  });
}

/**
 * The correspondences of the result `search.results` for its player (IMP-25, IMP-26,
 * CL-IMP-13, CL-IMP-28): each event against the earlier events of the result first, the
 * first of two corresponding events being kept, whatever is saved, so that the same result
 * pasted again adds nothing (IMP-28); then the first of each chain, by its own date and the
 * links of its whole chain, against the player's saved events, historical and detected, the
 * historical ones that a replacement deletes left out; both under the correspondence window
 * `imports.duplicateMaxDateGapDays` (CL-IMP-34), read once here, the withdrawal ledger
 * reading the same key for the fingerprints. A calendar-derived event and another player's
 * event are never candidates (CL-IMP-29). A possible duplicate exists only against a saved
 * event: two close events of the result of different types are both added. The duplicate of a
 * detected event is never added, even kept as distinct from a historical one (IMP-27, SUI-07).
 * Every event that the save would record is checked against the live fingerprints, the
 * duplicates of a saved event kept as distinct included; nothing is declined here
 * (ADR 0017), and nothing is written.
 */
export async function findDuplicates(
  db: Reader,
  search: DuplicateSearch,
): Promise<readonly ResultMatch[]> {
  const windowDays = await getParam(db, 'imports.duplicateMaxDateGapDays');
  const saved = await candidates(db, search);
  const typed = typedResults(search);
  const originals = duplicatesInResult(
    typed.map((event) => event.compared),
    windowDays,
  );
  const resultOriginals = resultDuplicatesOf(typed, originals);
  const chains = chained(typed, originals);
  const savedOriginals = savedDuplicatesOf(chains, saved, windowDays);
  const { keptAsDistinct } = search;
  const leftOut = leftOutOf(chains, saved, { keptAsDistinct, windowDays });
  const kept = chains.filter(({ index }) => !resultOriginals.has(index) && !leftOut.has(index));
  const fingerprints = await matchesWithdrawalFingerprint(
    db,
    kept.map((event) => event.subject),
  );
  const added = new Map(
    kept.map((event, at): [number, ResultMatch] => [
      event.index,
      {
        kind: 'added',
        keptDistinctFrom: savedOriginals.get(event.index) ?? null,
        possibleDuplicates: saved
          .filter(
            (other) =>
              classify(event.compared, other.compared, windowDays) === 'possible_duplicate',
          )
          .map((other) => other.playerEventId),
        flagged: fingerprints[at] !== 'none',
      },
    ]),
  );
  return search.results.map((_, index): ResultMatch => {
    const match = added.get(index);
    if (match !== undefined) {
      return match;
    }
    const resultOriginal = resultOriginals.get(index);
    if (resultOriginal !== undefined) {
      return { kind: 'result_duplicate', index: resultOriginal };
    }
    const savedOriginal = leftOut.get(index);
    return savedOriginal === undefined
      ? { kind: 'awaiting_type' }
      : { kind: 'saved_duplicate', playerEventId: savedOriginal };
  });
}
