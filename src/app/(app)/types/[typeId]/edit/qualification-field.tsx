'use client';

import { FormField, RadioGroup, Textarea } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import {
  MODIFICATION_KINDS,
  QUALIFICATION_FIELD,
  REASON_FIELD,
  SCOPE_FIELD,
  SUBSTANTIVE_CHANGE_SCOPES,
} from './schema';

import type { ModificationKind } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/** Why the qualification is preset as it is (TAX-22, H-TAX-08). */
function presetHint(preset: ModificationKind): string {
  return preset === 'formal'
    ? sentence('taxonomy.presetFormal')
    : sentence('taxonomy.presetSubstantive');
}

/**
 * The second step of a modification (TAX-21, TAX-22): the qualification, chosen at first as
 * it is preset, which a new preset chooses again, with the reason of the preset; the scope
 * of a substantive change; and the required reason, both kept from one preset to the next.
 * Their errors come from the `Form` around them, by name.
 */
export function QualificationField({ preset }: Readonly<{ preset: ModificationKind }>): ReactNode {
  return (
    <div className="flex flex-col gap-6">
      <RadioGroup
        // A new preset is a new proposal: the choice made under the old one starts over.
        key={preset}
        name={QUALIFICATION_FIELD}
        legend={sentence('taxonomy.changeKind')}
        hint={presetHint(preset)}
        requiredMark={sentence('interface.requiredMark')}
        options={MODIFICATION_KINDS.map((kind) => ({
          value: kind,
          label: valueLabel('TypeSheetChangeKind', kind),
        }))}
        defaultValue={preset}
      />
      <RadioGroup
        name={SCOPE_FIELD}
        legend={sentence('taxonomy.changeScope')}
        hint={sentence('taxonomy.changeScopeHint')}
        options={SUBSTANTIVE_CHANGE_SCOPES.map((scope) => ({
          value: scope,
          label: valueLabel('SubstantiveChangeScope', scope),
        }))}
      />
      <FormField
        name={REASON_FIELD}
        label={sentence('taxonomy.changeReason')}
        requiredMark={sentence('interface.requiredMark')}
      >
        <Textarea />
      </FormField>
    </div>
  );
}
