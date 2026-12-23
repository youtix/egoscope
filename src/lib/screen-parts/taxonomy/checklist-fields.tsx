'use client';

import { Checkbox } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { checklistFieldName } from './sheet-form-data';
import { checklistPointSentence } from './sheet-labels';

import type { ChecklistPoint, ValidationChecklist } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

export type ChecklistFieldsProps = Readonly<{
  prefix: string;
  /** The points of `checklistFor(type)`, in their order (TAX-12, CL-TAX-20). */
  points: ValidationChecklist;
  /** The points checked at first; none when left out. */
  confirmed?: readonly ChecklistPoint[];
}>;

const NONE_CONFIRMED: readonly ChecklistPoint[] = [];

/**
 * The clean-and-datable checklist of one type: a group named by its legend, then one box
 * per point in the order of `points`, each named under the prefix and labeled by its
 * sentence, for the owner to confirm one by one (TAX-12, CL-TAX-20, IHM-62).
 */
export function ChecklistFields({
  prefix,
  points,
  confirmed = NONE_CONFIRMED,
}: ChecklistFieldsProps): ReactNode {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1.5 leading-snug font-medium">
        {sentence('taxonomy.checklistTitle')}
      </legend>
      {points.map((point) => (
        <Checkbox
          key={point}
          name={checklistFieldName(point, prefix)}
          label={checklistPointSentence(point)}
          defaultChecked={confirmed.includes(point)}
        />
      ))}
    </fieldset>
  );
}
