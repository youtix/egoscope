'use client';

import { useActionState, useId } from 'react';

import { useOnlineStatus } from '@/lib/offline';
import { sheetFieldLabel, sheetFieldNames, switchedOffCriterionOptions } from '@/lib/screen-parts';
import { ConfirmDialog, Form, FormField, Notice, Select } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ChangedSheetNotice } from './changed-sheet-notice';

import type { EditState } from './schema';
import type { SwitchedOffCriterion } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/**
 * What the criterion form holds: the state of a form of the edit screen and, once a save is
 * accepted, whether it changed the criterion or found the value already in force.
 */
export type CriterionState = EditState & Readonly<{ outcome?: 'saved' | 'in_force' }>;

/** The Server Action that switches the criterion, `switchCriterion` with its type. */
export type CriterionAction = (
  previous: CriterionState,
  formData: FormData,
) => Promise<CriterionState>;

export type CriterionFormProps = Readonly<{
  action: CriterionAction;
  /** The version of the type that the screen read (CL-IHM-18). */
  version: number;
  /** The criterion switched off now, or null for none (CL-TAX-17). */
  criterion: SwitchedOffCriterion | null;
  /** Whether co-occurring cases may be chosen (ADR 0016). */
  offersCoOccurring: boolean;
}>;

/** What the form says of an accepted save, nothing before one. */
function outcomeNotice(outcome: CriterionState['outcome']): ReactNode {
  return outcome === 'in_force' ? (
    <Notice tone="info" message={sentence('taxonomy.criterionInForce')} />
  ) : (
    <Notice
      tone="success"
      message={outcome === 'saved' ? sentence('taxonomy.criterionSaved') : undefined}
    />
  );
}

/**
 * The button of the form, behind the confirmation that all profiles will be recalculated
 * (IHM-37, CL-IHM-12) and that the sheet typed above and not saved is lost; offline,
 * disabled with its reason (IHM-58).
 */
function ConfirmedSave(): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <ConfirmDialog
      triggerLabel={sentence('taxonomy.saveCriterion')}
      title={sentence('taxonomy.switchCriterionConfirmTitle')}
      description={`${sentence('crossCutting.parametersRecalculatesProfiles')} ${sentence('taxonomy.switchCriterionLosesSheet')}`}
      confirmLabel={sentence('crossCutting.parametersSaveAndRecalculate')}
      cancelLabel={sentence('crossCutting.parametersKeepValue')}
      {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
    />
  );
}

/**
 * The switch of one doubtful-case criterion of a validated type (CL-TAX-17, ADR 0016): the
 * value in force chosen, saved once confirmed. It sends the newer of the version that the
 * screen read and the one that its last answer holds, so that a modification saved above
 * does not make it stale, and a save refused as changed elsewhere sends next the version
 * that its notice shows (CL-IHM-18). A screen that reads another criterion in force shows
 * it in the list.
 */
export function CriterionForm({
  action,
  version,
  criterion,
  offersCoOccurring,
}: CriterionFormProps): ReactNode {
  const titleId = useId();
  const [state, dispatch] = useActionState(
    async (previous: CriterionState, formData: FormData) =>
      // A version never comes back, so the larger one is the newer.
      action({ ...previous, version: Math.max(previous.version, version) }, formData),
    { version },
  );
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4 border-t border-line pt-6">
      <h3 id={titleId} className="text-lg leading-snug font-semibold">
        {sentence('taxonomy.switchCriterionTitle')}
      </h3>
      <Form
        action={dispatch}
        errors={state.errors}
        message={state.message}
        errorSummaryTitle={sentence('taxonomy.changeNotSaved')}
      >
        {outcomeNotice(state.outcome)}
        <ChangedSheetNotice current={state.current} />
        <FormField
          name={sheetFieldNames('').switchedOffCriterion}
          label={sheetFieldLabel('switchedOffCriterion')}
          hint={sentence('taxonomy.switchCriterionHint')}
        >
          <Select
            key={criterion ?? ''}
            options={switchedOffCriterionOptions(offersCoOccurring)}
            defaultValue={criterion ?? ''}
          />
        </FormField>
        <div>
          <ConfirmedSave />
        </div>
      </Form>
    </section>
  );
}
