'use client';

import { useActionState, useRef, useState } from 'react';

import {
  Button,
  ChangedElsewhereNotice,
  Checkbox,
  DefinitionList,
  Form,
  FormField,
  Notice,
  PasswordInput,
  RadioGroup,
  Select,
  Switch,
  Textarea,
  TextInput,
} from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

/** What the sample action answers, as a Server Action would through `useActionState`. */
type Answer = Readonly<{ errors?: FieldErrors; message?: string; saved?: string }>;

const ZONES = [
  { value: 'Europe/Paris', label: 'Paris time' },
  { value: 'America/New_York', label: 'New York time' },
];

const CONFIDENCE_LEVELS = [
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

const REASONS = [
  { value: 'wrong-date', label: 'Wrong date' },
  { value: 'duplicate', label: 'Duplicate' },
  { value: 'other', label: 'Other' },
];

/** The sample check of the server: the name, a reason and the checked box are required. */
function check(formData: FormData): Answer {
  const errors: Record<string, string> = {};
  if (formData.get('displayName') === '') {
    errors['displayName'] = 'Enter a display name.';
  }
  if (!formData.has('reason')) {
    errors['reason'] = 'Choose a reason.';
  }
  if (!formData.has('understood')) {
    errors['understood'] = 'Check that you have read the explanation.';
  }
  return Object.keys(errors).length === 0
    ? { saved: 'The sample is saved.' }
    : { errors, message: 'Nothing was saved: correct the fields below.' };
}

/**
 * A field in a column narrow enough that its term's label wraps beside the button of
 * its definition, as a long label does on a small screen (IHM-60, CL-IHM-26).
 */
function NarrowFieldSample(): ReactNode {
  return (
    <div className="max-w-48">
      <FormField
        name="playingTimeThreshold"
        label="Playing-time threshold"
        term="playingTimeThreshold"
      >
        <TextInput inputMode="numeric" />
      </FormField>
    </div>
  );
}

/**
 * Every kind of field in one form, whose sample action refuses a missing name,
 * reason and checked box: the error summary, the field errors and the kept input
 * show once Save is pressed with the form empty. The list of zones tells its choice
 * as it is made, before the form is sent. The research confidence, the first label
 * of its glossary term on the gallery, opens its definition, and so does the
 * playing-time threshold in its narrow column; the check ignores both values.
 */
export function FieldsSample(): ReactNode {
  const [state, dispatch] = useActionState(
    (_previous: Answer, formData: FormData) => check(formData),
    {},
  );
  const [zone, setZone] = useState('Europe/Paris');
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle="The sample was not saved"
    >
      <Notice tone="success" message={state.saved} />
      <FormField
        name="displayName"
        label="Display name"
        hint="As it should appear on every screen."
        requiredMark="(required)"
      >
        <TextInput autoComplete="off" />
      </FormField>
      <FormField name="secret" label="Password">
        <PasswordInput autoComplete="new-password" revealLabel="Show the password" />
      </FormField>
      <FormField name="notes" label="Notes">
        <Textarea />
      </FormField>
      <FormField name="zone" label="Time zone">
        <Select options={ZONES} defaultValue="Europe/Paris" onValueChange={setZone} />
      </FormField>
      <p>{`Chosen zone, before the form is sent: ${zone}`}</p>
      <FormField name="researchConfidence" label="Research confidence" term="researchConfidence">
        <Select options={CONFIDENCE_LEVELS} defaultValue="high" />
      </FormField>
      <NarrowFieldSample />
      <RadioGroup
        name="reason"
        legend="Reason"
        hint="Pick the closest one."
        requiredMark="(required)"
        options={REASONS}
      />
      <Checkbox
        name="understood"
        label="I have read the explanation"
        hint="The sample is saved only once it is checked."
      />
      <Checkbox name="copy" label="Keep a copy" defaultChecked />
      <Switch name="digest" label="Daily digest" hint="A sample switch, off at first." />
      <Switch name="sound" label="Sound" defaultChecked />
      <div>
        <Button type="submit" label="Save" variant="primary" />
      </div>
    </Form>
  );
}

/**
 * A form whose sample action runs until another button ends it, as a slow server
 * would seem to: its submit button, once pressed, shows the wait. React holds
 * every other action of the page behind one that runs, so the wait must end.
 */
export function PendingSample(): ReactNode {
  const endWaitRef = useRef<(() => void) | undefined>(undefined);
  const wait = async (): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    endWaitRef.current = () => {
      resolve(undefined);
    };
    await promise;
  };
  return (
    <Form action={wait} errorSummaryTitle="The sample was not sent">
      <div className="flex flex-wrap gap-3">
        <Button type="submit" label="Send the sample" variant="primary" />
        <Button label="End the wait" onClick={() => endWaitRef.current?.()} />
      </div>
    </Form>
  );
}

// The version that "another device" saved while the sample was being edited.
const CURRENT_VERSION = 'Read every morning, before the first game of the day.';

/**
 * A form whose save always finds the object changed elsewhere: the notice shows
 * the current version, beside the input, which stays to be applied again
 * (CL-IHM-18).
 */
export function ChangedElsewhereSample(): ReactNode {
  const [current, dispatch] = useActionState((): string | undefined => CURRENT_VERSION, undefined);
  return (
    <Form action={dispatch} errorSummaryTitle="The note was not saved">
      {current !== undefined && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList items={[{ term: 'Note', details: current }]} />
        </ChangedElsewhereNotice>
      )}
      <FormField name="note" label="Note">
        <Textarea defaultValue="Read every evening." />
      </FormField>
      <div>
        <Button type="submit" label="Save the note" variant="primary" />
      </div>
    </Form>
  );
}
