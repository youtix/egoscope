'use server';

import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb, transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { requestRun } from '@/lib/scheduler';
import { sheetRefusalErrors } from '@/lib/screen-parts';
import { registry } from '@/lib/tasks';
import { coverageThresholdBounds, sheetContent } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import { mergeWithCoverage } from './merge-composition';
import { parseContent, parseTypes } from './schema';

import type { ComposedMerge } from './merge-composition';
import type { SaveState, TypesToMerge, TypeToMerge } from './schema';
import type { DatabaseError } from '@/lib/db';
import type { EventTypeRow, MergeRefusal } from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';

const NO_ERRORS: FieldErrors = {};

/** The refusal of the whole merge of `types`, which the summary of the form says in `message`. */
function refused(types: TypesToMerge, message: string): SaveState {
  return { types, status: 'refused', message, errors: NO_ERRORS };
}

/** The refusal of the fields that `errors` names, beside each and in the summary. */
function refusedFields(types: TypesToMerge, errors: FieldErrors): SaveState {
  return { types, status: 'refused', message: undefined, errors };
}

/** The name of the type `typeId`, as the screen showed it. */
function nameOf({ survivor, absorbed }: TypesToMerge, typeId: string): string {
  return [survivor, ...absorbed].find((type) => type.typeId === typeId)?.name ?? typeId;
}

/**
 * The refusal of a type that changed elsewhere, as it now stands (CL-IHM-18): the next attempt
 * expects the version that the notice shows, and keeps those of the other types.
 */
function changedType(types: TypesToMerge, current: EventTypeRow): SaveState {
  const seen = (type: TypeToMerge): TypeToMerge =>
    type.typeId === current.id
      ? { typeId: current.id, name: current.name, expectedVersion: current.rowVersion }
      : type;
  return {
    types: { survivor: seen(types.survivor), absorbed: types.absorbed.map((type) => seen(type)) },
    status: 'changed_elsewhere',
    current: sheetContent(current),
  };
}

/** The refusals that leave the fields of the form as they are: those of the types and of the database. */
type SummaryRefusal =
  | DatabaseError
  | Exclude<
      MergeRefusal,
      { kind: 'changed_elsewhere' | 'invalid_fields' | 'incomplete_sheet' | 'unconfirmed_points' }
    >;

/** What the summary says for a refusal of `types` themselves, or of a server without a database. */
function summaryOf(types: TypesToMerge, refusal: SummaryRefusal): string {
  switch (refusal.kind) {
    case 'no_absorbed_type': {
      return sentence('taxonomy.mergeTooFewTypes');
    }
    case 'survivor_absorbed': {
      return sentence('taxonomy.mergeSurvivorAbsorbed');
    }
    case 'type_given_twice': {
      return sentence('taxonomy.mergeTypeTwice', { type: nameOf(types, refusal.typeId) });
    }
    case 'no_longer_exists': {
      return sentence('taxonomy.mergeTypeGone');
    }
    case 'not_validated': {
      return sentence('taxonomy.mergeTypeNotValidated', { type: nameOf(types, refusal.typeId) });
    }
    case 'calendar_derived': {
      return sentence('taxonomy.mergeTypeCalendarDerived', {
        type: nameOf(types, refusal.typeId),
      });
    }
    case 'database-not-configured': {
      return sentence('taxonomy.mergeUnavailable');
    }
  }
}

/**
 * What the form shows for a refusal of the merge of `types` (TAX-12, TAX-27, CL-TAX-20,
 * CL-IHM-18): the errors of the sheet and of its checklist beside their fields, a type that
 * changed elsewhere as it now stands, and any other one in the summary.
 */
function refusedState(types: TypesToMerge, refusal: DatabaseError | MergeRefusal): SaveState {
  if (refusal.kind === 'changed_elsewhere') {
    return changedType(types, refusal.current);
  }
  if (
    refusal.kind === 'invalid_fields' ||
    refusal.kind === 'incomplete_sheet' ||
    refusal.kind === 'unconfirmed_points'
  ) {
    const errors = sheetRefusalErrors(refusal, { prefix: '', bounds: coverageThresholdBounds });
    return refusedFields(types, errors);
  }
  return refused(types, summaryOf(types, refusal));
}

/** The result of a committed merge of `types`, which takes the place of the form. */
function savedState(types: TypesToMerge, { merged, eventsToReview }: ComposedMerge): SaveState {
  return {
    types,
    status: 'saved',
    survivorName: merged.survivor.name,
    versionNumber: merged.version.versionNumber,
    eventsToReview,
  };
}

/** Starts the full recalculation that a committed merge recorded (CL-SEN-16); its answer changes nothing on screen. */
async function startRecalculation(): Promise<void> {
  const database = await getDb();
  if (database.ok) {
    await requestRun(database.db, registry(), 'recalculation');
  }
}

/**
 * Saves the merge of the types that the state of the form carries, each at the version that the
 * owner has seen, into the surviving type (TAX-27): for an open session only (TRV-58), with the
 * merged sheet, the checklist (TAX-12) and the two answers of the form (CL-TAX-08). The merge,
 * the coverage inherited and the supplements counted are one transaction (`mergeWithCoverage`);
 * once it is committed, the recalculation that it recorded starts, and the form gives way to the
 * result. A refusal writes nothing and starts nothing: the form keeps the owner's input, with
 * what to put right or the type that changed elsewhere (CL-IHM-18).
 */
export async function saveMerge(previous: SaveState, formData: FormData): Promise<SaveState> {
  const session = await requireSession(paths.mergeTypes());
  if (!session.ok) {
    return 'redirect' in session.error
      ? redirect(paths.mergeTypes())
      : refused(previous.types, sentence('taxonomy.mergeUnavailable'));
  }
  const types = parseTypes(previous.types);
  if (types === null) {
    return refused(previous.types, sentence('taxonomy.mergeTypeGone'));
  }
  const content = parseContent(formData);
  if (!content.ok) {
    return refusedFields(types, content.error);
  }
  const request = { ...types, ...content.value };
  const saved = await transaction(async (tx) => mergeWithCoverage(tx, request));
  if (!saved.ok) {
    return refusedState(types, saved.error);
  }
  await startRecalculation();
  return savedState(types, saved.value);
}
