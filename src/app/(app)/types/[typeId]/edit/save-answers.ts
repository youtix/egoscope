// What the two Server Actions of the edit screen share: the session they check first, the
// target that a form's bound arguments and its last state give, and how a refusal of
// `editProposal` or `modify` reads on the form (TAX-20, TAX-21, CL-IHM-18, CL-IHM-19).
import 'server-only';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { sheetFieldLabel, sheetRefusalErrors } from '@/lib/screen-parts';
import { coverageThresholdBounds, sheetContent } from '@/lib/taxonomy';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import { MODIFICATION_KINDS, REASON_FIELD } from './schema';

import type { CurrentSheet, EditState, QualificationRefusal } from './schema';
import type { Database, DatabaseError } from '@/lib/db';
import type { TextProblem } from '@/lib/events';
import type { SheetField, SheetParseRefusal } from '@/lib/screen-parts';
import type {
  EventTypeRow,
  ModificationFieldErrors,
  ModificationRefusal,
  ProposalEditRefusal,
} from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';

/**
 * A qualification sent as the form preset it, for a sheet that is no longer preset so: what
 * the form said of the change is not true of the sheet it sent (TAX-22, H-TAX-08).
 */
export type PresetChanged = Readonly<{ kind: 'preset_changed' }>;

/**
 * A refusal of a save: the database out of reach, a refusal of the operation, or a preset
 * that no longer holds.
 */
export type SaveRefusal = DatabaseError | ProposalEditRefusal | ModificationRefusal | PresetChanged;

/**
 * What a save of the screen reads from the form's bound type and its last state: the type,
 * and what a refusal carries on: the version that the save sends, the one the form's fields
 * were filled from; the sheet last shown as changed elsewhere, until a save succeeds
 * (CL-IHM-18); and the preset of a modification (TAX-22).
 */
export type SaveTarget = Readonly<{
  typeId: string;
  carried: Pick<EditState, 'version' | 'current' | 'preset'>;
}>;

// The version of the answer to a target that no screen renders: no row holds it, so that no
// later save of that form goes through.
const NO_VERSION = 0;
// A fact of the sheet as it stands: its label and its value, written out.
const FACT = z.tuple([z.string(), z.string()]).readonly();
// The part of the last state that a save reads, which the device sends back as it is.
const CARRIED = z.object({
  version: z.int32().nonnegative(),
  current: z.array(FACT).readonly().optional(),
  preset: z.enum(MODIFICATION_KINDS).optional(),
});

/** The bounds and the prefix with which the errors of the one sheet of the screen are named. */
const SHEET_ERRORS = { prefix: '', bounds: coverageThresholdBounds } as const;

/**
 * Sends a device without an open session back to the edit screen of the type that the
 * bound argument `typeId` names, or to the list of types, whose guard sends it to the login
 * page with that screen to come back to, before anything is read (TRV-58, IHM-10): a
 * Server Action is a public endpoint, so it checks the session first.
 */
export async function requireOwner(typeId: unknown): Promise<void> {
  const back = typeof typeId === 'string' ? paths.editTypeSheet(typeId) : paths.types();
  const session = await requireSession(back);
  if (!session.ok) {
    redirect(back);
  }
}

/**
 * The target of a save of the type that the bound argument `typeId` names, with what the
 * last state `previous` carries on, its version included (CL-IHM-18); null for a bound
 * argument or a last state that no screen gives.
 */
export function saveTarget(typeId: unknown, previous: unknown): SaveTarget | null {
  const read = CARRIED.safeParse(previous);
  if (typeof typeId !== 'string' || !read.success) {
    return null;
  }
  const { version, current, preset } = read.data;
  return {
    typeId,
    carried: {
      version,
      ...(current !== undefined && { current }),
      ...(preset !== undefined && { preset }),
    },
  };
}

/**
 * Runs `step` of a save of `target` on the database, or says that nothing was saved when
 * the server has none (TRV-14), carrying on what the form showed.
 */
export async function withDatabase(
  target: SaveTarget,
  step: (db: Database) => Promise<EditState>,
): Promise<EditState> {
  const database = await getDb();
  return database.ok
    ? step(database.db)
    : { ...target.carried, message: sentence('taxonomy.editUnavailable') };
}

/** The answer to a bound argument or a last state that no screen gives. */
export function unknownTarget(): EditState {
  return { version: NO_VERSION, message: sentence('taxonomy.typeGone') };
}

/** A text of the sheet as it stands, "None" when it is empty. */
function textOrNone(text: string | null): string {
  return text === null || text.trim() === '' ? sentence('taxonomy.valueNone') : text;
}

/** A number of the coverage threshold, "None" when the sheet has no threshold. */
function countOrNone(count: number | null): string {
  return count === null ? sentence('taxonomy.valueNone') : formatCount(count);
}

/** A mark of the sheet, "Yes" or "No". */
function yesOrNo(isSet: boolean): string {
  return sentence(isSet ? 'taxonomy.valueYes' : 'taxonomy.valueNo');
}

/**
 * The sheet of `row` as the "changed elsewhere" notice shows it, each field by its label in
 * the order of the form, with its value written out (CL-IHM-18, TAX-01, CL-TAX-14,
 * CL-TAX-17).
 */
export function currentSheetOf(row: EventTypeRow): CurrentSheet {
  const sheet = sheetContent(row);
  const { documentationDifficulty: difficulty } = sheet;
  const criterion = row.switchedOffCriterion;
  const fields: readonly (readonly [SheetField, string])[] = [
    ['name', sheet.name],
    ['definition', textOrNone(sheet.definition)],
    ['inclusionCriteria', textOrNone(sheet.inclusionCriteria)],
    ['exclusionCriteria', textOrNone(sheet.exclusionCriteria)],
    ['datingRule', textOrNone(sheet.datingRule)],
    ['knownInAdvance', yesOrNo(sheet.knownInAdvance)],
    ['genericExample', textOrNone(sheet.genericExample)],
    [
      'documentationDifficulty',
      difficulty === null ? textOrNone(null) : valueLabel('DocumentationDifficulty', difficulty),
    ],
    ['cautionNotes', textOrNone(sheet.cautionNotes)],
    ['isIntimateSubject', yesOrNo(sheet.isIntimateSubject)],
    ['coverageThresholdOutlets', countOrNone(sheet.coverageThresholdOutlets)],
    ['coverageThresholdDays', countOrNone(sheet.coverageThresholdDays)],
    [
      'switchedOffCriterion',
      criterion === null ? textOrNone(null) : valueLabel('DoubtfulCaseCriterion', criterion),
    ],
  ];
  return fields.map(([field, details]) => [sheetFieldLabel(field), details] as const);
}

/** The errors of a sheet that the form sent with a choice outside its list (TAX-01). */
export function sheetParseErrors(refusal: SheetParseRefusal): FieldErrors {
  return sheetRefusalErrors(refusal, SHEET_ERRORS);
}

/** The error of a field of the qualification that the form sent wrong (TAX-22). */
export function qualificationErrors(refusal: QualificationRefusal): FieldErrors {
  return {
    [refusal.field]:
      refusal.problem === 'required'
        ? sentence('taxonomy.changeScopeRequired')
        : sentence('taxonomy.sheetChoiceUnknown'),
  };
}

/** The error of the reason, one sentence per broken rule (TAX-21, DSN-10, DSN-20, DSN-21). */
function reasonErrors(problem: TextProblem | undefined): FieldErrors {
  if (problem === undefined) {
    return {};
  }
  if (problem === 'required') {
    return { [REASON_FIELD]: sentence('taxonomy.changeReasonRequired') };
  }
  const sentences = problem.map((breach) =>
    breach.kind === 'too_long'
      ? sentence('backtests.requestReasonTooLong', {
          length: formatCount(breach.length),
          max: formatCount(breach.maxLength),
        })
      : sentence('backtests.requestReasonQuotationMark', { character: breach.character }),
  );
  return { [REASON_FIELD]: sentences.join(' ') };
}

/**
 * What a refused save shows, with the owner's input kept by the form and what `carried`
 * carries on: the sheet as it now stands for a stale version, which the next save sends,
 * with no remark on the typed values (CL-IHM-18, CL-IHM-34); the error of each field to
 * fix, the reason's included (TAX-01, TAX-21); or one message for a type gone (CL-IHM-19),
 * one that changed state, a preset that no longer holds (TAX-22), and a database out of
 * reach.
 */
export function refusedState(refusal: SaveRefusal, carried: SaveTarget['carried']): EditState {
  switch (refusal.kind) {
    case 'changed_elsewhere': {
      const { current } = refusal;
      return { ...carried, version: current.rowVersion, current: currentSheetOf(current) };
    }
    case 'invalid_fields': {
      const fields: ModificationFieldErrors = refusal.fields;
      const errors = {
        ...sheetRefusalErrors({ kind: 'invalid_fields', fields }, SHEET_ERRORS),
        ...reasonErrors(fields.reason),
      };
      return { ...carried, errors };
    }
    case 'not_proposed':
    case 'not_validated': {
      const status = label('EventTypeStatus', refusal.status);
      return { ...carried, message: sentence('taxonomy.typeStatusChanged', { status }) };
    }
    case 'no_longer_exists': {
      return { ...carried, message: sentence('taxonomy.typeGone') };
    }
    case 'preset_changed': {
      return { ...carried, message: sentence('taxonomy.presetChanged') };
    }
    case 'database-not-configured': {
      return { ...carried, message: sentence('taxonomy.editUnavailable') };
    }
  }
}
