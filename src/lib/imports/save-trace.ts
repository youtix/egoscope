// The trace that a saved import keeps (IMP-31, DSN-32): the row of the import, then, once
// its events are recorded, the outcome of each result event and the owner's answers on
// possible duplicates. No free text of the result is written but the limitations: what is
// kept of the values as read is in `save-trace-values.ts`. Internal to the module, out of its
// barrel: the save calls both writes in its transaction.
import 'server-only';

import { importEventOutcomes, importPossibleDuplicates, imports, nextValue } from '@/lib/db';

import { storedWarning, valuesAsRead } from './save-trace-values';

import type { Preview } from './preview-content';
import type { EventAnswer, EventToAdd, PreviewEvent } from './preview-events';
import type { NewImportEventOutcomeRow, NewImportPossibleDuplicateRow } from './types';
import type { ResearchResult } from '@/lib/ai-exchange';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** What the trace reads of a computed preview: the preview and the result it was built from. */
type Computed = Readonly<{ preview: Preview; result: ResearchResult }>;

/** The event recorded from the result event at a position, or whose duplicate it is. */
type Recorded = ReadonlyMap<number, number>;

type OutcomeRow = Omit<NewImportEventOutcomeRow, 'importId'>;

type AnswerRow = Omit<NewImportPossibleDuplicateRow, 'importId'>;

/**
 * Writes the row of a saved import at `importedAt`, under the next number of
 * `import_sequence`, which a rollback gives back (IMP-31): its request and player, mode
 * and format version, the limitations, the count of unverified leads per type, whether a
 * cut answer was recovered, the coverage gaps, the counts of a replacement and the
 * whole-result warnings (IMP-05, IMP-10, IMP-15, IMP-29, CL-IMP-18, CL-IMP-23).
 */
export async function writeImport(
  tx: Transaction,
  { computed: { preview }, importedAt }: Readonly<{ computed: Computed; importedAt: EpochMs }>,
): Promise<Readonly<{ importId: number; importNumber: number }>> {
  const importNumber = await nextValue(tx, 'import_sequence');
  const [row] = await tx
    .insert(imports)
    .values({
      sequenceNumber: importNumber,
      backtestRequestId: preview.request.id,
      playerId: preview.request.player.id,
      importedAt: new Date(importedAt),
      mode: preview.mode,
      formatVersion: preview.formatVersion,
      truncationRecovered: preview.recovery !== undefined,
      declaredLimitations: [...preview.leadsAndLimitations.limitations],
      unverifiedLeadCounts: preview.leadsAndLimitations.leadCounts,
      resultWarnings: preview.resultWarnings.map((warning) => storedWarning(warning)),
      coverageGaps: preview.coverage.coverageGaps,
      deletedByReplacementCount: preview.replacement?.deletedCount ?? 0,
      deletedCorrectedCount: preview.replacement?.correctedCount ?? 0,
    })
    .returning({ id: imports.id });
  if (row === undefined) {
    throw new Error('The row of the import was not written.');
  }
  return { importId: row.id, importNumber };
}

/** The event recorded for the result event at `position`: its absence is a bug of the caller. */
function recordedAt(recorded: Recorded, position: number): number {
  const playerEventId = recorded.get(position);
  if (playerEventId === undefined) {
    throw new Error(`No event is recorded for the result event at position ${String(position)}.`);
  }
  return playerEventId;
}

type SetAsideEvent = Extract<PreviewEvent, Readonly<{ outcome: 'ignored' | 'refused' }>>;

/**
 * The row of an event set aside: its rank, its type and its date as read, and its reason,
 * the first of the refusals of a refused one (IMP-19, IMP-31, CL-IMP-02).
 */
function setAsideRow(event: SetAsideEvent, result: ResearchResult): OutcomeRow {
  const { position, outcome } = event;
  const read = result.events[position - 1];
  if (read === undefined) {
    throw new Error(`The result has no event at position ${String(position)}.`);
  }
  // The check of the table refuses a refused event without a reason.
  const reason = event.outcome === 'ignored' ? event.reason : event.refusals[0]?.reason;
  return { position, outcome, reason, ...valuesAsRead(read) };
}

/**
 * The outcome row of each result event (IMP-19, IMP-31): an event added or a duplicate
 * names its event and keeps no rank, while an event set aside keeps its rank. An event
 * declined as sensitive data leaves no row, and neither does its duplicate inside the
 * result (IMP-37, DSN-29).
 */
function outcomeRows({ preview, result }: Computed, recorded: Recorded): readonly OutcomeRow[] {
  const declined = new Set(
    preview.events
      .filter(({ outcome }) => outcome === 'not_recorded_sensitive_data')
      .map(({ position }) => position),
  );
  return preview.events.flatMap((event): readonly OutcomeRow[] => {
    const { position } = event;
    switch (event.outcome) {
      case 'added':
      case 'added_with_warning': {
        return [{ outcome: event.outcome, playerEventId: recordedAt(recorded, position) }];
      }
      case 'duplicate_not_added': {
        // `of.position` names the first event of its chain, never itself a duplicate of
        // another event of the result: its outcome says whether it was declined.
        return 'position' in event.of && declined.has(event.of.position)
          ? []
          : [{ outcome: event.outcome, playerEventId: recordedAt(recorded, position) }];
      }
      case 'ignored':
      case 'refused': {
        return [setAsideRow(event, result)];
      }
      case 'not_recorded_sensitive_data': {
        return [];
      }
      case 'awaiting_split_choice': {
        throw new Error(`The event at position ${String(position)} awaits its split choice.`);
      }
    }
  });
}

/**
 * The rows of an added event: the saved event it was kept distinct from, then each of its
 * possible duplicates, which the owner holds to be distinct facts (IMP-25, IMP-26).
 */
function distinctRows(event: EventToAdd, recorded: Recorded): readonly AnswerRow[] {
  const resultPlayerEventId = recordedAt(recorded, event.position);
  const kept: readonly AnswerRow[] =
    event.keptDistinctFrom === null
      ? []
      : [
          {
            resultPlayerEventId,
            existingPlayerEventId: event.keptDistinctFrom,
            answer: 'keep_as_distinct',
          },
        ];
  const distinct = event.possibleDuplicates.map(({ playerEventId, answer }): AnswerRow => {
    if (answer === null) {
      throw new Error(`The event at position ${String(event.position)} awaits an answer.`);
    }
    return { resultPlayerEventId, existingPlayerEventId: playerEventId, answer: 'distinct_facts' };
  });
  return [...kept, ...distinct];
}

/**
 * The row of a duplicate that the owner designated by answering "same fact" on the saved
 * event it duplicates: the result side names no event, none being added (IMP-25).
 */
function sameFactRows(event: PreviewEvent, answers: readonly EventAnswer[]): readonly AnswerRow[] {
  if (event.outcome !== 'duplicate_not_added' || !('playerEventId' in event.of)) {
    return [];
  }
  const { playerEventId } = event.of;
  const isDesignated = answers.some(
    (answer) =>
      answer.position === event.position &&
      answer.playerEventId === playerEventId &&
      answer.answer === 'same_fact',
  );
  return isDesignated
    ? [{ resultPlayerEventId: null, existingPlayerEventId: playerEventId, answer: 'same_fact' }]
    : [];
}

/**
 * Writes what the import `importId` did with each event of the result, once they are
 * recorded: one outcome row per event and one row per answer on a possible duplicate or
 * duplicate kept as distinct, in one statement per table (IMP-19, IMP-25, IMP-26, IMP-31,
 * IMP-37, CL-IMP-02, DSN-18, DSN-29, DSN-32). `recorded` gives, by its position, the event
 * that a result event became or duplicates. A missing event, or an event that awaits a
 * split choice or an answer, is a bug of the caller and throws.
 */
export async function writeOutcomes(
  tx: Transaction,
  {
    importId,
    computed,
    answers,
    recorded,
  }: Readonly<{
    importId: number;
    computed: Computed;
    answers: readonly EventAnswer[];
    recorded: Recorded;
  }>,
): Promise<void> {
  // The events set aside, which keep their rank, are written first: the identifiers then never
  // show, between two of these ranks, that a rank left no row (IMP-37, DSN-29).
  const outcomes = outcomeRows(computed, recorded).toSorted(
    (first, second) => Number('position' in second) - Number('position' in first),
  );
  const duplicates = computed.preview.events.flatMap((event) =>
    'eventTypeId' in event ? distinctRows(event, recorded) : sameFactRows(event, answers),
  );
  if (outcomes.length > 0) {
    await tx.insert(importEventOutcomes).values(outcomes.map((row) => ({ ...row, importId })));
  }
  if (duplicates.length > 0) {
    await tx
      .insert(importPossibleDuplicates)
      .values(duplicates.map((row) => ({ ...row, importId })));
  }
}
