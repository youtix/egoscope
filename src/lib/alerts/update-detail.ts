// The detail of an alert sheet update, typed by the kind of its entry (data model, alert-sheets
// §1.7; ALE-20 to ALE-31, CL-ALE-12, CL-ALE-20). The column stores it as jsonb, so a read judges
// what it holds: a detail that has not the shape of its kind reads as null.
import 'server-only';

import { z } from 'zod';

import { alertSheetExpectedGames, alertSheets, cases, trackedCases } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import type { AlertSheetUpdateRow } from './types';
import type { DerivationDropReason } from '@/lib/calendar-events';

type Kind = AlertSheetUpdateRow['kind'];

/** The kinds whose entries carry no detail, whatever their row holds. */
const BARE_KINDS = [
  'event_added',
  'event_dismissed',
  'event_reinstated',
  'context_corrected',
  'profile_values_entered',
  'profile_changed_since_issue',
  'caveats_changed',
  'outcome_recorded',
] as const satisfies readonly Kind[];

type BareKind = (typeof BARE_KINDS)[number];

/** The farthest instant from 1970, on either side, that `toEpochMs` takes: it throws beyond. */
const MAX_EPOCH_MS = 8.64e15;

const identifier = z.int().positive();
const instant = z.int().min(-MAX_EPOCH_MS).max(MAX_EPOCH_MS).transform(toEpochMs);

const gameEntries = { fromEntryId: identifier, toEntryId: identifier };
const changeReason = z.enum(alertSheetExpectedGames.supersessionReason.enumValues);
const unknownReason = z.enum(alertSheetExpectedGames.unknownReason.enumValues);
const earlierStart = z.object({ scheduledStartAt: instant, isStartTimeTbd: z.boolean() });

// Told apart by the keys present: only the first form may hold `unknownReason`, so that a
// refused one is never dropped to read the change as the second form.
const expectedGameChange = z.union([
  // an unknown game that becomes known, with `reason` when a moved reference date did it
  z.object({ ...gameEntries, unknownReason, reason: changeReason.optional() }),
  // a known game replaced by another or by none
  z.object({ ...gameEntries, reason: changeReason, unknownReason: z.never().optional() }),
  // the start of the same game moved within its US Eastern day (CL-ALE-20)
  z.object({ entryId: identifier, previous: earlierStart }),
]);

/**
 * The detail of an `expected_game_changed` entry (ALE-23, CL-ALE-20), the type that its
 * writers store too: a known game replaced by another or by none, an unknown game that
 * becomes known, or the earlier start of the same game, its instant in epoch milliseconds.
 */
export type ExpectedGameChange = z.output<typeof expectedGameChange>;

const status = z.enum(alertSheets.status.enumValues);
const statusChange = z.object({
  from: status,
  to: status,
  cancellationReason: z.enum(alertSheets.cancellationReason.enumValues).optional(),
});

// The value each field of an outcome had before the change (CL-ALE-12).
const earlierGap = z.object({ value: z.number(), status: z.enum(cases.gapStatus.enumValues) });
const earlierBaseline = z.object({
  mean: z.number().nullable(),
  deviation: z.number().nullable(),
  status: z.enum(cases.baselineStatus.enumValues).nullable(),
});
const earlierCategory = z.enum(trackedCases.category.enumValues);
const outcomeValueChange = z.discriminatedUnion('field', [
  z.object({ field: z.literal('gap'), previous: earlierGap.nullable() }),
  z.object({ field: z.literal('baseline'), previous: earlierBaseline }),
  z.object({ field: z.literal('category'), previous: earlierCategory.nullable() }),
]);

const DROP_REASONS = [
  'date_changed',
  'opponent_changed',
  'game_canceled',
  'player_left_team',
  'birthday_corrected',
  'team_history_corrected',
  'mapping_changed',
] as const;

/** `All` as it is: the type check fails when `Listed` lacks one of its values. */
type ListedIn<All extends Listed, Listed> = All;

const dropReason: z.ZodType<ListedIn<DerivationDropReason, (typeof DROP_REASONS)[number]>> =
  z.enum(DROP_REASONS);

const sourceAdded = z.object({ articleId: identifier });
const lateMarkChange = z.object({ isLate: z.boolean() });
const attachmentCorrection = z.object({
  correction: z.enum(['player', 'type', 'merge']),
  newSheetId: identifier.optional(),
});
const droppedEvent = z.object({ eventTypeId: z.string(), gameId: identifier, reason: dropReason });

/** An entry of kind `K` with its detail, null when the stored one cannot be read. */
type Entry<K extends Kind, Shape extends z.ZodType> = Readonly<{
  kind: K;
  detail: z.output<Shape> | null;
}>;

/** A kind of entry with its detail: null for a kind without one, or when it cannot be read. */
export type UpdateDetail =
  | { [K in BareKind]: Readonly<{ kind: K; detail: null }> }[BareKind]
  | Entry<'source_added', typeof sourceAdded>
  | Entry<'expected_game_changed', typeof expectedGameChange>
  | Entry<'late_mark_changed', typeof lateMarkChange>
  | Entry<'attachment_corrected', typeof attachmentCorrection>
  | Entry<'status_changed', typeof statusChange>
  | Entry<'outcome_value_changed', typeof outcomeValueChange>
  | Entry<'event_no_longer_applies', typeof droppedEvent>;

function isBare(kind: Kind): kind is BareKind {
  return BARE_KINDS.some((bare) => bare === kind);
}

/** The stored value in the shape of `shape`, without any other key, or null. */
function shaped<Detail>(shape: z.ZodType<Detail>, stored: unknown): Detail | null {
  const read = shape.safeParse(stored);
  return read.success ? read.data : null;
}

/**
 * Reads the stored detail of an update entry by its kind (ALE-20 to ALE-31, CL-ALE-12,
 * CL-ALE-20): the values of the shape of that kind, or null when the stored value has not
 * that shape, so that an unreadable detail never fails the read of a sheet. Identifiers are
 * not looked up: an entry may name one that an erasure deleted since.
 */
export function readUpdateDetail(kind: Kind, stored: unknown): UpdateDetail {
  if (isBare(kind)) {
    return { kind, detail: null };
  }
  switch (kind) {
    case 'source_added': {
      return { kind, detail: shaped(sourceAdded, stored) };
    }
    case 'expected_game_changed': {
      return { kind, detail: shaped(expectedGameChange, stored) };
    }
    case 'late_mark_changed': {
      return { kind, detail: shaped(lateMarkChange, stored) };
    }
    case 'attachment_corrected': {
      return { kind, detail: shaped(attachmentCorrection, stored) };
    }
    case 'status_changed': {
      return { kind, detail: shaped(statusChange, stored) };
    }
    case 'outcome_value_changed': {
      return { kind, detail: shaped(outcomeValueChange, stored) };
    }
    case 'event_no_longer_applies': {
      return { kind, detail: shaped(droppedEvent, stored) };
    }
  }
}
