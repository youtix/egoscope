'use client';

import { useActionState, useId } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Checkbox, Form, GlossaryTerm, RadioGroup } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { SURVIVOR_FIELD, typeFieldName } from './merge-fields';

import type { ChoiceState } from './merge-fields';
import type { TypeRef } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

export type ChoiceFormProps = Readonly<{
  /** The Server Action that checks the choice and goes to its address. */
  action: (previous: ChoiceState, formData: FormData) => Promise<ChoiceState>;
  /** The types that a merge may take, by name. */
  candidates: readonly TypeRef[];
  /** The types ticked at first: what is still offered of a choice that no longer holds. */
  ticked: readonly string[];
  /** The surviving type chosen at first, if it is still offered. */
  survivor: string | undefined;
  /** Why the choice of the address no longer holds, if it does not. */
  message: string | undefined;
}>;

/**
 * The first step of a merge (TAX-27, CL-TAX-20): a box per type that a merge may take, by its
 * name, and the surviving type among the same types; its button, which needs the server
 * (IHM-58), sends the choice to the action. A refused choice keeps the boxes and the surviving
 * type as the owner left them, with its reason in the summary.
 */
export function ChoiceForm({
  action,
  candidates,
  ticked,
  survivor,
  message,
}: ChoiceFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, { message });
  const hintId = useId();
  return (
    <Form
      action={dispatch}
      message={state.message}
      errorSummaryTitle={sentence('taxonomy.mergeChoiceRefused')}
    >
      <fieldset aria-describedby={hintId} className="flex flex-col gap-1.5">
        <legend className="leading-snug font-medium">
          <GlossaryTerm term="eventType" label={sentence('taxonomy.mergeTypesLegend')} />
        </legend>
        <p id={hintId} className="text-sm text-ink-muted">
          {sentence('taxonomy.mergeTypesHint')}
        </p>
        {candidates.map((type) => (
          <Checkbox
            key={type.id}
            name={typeFieldName(type.id)}
            label={type.name}
            defaultChecked={ticked.includes(type.id)}
          />
        ))}
      </fieldset>
      <RadioGroup
        name={SURVIVOR_FIELD}
        legend={sentence('taxonomy.mergeSurvivorLegend')}
        hint={sentence('taxonomy.mergeSurvivorHint')}
        options={candidates.map((type) => ({ value: type.id, label: type.name }))}
        {...(survivor !== undefined && { defaultValue: survivor })}
      />
      <div>
        <OnlineOnlySubmit label={sentence('taxonomy.mergeChooseTypes')} />
      </div>
    </Form>
  );
}
