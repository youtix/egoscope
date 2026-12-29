'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { ChecklistFields, sheetFieldLabel, SheetFields } from '@/lib/screen-parts';
import {
  ChangedElsewhereNotice,
  DefinitionList,
  Form,
  GlossaryTerm,
  Notice,
  RadioGroup,
} from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { COVERS_MORE_FIELD, COVERS_UNION_FIELD } from './merge-fields';
import { MergeResult } from './merge-result';

import type { Answer, SaveState, TypesToMerge } from './schema';
import type { CoverageThresholdBounds, SheetContent, ValidationChecklist } from '@/lib/taxonomy';
import type { SelectOption } from '@/lib/ui';
import type { Route } from 'next';
import type { ReactNode } from 'react';

export type MergeFormProps = Readonly<{
  /** The Server Action that saves the merge. */
  action: (previous: SaveState, formData: FormData) => Promise<SaveState>;
  /** The types to merge, each at the version that the screen read (CL-IHM-18). */
  types: TypesToMerge;
  /** The sheet that the merged one starts from: the surviving type's, as it is stored (CL-TAX-14). */
  sheet: SheetContent;
  bounds: CoverageThresholdBounds;
  /** The points of the checklist of a research type (TAX-12, CL-TAX-20). */
  points: ValidationChecklist;
  /** The address of the surviving type's sheet, for the result. */
  typeSheetPath: Route<`/types/${string}`>;
  /** The address of the surviving type's events to review, for the result. */
  eventsToReviewPath: Route<`/types/${string}/review-events`>;
}>;

// The fields of a sheet that the notice shows, in the order of the form.
const SHEET_FIELDS: readonly (keyof SheetContent)[] = [
  'name',
  'definition',
  'inclusionCriteria',
  'exclusionCriteria',
  'datingRule',
  'knownInAdvance',
  'genericExample',
  'documentationDifficulty',
  'cautionNotes',
  'isIntimateSubject',
  'coverageThresholdOutlets',
  'coverageThresholdDays',
];

const ANSWERS: readonly (SelectOption & Readonly<{ value: Answer }>)[] = [
  { value: 'yes', label: sentence('taxonomy.valueYes') },
  { value: 'no', label: sentence('taxonomy.valueNo') },
];

/** The value of `field` of `sheet` as the owner reads it. */
function valueText(sheet: SheetContent, field: keyof SheetContent): string {
  if (field === 'documentationDifficulty' && sheet[field] !== null) {
    return valueLabel('DocumentationDifficulty', sheet[field]);
  }
  const value = sheet[field];
  if (value === null) {
    return sentence('taxonomy.valueNone');
  }
  if (typeof value === 'boolean') {
    return sentence(value ? 'taxonomy.valueYes' : 'taxonomy.valueNo');
  }
  return typeof value === 'number' ? formatCount(value) : value;
}

/** The type that changed elsewhere, as its sheet now stands, its name first (CL-IHM-18). */
function ChangedType({ sheet }: Readonly<{ sheet: SheetContent }>): ReactNode {
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={sentence('interface.changedElsewhereMessage')}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      <DefinitionList
        items={SHEET_FIELDS.map((field) => ({
          term: sheetFieldLabel(field),
          details: valueText(sheet, field),
        }))}
      />
    </ChangedElsewhereNotice>
  );
}

/** What the merged sheet is, above its fields, where the two terms open their definitions (IHM-15). */
function SheetIntroduction(): ReactNode {
  return (
    <DefinitionList
      items={[
        {
          term: <GlossaryTerm term="typeSheet" />,
          key: 'typeSheet',
          details: sentence('taxonomy.mergeSheetIntro'),
        },
        {
          term: <GlossaryTerm term="datingRule" />,
          key: 'datingRule',
          details: sentence('taxonomy.mergeDatingIntro'),
        },
      ]}
    />
  );
}

/** A question on the merged sheet, whose answer the owner always gives (CL-TAX-08). */
function Question({ name, legend }: Readonly<{ name: string; legend: string }>): ReactNode {
  return (
    <RadioGroup
      name={name}
      legend={legend}
      requiredMark={sentence('interface.requiredMark')}
      options={ANSWERS}
    />
  );
}

/**
 * The second step of a merge (TAX-27): the merged sheet, prefilled with the surviving type's;
 * whether it covers at least the union of the sheets, and whether it covers more, two answers
 * independent of each other (CL-TAX-08); the checklist (TAX-12); and the save, which needs the
 * server (IHM-58). A refusal keeps the input, with what to put right, or with the type that
 * changed elsewhere as it now stands, whose version the next save expects (CL-IHM-18): the
 * versions travel in the state of the action from the render that mounted the form, never from
 * a later one, whose newer versions would hide that change. Once saved, the result takes the
 * place of the form.
 */
export function MergeForm({
  action,
  types,
  sheet,
  bounds,
  points,
  typeSheetPath,
  eventsToReviewPath,
}: MergeFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, { types, status: 'idle' });
  const isSaved = state.status === 'saved';
  return (
    <div className="flex flex-col gap-4">
      <Notice tone="success" message={isSaved ? sentence('taxonomy.mergeDone') : undefined} />
      {isSaved ? (
        <MergeResult
          saved={state}
          absorbed={state.types.absorbed}
          typeSheetPath={typeSheetPath}
          eventsToReviewPath={eventsToReviewPath}
        />
      ) : (
        <Form
          action={dispatch}
          errors={state.status === 'refused' ? state.errors : undefined}
          message={state.status === 'refused' ? state.message : undefined}
          errorSummaryTitle={sentence('taxonomy.mergeRefused')}
        >
          {state.status === 'changed_elsewhere' && <ChangedType sheet={state.current} />}
          <SheetIntroduction />
          <SheetFields prefix="" defaults={sheet} bounds={bounds} isComplete />
          <Question name={COVERS_UNION_FIELD} legend={sentence('taxonomy.mergeCoversUnion')} />
          <Question name={COVERS_MORE_FIELD} legend={sentence('taxonomy.mergeCoversMore')} />
          <ChecklistFields prefix="" points={points} />
          <div>
            <OnlineOnlySubmit label={sentence('taxonomy.mergeSave')} />
          </div>
        </Form>
      )}
    </div>
  );
}
