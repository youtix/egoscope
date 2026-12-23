'use client';

import { useActionState, useRef } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { ChecklistFields, sheetFieldLabel } from '@/lib/screen-parts';
import { ChangedElsewhereNotice, DefinitionList, Form, GlossaryTerm } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { CHECKLIST_PREFIX } from './schema';

import type { ValidationState, ValidationTarget } from './schema';
import type { SheetContent, ValidationChecklist } from '@/lib/taxonomy';
import type { DefinitionItem, FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The texts of a sheet that TAX-01 requires, in the order of the sheet, beside the difficulty. */
const TEXT_ELEMENTS = [
  'name',
  'definition',
  'inclusionCriteria',
  'exclusionCriteria',
  'datingRule',
  'genericExample',
] as const;

const IDLE: ValidationState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};

/** A text of the sheet as it reads, or "None" for one left empty. */
const written = (text: string | null): string => text ?? sentence('taxonomy.valueNone');

/**
 * The term of an element of the sheet: the dating rule opens its definition at its first
 * label on the screen (IHM-15, CL-IHM-26), and is plain wherever it comes again.
 */
function termOf(element: (typeof TEXT_ELEMENTS)[number], isPlain: boolean): DefinitionItem['term'] {
  return element === 'datingRule' ? (
    <GlossaryTerm term="datingRule" plain={isPlain} />
  ) : (
    sheetFieldLabel(element)
  );
}

/**
 * The elements of TAX-01 of a sheet, each under its label, as the owner confirms the
 * checklist against them (TAX-01, TAX-12), the dating rule's term plain when `plain`.
 */
export function SheetElements({
  sheet,
  plain = false,
}: Readonly<{ sheet: SheetContent; plain?: boolean }>): ReactNode {
  const difficulty = sheet.documentationDifficulty;
  const items: DefinitionItem[] = [
    ...TEXT_ELEMENTS.map((element) => ({
      term: termOf(element, plain),
      key: element,
      details: written(sheet[element]),
    })),
    {
      term: sheetFieldLabel('documentationDifficulty'),
      details:
        difficulty === null
          ? written(difficulty)
          : valueLabel('DocumentationDifficulty', difficulty),
    },
  ];
  return <DefinitionList items={items} />;
}

/** The proposal as it now stands, after an attempt refused because it changed meanwhile (CL-IHM-18). */
function ChangedElsewhere({ state }: Readonly<{ state: ValidationState }>): ReactNode {
  if (state.status !== 'changed_elsewhere') {
    return null;
  }
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={sentence('interface.changedElsewhereMessage')}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      <SheetElements sheet={state.current.sheet} plain />
    </ChangedElsewhereNotice>
  );
}

export type ChecklistFormProps = Readonly<{
  /** The Server Action that validates the proposal, given the proposal and the version shown. */
  action: (
    target: ValidationTarget,
    previous: ValidationState,
    formData: FormData,
  ) => Promise<ValidationState>;
  typeId: string;
  /** The version of the proposal that the page showed (CL-IHM-18). */
  version: number;
  /** The points of `checklistFor(type)`, in their order (TAX-12, CL-TAX-20). */
  points: ValidationChecklist;
}>;

/**
 * The clean-and-datable checklist of a complete proposal, its eight points to confirm one by
 * one before "Validate this type" (TAX-12, CA-TAX-02, CL-TAX-20). Offline, the button is
 * unavailable and says why (IHM-57, IHM-58). A refusal keeps the boxes the owner checked,
 * with the points still to confirm; a proposal changed meanwhile shows as it now stands, and
 * the next attempt validates that version (CL-IHM-18).
 */
export function ChecklistForm({ action, typeId, version, points }: ChecklistFormProps): ReactNode {
  // The version that the last "changed elsewhere" notice showed, kept for every later attempt.
  const shownVersionRef = useRef<number | null>(null);
  const [state, dispatch] = useActionState(
    async (previous: ValidationState, formData: FormData) => {
      if (previous.status === 'changed_elsewhere') {
        shownVersionRef.current = previous.current.version;
      }
      // A row's version only grows: the newer of the page's and the notice's is the one shown.
      const expectedVersion = Math.max(version, shownVersionRef.current ?? version);
      return action({ typeId, expectedVersion }, previous, formData);
    },
    IDLE,
  );
  return (
    <Form
      action={dispatch}
      errors={state.status === 'failed' ? state.errors : NO_ERRORS}
      message={state.status === 'failed' ? state.message : undefined}
      errorSummaryTitle={sentence('taxonomy.validationRefused')}
    >
      <ChangedElsewhere state={state} />
      <ChecklistFields prefix={CHECKLIST_PREFIX} points={points} />
      <OnlineOnlySubmit label={sentence('taxonomy.validateTypeAction')} />
    </Form>
  );
}
