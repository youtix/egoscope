import 'server-only';

import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { ChecklistFields, SheetFields, sheetPrefix } from '@/lib/screen-parts';
import { checklistFor, coverageThresholdBounds, getType } from '@/lib/taxonomy';
import { Checkbox } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { COVERS_MORE_FIELD, SHEET_INDICES } from './split-fields';

import type { OriginalType } from './split-form';
import type { ReactNode } from 'react';

/**
 * What the split screen shows: the type to split, the fields of every sheet that the form
 * offers, by index, and the one question on the broadening, all rendered here, since the
 * client form cannot import the shared parts, whose module also holds server code.
 */
type SplitScreenRead = Readonly<{
  original: OriginalType;
  sheets: readonly ReactNode[];
  coversMore: ReactNode;
}>;

// The points of every sheet of a split: a split-born type is a research type (CL-TAX-20).
const RESEARCH_POINTS = checklistFor({ calendarDerivation: null });

/**
 * The fields of every sheet that the split form offers, by index: the complete sheet of a
 * research type, whose criterion field offers co-occurring cases when `isCoOccurringOffered`
 * (TAX-01, CL-TAX-14, CL-TAX-17), and its checklist (TAX-12); then the one question on the
 * broadening (CL-TAX-09, CL-BKT-06).
 */
export function splitFields(
  isCoOccurringOffered: boolean,
): Pick<SplitScreenRead, 'sheets' | 'coversMore'> {
  return {
    sheets: SHEET_INDICES.map((index) => (
      <div key={index} className="flex flex-col gap-6">
        <SheetFields
          prefix={sheetPrefix(index)}
          bounds={coverageThresholdBounds}
          isComplete
          criterion={{ offersCoOccurring: isCoOccurringOffered }}
        />
        <ChecklistFields prefix={sheetPrefix(index)} points={RESEARCH_POINTS} />
      </div>
    )),
    coversMore: (
      <Checkbox
        name={COVERS_MORE_FIELD}
        label={sentence('taxonomy.splitCoversMore')}
        hint={sentence('taxonomy.splitCoversMoreHint')}
      />
    ),
  };
}

/**
 * Reads the type `typeId` as the split screen shows it, or null when no type has this
 * identifier (CL-IHM-19), with the fields of the form, whose criterion field offers
 * co-occurring cases while they are counted as doubtful (CL-TAX-17). A server without a
 * database is a deployment fault, which the error screen shows.
 */
export async function readSplitScreen(typeId: string): Promise<SplitScreenRead | null> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the type to split: ${database.error.kind}.`);
  }
  const [type, offersCoOccurring] = await Promise.all([
    getType(database.db, typeId),
    getParam(database.db, 'sensitivity.coOccurringCasesDoubtful'),
  ]);
  if (type === null) {
    return null;
  }
  return {
    original: {
      id: type.id,
      sheetHref: paths.typeSheet(type.id),
      name: type.sheet.name,
      definition: type.sheet.definition,
      version: type.rowVersion,
      status: type.status,
      isCalendarDerived: type.calendarDerivation !== null,
    },
    ...splitFields(offersCoOccurring),
  };
}
