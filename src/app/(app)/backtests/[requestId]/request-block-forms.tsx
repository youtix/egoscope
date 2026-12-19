'use client';

import { useActionState, useMemo, useState } from 'react';

import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import {
  ChangedElsewhereNotice,
  Checkbox,
  ConfirmDialog,
  DefinitionList,
  Form,
  FormField,
  Notice,
  Select,
  Textarea,
} from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { REASON_FIELD, removedTypeField, SEASON_FIELD } from './request-block-fields';

import type { EditState, RequestTarget } from './request-block-actions';
import type { FieldErrors, SelectOption } from '@/lib/ui';
import type { ReactNode, SyntheticEvent } from 'react';

/** A Server Action of the request block, given the request and the version to edit. */
export type EditAction = (target: RequestTarget, formData: FormData) => Promise<EditState>;

/** A requested type that a reduction may take out of the prompt. */
type RequestedType = Readonly<{ id: string; name: string }>;

export type RequestActionsProps = Readonly<{
  requestId: number;
  /** The version of the request that the page showed (CL-IHM-18). */
  version: number;
  /** Whether a requested type's sheet changed since the prompt, which Update cures (TAX-23). */
  isOutdated: boolean;
  types: readonly RequestedType[];
  /** The seasons that a reduction offers, each with its label (CL-BKT-09). */
  seasons: readonly SelectOption[];
  update: EditAction;
  reduce: EditAction;
  cancel: EditAction;
}>;

type FormProps = Readonly<{ requestId: number; version: number; action: EditAction }>;

/** The form of an edit as `useEdit` gives it. */
type Edit = Readonly<{
  state: EditState;
  dispatch: (formData: FormData) => void;
  errors: FieldErrors;
  message: string | undefined;
}>;

const IDLE: EditState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};
// The season choice that keeps the current ends of the periods.
const KEEP_ENDS = '';

/** The error of each field that the last attempt refused, as the form shows it. */
function fieldErrorsOf(state: EditState): FieldErrors {
  return state.status === 'failed'
    ? Object.fromEntries(
        Object.entries(state.fieldErrors).map(([name, messages]) => [
          name,
          (messages ?? []).join(' '),
        ]),
      )
    : NO_ERRORS;
}

/** The message on the whole form: a refusal that no field explains. */
function formMessage(state: EditState, errors: FieldErrors): string | undefined {
  return state.status === 'failed' && Object.keys(errors).length === 0 ? state.message : undefined;
}

/**
 * The state of the form of an edit: its answer, its dispatch, and the errors and message
 * that it shows. After a refusal for a change made elsewhere, the next attempt sends the
 * version that the notice shows, or the page's when the page shows a later one since
 * (CL-IHM-18).
 */
function useEdit({ requestId, version, action }: FormProps): Edit {
  const [state, dispatch] = useActionState(
    async (previous: EditState, formData: FormData) =>
      action(
        {
          requestId,
          expectedVersion:
            previous.status === 'changed_elsewhere'
              ? Math.max(previous.current.version, version)
              : version,
        },
        formData,
      ),
    IDLE,
  );
  const errors = useMemo(() => fieldErrorsOf(state), [state]);
  return { state, dispatch, errors, message: formMessage(state, errors) };
}

/** What the last attempt answered: the request as it now stands, or the edit saved (CL-IHM-18). */
function Answer({ state }: Readonly<{ state: EditState }>): ReactNode {
  if (state.status === 'changed_elsewhere') {
    return (
      <ChangedElsewhereNotice
        title={sentence('interface.changedElsewhereTitle')}
        message={state.message}
        currentVersionTitle={sentence('interface.currentVersionTitle')}
      >
        <DefinitionList items={state.current.facts.map(([term, details]) => ({ term, details }))} />
      </ChangedElsewhereNotice>
    );
  }
  return (
    <Notice tone="success" message={state.status === 'succeeded' ? state.message : undefined} />
  );
}

/** Update: the request takes the types validated since, and its prompt is produced again (BKT-15, TAX-23). */
function UpdateForm({
  isOutdated,
  ...props
}: FormProps & Readonly<{ isOutdated: boolean }>): ReactNode {
  const { state, dispatch, errors, message } = useEdit(props);
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={message}
      errorSummaryTitle={sentence('backtests.requestNotUpdated')}
    >
      <Answer state={state} />
      {isOutdated && (
        <p className="font-semibold">{sentence('backtests.requestEarlierSheetVersion')}</p>
      )}
      <p className="text-ink-muted">{sentence('backtests.requestUpdateHint')}</p>
      <OnlineOnlySubmit label={sentence('backtests.requestUpdate')} />
    </Form>
  );
}

/** Whether the reduction form inside `scope` takes a type out or chooses a season (CL-BKT-09). */
function isChosen(scope: HTMLElement): boolean {
  const season = scope.querySelector('select');
  return (
    scope.querySelector('input[type="checkbox"]:checked') !== null ||
    (season !== null && season.value !== KEEP_ENDS)
  );
}

type ReduceFormProps = FormProps &
  Readonly<{ types: readonly RequestedType[]; seasons: readonly SelectOption[] }>;

/**
 * Reduce: requested types taken out of the prompt and, among the seasons offered, a season
 * whose end ends the periods; offered only once a type or a season is chosen, since a
 * reduction that changes nothing would still produce the prompt again (BKT-15, CL-BKT-09).
 * A new version of the request, such as the one a reduction saved, offers its own types
 * and seasons: its choices start afresh, and Reduce waits for one again.
 */
function ReduceForm({ types, seasons, ...props }: ReduceFormProps): ReactNode {
  const { state, dispatch, errors, message } = useEdit(props);
  const { version } = props;
  // Whether the owner chose a type or a season in the form of this version.
  const [choice, setChoice] = useState<Readonly<{ version: number; isChosen: boolean }>>({
    version,
    isChosen: false,
  });
  const hasChoice = choice.version === version && choice.isChosen;
  const noteChoice = (event: SyntheticEvent<HTMLDivElement>): void => {
    setChoice({ version, isChosen: isChosen(event.currentTarget) });
  };
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={message}
      errorSummaryTitle={sentence('backtests.requestNotReduced')}
    >
      <Answer state={state} />
      <div key={version} className="flex flex-col gap-6" onChange={noteChoice}>
        <fieldset className="flex flex-col gap-2">
          <legend className="font-semibold">{sentence('backtests.requestReduceTypes')}</legend>
          {types.map((type) => (
            <Checkbox key={type.id} name={removedTypeField(type.id)} label={type.name} />
          ))}
        </fieldset>
        {seasons.length > 0 && (
          <FormField name={SEASON_FIELD} label={sentence('backtests.requestReduceSeason')}>
            <Select
              options={[
                { value: KEEP_ENDS, label: sentence('backtests.requestKeepEnds') },
                ...seasons,
              ]}
            />
          </FormField>
        )}
      </div>
      <OnlineOnlySubmit
        label={sentence('backtests.requestReduce')}
        {...(hasChoice ? {} : { disabledReason: sentence('backtests.requestReduceNothingChosen') })}
      />
    </Form>
  );
}

/**
 * Cancel request: an optional reason, then a confirmation before anything changes (BKT-14).
 * The reason sits in the form beside the confirmation, whose popup renders outside the form.
 */
function CancelForm(props: FormProps): ReactNode {
  const { state, dispatch, errors, message } = useEdit(props);
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={message}
      errorSummaryTitle={sentence('backtests.requestNotCanceled')}
    >
      <Answer state={state} />
      <FormField
        name={REASON_FIELD}
        label={sentence('backtests.requestReason')}
        hint={sentence('backtests.requestCancelReasonHint')}
      >
        <Textarea />
      </FormField>
      <ConfirmDialog
        variant="danger"
        triggerLabel={sentence('backtests.requestCancel')}
        title={sentence('backtests.requestCancelTitle')}
        description={sentence('backtests.requestCancelDescription')}
        confirmLabel={sentence('backtests.requestCancelConfirm')}
        cancelLabel={sentence('backtests.requestKeep')}
        {...(isOffline ? { disabledReason: sentence('interface.unavailableOffline') } : {})}
      />
    </Form>
  );
}

/**
 * The actions on a request to do (IHM-27): Update, which the notice of an earlier sheet
 * version calls for (TAX-23); Reduce, by types or to a season's end; and Cancel request,
 * with an optional reason and a confirmation (BKT-14, BKT-15). Offline, each is unavailable
 * and says why (IHM-57, IHM-58). A refusal keeps the owner's choice with what to put right,
 * or shows the request as it now stands (CL-IHM-18).
 */
export function RequestActions({
  requestId,
  version,
  isOutdated,
  types,
  seasons,
  update,
  reduce,
  cancel,
}: RequestActionsProps): ReactNode {
  const target = { requestId, version };
  return (
    <div className="flex flex-col gap-8">
      <UpdateForm {...target} action={update} isOutdated={isOutdated} />
      <ReduceForm {...target} action={reduce} types={types} seasons={seasons} />
      <CancelForm {...target} action={cancel} />
    </div>
  );
}
