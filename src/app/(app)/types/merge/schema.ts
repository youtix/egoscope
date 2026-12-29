import { z } from 'zod';

import { err, ok } from '@/lib/result';
import { parseConfirmedPoints, parseModifiedSheet, sheetRefusalErrors } from '@/lib/screen-parts';
import { checklistFor, coverageThresholdBounds } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import { COVERS_MORE_FIELD, COVERS_UNION_FIELD } from './merge-fields';

import type { Result } from '@/lib/result';
import type { SheetContent, TypeMerge } from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';

/** A type of the merge: its name and its `row_version` as the screen showed them (CL-IHM-18). */
export type TypeToMerge = Readonly<{ typeId: string; name: string; expectedVersion: number }>;

/** The types of a merge: the surviving type and the absorbed types, in the order chosen (TAX-27). */
export type TypesToMerge = Readonly<{ survivor: TypeToMerge; absorbed: readonly TypeToMerge[] }>;

/**
 * What the form of the merge shows after an attempt (TAX-27): nothing yet; a refusal, with
 * the message of its summary or the errors of its fields; the type that changed elsewhere, as
 * its sheet now stands (CL-IHM-18); or the merge saved. Each carries the types that the next
 * attempt merges, at the versions that the owner has seen.
 */
export type SaveState = Readonly<{ types: TypesToMerge }> &
  (
    | Readonly<{ status: 'idle' }>
    | Readonly<{ status: 'refused'; message: string | undefined; errors: FieldErrors }>
    | Readonly<{ status: 'changed_elsewhere'; current: SheetContent }>
    | (Readonly<{ status: 'saved' }> & SavedMerge)
  );

/**
 * A saved merge as its result shows it (TAX-25, TAX-27): the surviving type's name and version
 * now in force, and how many of its events are to review, `null` when the merged sheet covers
 * the union, a merge that marks none.
 */
export type SavedMerge = Readonly<{
  survivorName: string;
  versionNumber: number;
  eventsToReview: number | null;
}>;

/** What the owner wrote in the form: the merged sheet, the points confirmed and the two answers. */
export type MergeContent = Pick<TypeMerge, 'confirmed' | 'coverage' | 'sheet'>;

// The types that the state of the form carries: an `event_types` identifier each, the name
// that the screen showed and a row version. `merge` judges them on the database, which refuses
// to compare a text that holds a NUL character.
const NUL = '\0';
const TYPE_TO_MERGE = z.object({
  typeId: z
    .string()
    .min(1)
    .refine((typeId) => !typeId.includes(NUL)),
  name: z.string(),
  expectedVersion: z.number().int(),
});
const TYPES_TO_MERGE = z.object({ survivor: TYPE_TO_MERGE, absorbed: z.array(TYPE_TO_MERGE) });

const ANSWER = z.enum(['yes', 'no']);

/** An answer to one of the two questions, as the form sends it. */
export type Answer = z.infer<typeof ANSWER>;

// The points of the merged sheet: only research types take part in a merge (TAX-12, CL-TAX-20).
const RESEARCH_POINTS = checklistFor({ calendarDerivation: null });

/** The types that the state of the form sent back, or null for what no screen sends. */
export function parseTypes(types: unknown): TypesToMerge | null {
  const parsed = TYPES_TO_MERGE.safeParse(types);
  return parsed.success ? parsed.data : null;
}

/**
 * The content of the merge that the form sent, as typed, for `merge` to judge (TAX-12,
 * TAX-27, CL-TAX-08): the merged sheet, the points confirmed among those of a research type,
 * whatever else the form sends, and the two answers, each read on its own. What cannot be
 * read is refused beside its field, without the database (CL-IHM-34): a choice outside its
 * list, a question left without an answer.
 */
export function parseContent(formData: FormData): Result<MergeContent, FieldErrors> {
  const sheet = parseModifiedSheet(formData, '');
  const coversUnion = ANSWER.safeParse(formData.get(COVERS_UNION_FIELD));
  const coversMore = ANSWER.safeParse(formData.get(COVERS_MORE_FIELD));
  if (sheet.ok && coversUnion.success && coversMore.success) {
    return ok({
      sheet: sheet.value,
      confirmed: parseConfirmedPoints(formData, RESEARCH_POINTS, ''),
      coverage: {
        coversUnion: coversUnion.data === 'yes',
        coversMore: coversMore.data === 'yes',
      },
    });
  }
  return err({
    ...(!sheet.ok &&
      sheetRefusalErrors(sheet.error, { prefix: '', bounds: coverageThresholdBounds })),
    ...(!coversUnion.success && {
      [COVERS_UNION_FIELD]: sentence('taxonomy.mergeAnswerMissing', {
        question: sentence('taxonomy.mergeCoversUnion'),
      }),
    }),
    ...(!coversMore.success && {
      [COVERS_MORE_FIELD]: sentence('taxonomy.mergeAnswerMissing', {
        question: sentence('taxonomy.mergeCoversMore'),
      }),
    }),
  });
}
