import { FormField, RadioGroup, Textarea } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { DISMISSAL_FIELDS, DISMISSAL_REASONS } from './dismissal-form-data';

import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

const REASON_OPTIONS: readonly SelectOption[] = DISMISSAL_REASONS.map((reason) => ({
  value: reason,
  label: valueLabel('DismissalReason', reason),
}));

/**
 * The reason of a dismissal, one of a closed list with none chosen first, and its comment,
 * which the reason "Other" requires (DET-43). The screen puts them in a form of its own,
 * whose errors show beside each field.
 */
export function DismissalFields(): ReactNode {
  return (
    <>
      <RadioGroup
        name={DISMISSAL_FIELDS.reason}
        legend={sentence('detection.dismissalReason')}
        requiredMark={sentence('interface.requiredMark')}
        options={REASON_OPTIONS}
      />
      <FormField
        name={DISMISSAL_FIELDS.comment}
        label={sentence('detection.dismissalComment')}
        hint={sentence('detection.dismissalCommentHint', {
          reason: valueLabel('DismissalReason', 'other'),
        })}
      >
        <Textarea />
      </FormField>
    </>
  );
}
