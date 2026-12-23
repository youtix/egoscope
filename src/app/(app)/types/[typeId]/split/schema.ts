import { z } from 'zod';

import { err, ok } from '@/lib/result';
import { parseConfirmedPoints, parseProposalSheet } from '@/lib/screen-parts';
import { checklistFor } from '@/lib/taxonomy';

import { isCoveringMore, sentSheetPrefixes } from './split-fields';

import type { Result } from '@/lib/result';
import type { SheetParseRefusal } from '@/lib/screen-parts';
import type { Split, SplitSheet } from '@/lib/taxonomy';

/** The type that the form splits, and the version of it that the screen showed (CL-IHM-18). */
export type SplitTarget = Readonly<{ typeId: string; expectedVersion: number }>;

/**
 * A sheet whose choice is none of its list, which only a forged request sends: its position
 * on the screen, 0-based, and the prefix of its fields.
 */
export type SplitParseRefusal = Readonly<{
  kind: 'invalid_sheet';
  sheetIndex: number;
  prefix: string;
  refusal: SheetParseRefusal;
}>;

/** The split that the form sent, and the prefix of each of its sheets, in the order of the sheets. */
type SentSplit = Readonly<{ split: Split; prefixes: readonly string[] }>;

// The target that the screen bound to the form: an `event_types` identifier and a row version.
const TARGET = z.object({ typeId: z.string().min(1), expectedVersion: z.number().int() });

// The points of every sheet of a split: a split-born type is a research type (CL-TAX-20).
const RESEARCH_POINTS = checklistFor({ calendarDerivation: null });

/** The target that the form sent, or null for one that the screen never binds. */
export function parseTarget(target: unknown): SplitTarget | null {
  const parsed = TARGET.safeParse(target);
  return parsed.success ? parsed.data : null;
}

/**
 * The split that the form sent for the version `expectedVersion`: each sheet in the order
 * of the form, as typed, with the points of its checklist that the owner confirmed, and the
 * one answer on the broadening (TAX-12, TAX-29, CL-BKT-06); a choice outside its list
 * refuses the first sheet that holds one. `split` judges the rest.
 */
export function parseSplit(
  formData: FormData,
  expectedVersion: number,
): Result<SentSplit, SplitParseRefusal> {
  const prefixes = sentSheetPrefixes(formData);
  const sheets: SplitSheet[] = [];
  for (const [sheetIndex, prefix] of prefixes.entries()) {
    const sheet = parseProposalSheet(formData, prefix);
    if (!sheet.ok) {
      return err({ kind: 'invalid_sheet', sheetIndex, prefix, refusal: sheet.error });
    }
    sheets.push({
      sheet: sheet.value,
      confirmed: parseConfirmedPoints(formData, RESEARCH_POINTS, prefix),
    });
  }
  return ok({
    split: { sheets, coversMore: isCoveringMore(formData), expectedVersion },
    prefixes,
  });
}
