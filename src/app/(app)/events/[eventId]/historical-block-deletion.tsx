'use client';

import { useActionState, useMemo, useRef } from 'react';

import { useOnlineStatus } from '@/lib/offline';
import {
  ChangedElsewhereNotice,
  ConfirmDialog,
  DefinitionList,
  Form,
  FormField,
  RadioGroup,
  TextInput,
} from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { DETAIL_FIELD, REASON_FIELD } from './historical-block-fields';

import type { DeletionState, DeletionTarget } from './historical-block-actions';
import type { FieldErrors, SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

export type HistoricalDeletionProps = Readonly<{
  /** The Server Action that deletes the event, given the event and the version to delete. */
  action: (
    target: DeletionTarget,
    previous: DeletionState,
    formData: FormData,
  ) => Promise<DeletionState>;
  eventId: number;
  /** The version of the event that the page showed (CL-IHM-18). */
  version: number;
  /** The reasons of the closed list of IMP-33, each with its label, in their order. */
  reasons: readonly SelectOption[];
}>;

const IDLE: DeletionState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};

/** The error of each field that the last attempt refused, as the form shows it. */
function fieldErrorsOf(state: DeletionState): FieldErrors {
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
function formMessage(state: DeletionState, errors: FieldErrors): string | undefined {
  return state.status === 'failed' && Object.keys(errors).length === 0 ? state.message : undefined;
}

/** The event as it now stands, after an attempt refused because it changed meanwhile (CL-IHM-18). */
function ChangedElsewhere({ state }: Readonly<{ state: DeletionState }>): ReactNode {
  if (state.status !== 'changed_elsewhere') {
    return null;
  }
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

/**
 * The deletion of a historical event by the owner's hand (IMP-33, CA-IMP-20): a reason of
 * the closed list, under the reminder that an event is never deleted because of the game
 * that followed it, a precision for the reason Other, and two questions before anything is
 * deleted. Offline, Delete is unavailable and says why (IHM-57, IHM-58). A refusal keeps the
 * owner's input with what to put right; an event changed meanwhile shows as it now stands,
 * and the next attempt deletes that version (CL-IHM-18).
 */
export function HistoricalDeletion({
  action,
  eventId,
  version,
  reasons,
}: HistoricalDeletionProps): ReactNode {
  // The version that the last "changed elsewhere" notice showed, kept for every later attempt.
  const shownVersionRef = useRef<number | null>(null);
  const [state, dispatch] = useActionState(async (previous: DeletionState, formData: FormData) => {
    if (previous.status === 'changed_elsewhere') {
      shownVersionRef.current = previous.current.version;
    }
    // A row's version only grows: the newer of the page's and the notice's is the one shown.
    const expectedVersion = Math.max(version, shownVersionRef.current ?? version);
    return action({ eventId, expectedVersion }, previous, formData);
  }, IDLE);
  const errors = useMemo(() => fieldErrorsOf(state), [state]);
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={formMessage(state, errors)}
      errorSummaryTitle={sentence('imports.eventNotDeleted')}
    >
      <ChangedElsewhere state={state} />
      <RadioGroup
        name={REASON_FIELD}
        legend={sentence('imports.deletionReason')}
        hint={sentence('imports.deletionReminder')}
        options={reasons}
      />
      <FormField
        name={DETAIL_FIELD}
        label={sentence('imports.deletionDetail')}
        hint={sentence('imports.deletionDetailHint')}
      >
        <TextInput />
      </FormField>
      <ConfirmDialog
        variant="danger"
        triggerLabel={sentence('imports.deleteEvent')}
        title={sentence('imports.deleteEventTitle')}
        description={sentence('imports.deleteEventDescription')}
        confirmLabel={sentence('imports.deleteEventContinue')}
        cancelLabel={sentence('imports.keepEvent')}
        secondStep={{
          title: sentence('imports.deleteEventSecondTitle'),
          description: sentence('imports.deleteEventSecondDescription'),
          confirmLabel: sentence('imports.deleteEventForGood'),
        }}
        {...(isOffline ? { disabledReason: sentence('interface.unavailableOffline') } : {})}
      />
    </Form>
  );
}
