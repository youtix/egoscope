'use client';

import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import { ChangedElsewhereNotice, ConfirmDialog, DefinitionList, Form, Notice } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ValueField } from './parameter-fields';
import { useParameterAction } from './use-parameter-action';

import type { SaveState } from './schema';
import type { ParameterAction } from './use-parameter-action';
import type { ValueInput } from '@/lib/params';
import type { ConfirmationStep } from '@/lib/ui';
import type { ReactNode } from 'react';

export type ParameterEditorProps = Readonly<{
  /** The key of the parameter, which each form sends. */
  parameterKey: string;
  /** Its name and allowed values, as the registry writes them. */
  label: string;
  allowed: string;
  /** The kind of its value and the bounds it holds, and the value in force as its controls hold it. */
  input: ValueInput;
  formValues: readonly string[];
  /** The version of the setting that the screen read, which a save or a restore sends back (CL-IHM-18). */
  version: number;
  /** Whether the value in force is the default, which leaves nothing to restore, as its disabled button says. */
  isAtDefault: boolean;
  /**
   * For a parameter that influences calculations, the consequence of a change, which its
   * confirmation states: all profiles, or the validation table, recalculated (IHM-37,
   * CL-IHM-12).
   */
  consequence: string | undefined;
  /** The Server Actions that save the value and restore the default. */
  save: ParameterAction;
  restore: ParameterAction;
}>;

/** What a form of the editor shows of its last submission, and the setting it changes. */
type OutcomeProps = Readonly<{ state: SaveState; label: string; savedMessage: string }>;

/**
 * The outcome of the last submission of a form: that it went through, or the setting as it
 * now stands, changed elsewhere since the screen showed it, beside the owner's kept input
 * (CL-IHM-18).
 */
function Outcome({ state, label, savedMessage }: OutcomeProps): ReactNode {
  return (
    <>
      <Notice tone="success" message={state.saved === true ? savedMessage : undefined} />
      {state.current !== undefined && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList items={[{ term: label, details: state.current.written }]} />
        </ChangedElsewhereNotice>
      )}
    </>
  );
}

type SubmitProps = Readonly<{
  label: string;
  confirmation: ConfirmationStep | undefined;
  /** Why the action is not available online either. */
  unavailable?: string | undefined;
}>;

/**
 * The button of a form whose submission first asks the confirmation of its consequence
 * (IHM-37, CL-TRV-17); offline, disabled with its reason, so that nothing is sent (IHM-58).
 */
function ConfirmedSubmit({
  label,
  confirmation,
  unavailable,
}: SubmitProps & Readonly<{ confirmation: ConfirmationStep }>): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  const reason = isOffline ? sentence('interface.unavailableOffline') : unavailable;
  return (
    <ConfirmDialog
      triggerLabel={label}
      {...confirmation}
      cancelLabel={sentence('crossCutting.parametersKeepValue')}
      {...(reason !== undefined && { disabledReason: reason })}
    />
  );
}

/**
 * The button that sends a form: for a parameter that influences calculations, behind the
 * confirmation of its consequence; offline, disabled with its reason (IHM-58).
 */
function Submit({ label, confirmation, unavailable }: SubmitProps): ReactNode {
  if (confirmation !== undefined) {
    return <ConfirmedSubmit label={label} confirmation={confirmation} unavailable={unavailable} />;
  }
  return (
    <OnlineOnlySubmit
      label={label}
      {...(unavailable !== undefined && { disabledReason: unavailable })}
    />
  );
}

/** The confirmation of a submission, when the parameter has a consequence to state. */
function confirmationOf(
  consequence: string | undefined,
  title: string,
  confirmLabel: string,
): ConfirmationStep | undefined {
  return consequence === undefined ? undefined : { title, description: consequence, confirmLabel };
}

/** The form that saves the value of the controls, checked by the parameters against its bounds (CL-TRV-16). */
function SaveForm(props: ParameterEditorProps): ReactNode {
  const { parameterKey, label, version, consequence } = props;
  const [state, dispatch] = useParameterAction(props.save, parameterKey, version);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('crossCutting.parametersValueNotSaved')}
    >
      <Outcome
        state={state}
        label={label}
        savedMessage={sentence('crossCutting.parametersValueSaved')}
      />
      <ValueField
        key={version}
        input={props.input}
        label={label}
        allowed={props.allowed}
        formValues={props.formValues}
      />
      <div>
        <Submit
          label={sentence('crossCutting.parametersSave')}
          confirmation={confirmationOf(
            consequence,
            sentence('crossCutting.parametersSaveTitle', { parameter: label }),
            sentence('crossCutting.parametersSaveAndRecalculate'),
          )}
        />
      </div>
    </Form>
  );
}

/** The form that restores the default, a quota limit to "not entered" (TRV-35, CL-TRV-12). */
function RestoreForm({
  parameterKey,
  label,
  version,
  isAtDefault,
  consequence,
  restore,
}: ParameterEditorProps): ReactNode {
  const [state, dispatch] = useParameterAction(restore, parameterKey, version);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('crossCutting.parametersDefaultNotRestored')}
    >
      <Outcome
        state={state}
        label={label}
        savedMessage={sentence('crossCutting.parametersDefaultRestored')}
      />
      <div>
        <Submit
          label={sentence('crossCutting.parametersRestoreDefault')}
          confirmation={confirmationOf(
            consequence,
            sentence('crossCutting.parametersRestoreTitle', { parameter: label }),
            sentence('crossCutting.parametersRestoreAndRecalculate'),
          )}
          unavailable={isAtDefault ? sentence('crossCutting.parametersAlreadyDefault') : undefined}
        />
      </div>
    </Form>
  );
}

/**
 * The editor of a parameter of the parameters screen (TRV-34, TRV-35): its control, filled
 * with the value in force, and the save, then "Restore default", which says why it is
 * unavailable while the value is the default. A value outside the bounds is refused with them, beside its control, and stays
 * there (CL-TRV-16); a setting changed elsewhere meanwhile shows as it now stands
 * (CL-IHM-18); for a parameter that influences calculations, each change first asks the
 * confirmation of its consequence (IHM-37, CL-IHM-12); offline, nothing can be sent (IHM-58).
 */
export function ParameterEditor(props: ParameterEditorProps): ReactNode {
  return (
    <div className="flex flex-col gap-4">
      <SaveForm {...props} />
      <RestoreForm {...props} />
    </div>
  );
}
