// What the split form shows after an attempt, and the sentences of each refusal of the act,
// in a module of their own beside the Server Action, which composes the operations.

import { sheetPrefix, sheetRefusalErrors } from '@/lib/screen-parts';
import { coverageThresholdBounds } from '@/lib/taxonomy';
import { label, sentence } from '@/lib/wording';

import type { SplitParseRefusal } from './schema';
import type { DatabaseError } from '@/lib/db';
import type { paths } from '@/lib/navigation';
import type { EventTypeRow, SplitRefusal, TypeRef } from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';

/**
 * The original type as the screen shows it above the form, and as the "changed elsewhere"
 * notice shows it once it changed meanwhile, with the version that the next attempt sends
 * (CL-IHM-18).
 */
export type ShownOriginal = Readonly<{ version: number; name: string; definition: string | null }>;

/** The address of a type's sheet, which the server writes: a client module reads no route of its own. */
export type TypeSheetHref = ReturnType<typeof paths.typeSheet>;

/** A type and the address of its sheet. */
type TypeLink = TypeRef & Readonly<{ href: TypeSheetHref }>;

/**
 * A split made: the original, withdrawn, the new types in the order of their sheets, each
 * with the address of its sheet, and the number of the original's events that the owner now
 * distributes, with the address of the screen where they are (TAX-29, CL-TAX-09).
 */
export type SplitDone = Readonly<{
  status: 'split';
  original: TypeRef;
  types: readonly TypeLink[];
  toDistribute: Readonly<{ count: number; href: ReturnType<typeof paths.eventsToReview> }>;
}>;

/**
 * What the split form shows: nothing yet, the split made, a refusal of the whole act, a sheet
 * refused, by the prefix of its fields, with their errors, or the original as it now stands,
 * while the form keeps every sheet as typed (CL-IHM-18). The form names the refused sheet by
 * the position it has on the screen, which changes as sheets are removed (TAX-29).
 */
export type SplitState =
  | Readonly<{ status: 'idle' }>
  | SplitDone
  | Readonly<{ status: 'failed'; message: string }>
  | Readonly<{ status: 'sheet_refused'; prefix: string; errors: FieldErrors }>
  | Readonly<{ status: 'changed_elsewhere'; message: string; current: ShownOriginal }>;

/** A server that cannot answer: a session or a database that cannot be reached. */
export type Unavailable = Readonly<{ kind: 'unavailable' }>;

/** A refusal of the act that names a sheet by its position, 0-based, among those sent. */
type SheetRefusedByPosition = Extract<SplitRefusal, Readonly<{ kind: 'invalid_sheet' }>>;

/**
 * Every refusal that the form shows: the act's, a refused sheet with the prefix of its
 * fields, a forged choice of a sheet, or a server that cannot answer.
 */
export type ShownRefusal =
  | Exclude<SplitRefusal, SheetRefusedByPosition>
  | (Omit<SheetRefusedByPosition, 'sheetIndex'> & Readonly<{ prefix: string }>)
  | SplitParseRefusal
  | DatabaseError
  | Unavailable;

/** A refusal of the whole act, which the summary of the form says in `message`. */
function failed(message: string): SplitState {
  return { status: 'failed', message };
}

/** The original as a row of `event_types` holds it, for the screen and the notice. */
export function shownOriginal(row: EventTypeRow): ShownOriginal {
  return { version: row.rowVersion, name: row.name, definition: row.definition };
}

/**
 * The refusal of the act, or of its database, as the form shows it: a refused sheet is given
 * by the prefix of its fields, the one at its position among `prefixes`, the prefixes of the
 * sheets sent in their order; a position beyond them, which `split` never gives, takes the
 * position's own.
 */
export function locatedRefusal(
  refusal: SplitRefusal | DatabaseError,
  prefixes: readonly string[],
): ShownRefusal {
  if (refusal.kind !== 'invalid_sheet') {
    return refusal;
  }
  const { kind, sheetIndex } = refusal;
  return {
    kind,
    prefix: prefixes[sheetIndex] ?? sheetPrefix(sheetIndex),
    refusal: refusal.refusal,
  };
}

/**
 * The state that the form shows for `refusal` (TAX-12, TAX-29, CL-TAX-20, CL-IHM-18,
 * CL-IHM-19): a stale version shows the original as it now stands; a refused sheet is given
 * by the prefix of its fields, with the errors on them; any other refusal is one sentence
 * that says what is wrong and how to put it right.
 */
export function refusedState(refusal: ShownRefusal): SplitState {
  switch (refusal.kind) {
    case 'changed_elsewhere': {
      return {
        status: 'changed_elsewhere',
        message: sentence('interface.changedElsewhereMessage'),
        current: shownOriginal(refusal.current),
      };
    }
    case 'invalid_sheet': {
      const { prefix } = refusal;
      return {
        status: 'sheet_refused',
        prefix,
        errors: sheetRefusalErrors(refusal.refusal, { prefix, bounds: coverageThresholdBounds }),
      };
    }
    case 'too_few_sheets': {
      return failed(sentence('taxonomy.splitTooFewSheets'));
    }
    case 'not_validated': {
      return failed(
        sentence('taxonomy.splitNotValidated', { state: label('EventTypeStatus', refusal.status) }),
      );
    }
    case 'calendar_derived': {
      return failed(sentence('taxonomy.splitCalendarDerived'));
    }
    case 'no_longer_exists': {
      return failed(sentence('taxonomy.splitTypeGone'));
    }
    case 'database-not-configured':
    case 'unavailable': {
      return failed(sentence('taxonomy.splitUnavailable'));
    }
  }
}
