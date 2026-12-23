'use client';

import { useActionState, useMemo } from 'react';

import { paths } from '@/lib/navigation';
import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import {
  Card,
  ChangedElsewhereNotice,
  ConfirmDialog,
  DefinitionList,
  Form,
  FormField,
  GlossaryTerm,
  LongText,
  RadioGroup,
  Select,
  StatusPill,
  TextLink,
} from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { CHOICE_FIELD, REVIEW_CHOICES, TARGET_FIELD } from './review-fields';

import type { ReviewState, ReviewTarget } from './actions';
import type { CurrentEvent, ShownEvent } from './review-facts';
import type { ReviewChoiceValue } from './review-fields';
import type { DefinitionItem, FieldErrors, SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

export type ReviewRowProps = Readonly<{
  /** The Server Action that settles the event, given the event and the version to settle. */
  action: (target: ReviewTarget, previous: ReviewState, formData: FormData) => Promise<ReviewState>;
  /** The type whose list shows the event. */
  typeId: string;
  event: ShownEvent;
  /**
   * The types that the event may go to, each with its name: the other validated research
   * types for an event to requalify, the types of the split for an event to distribute.
   */
  targets: readonly SelectOption[];
  /** Whether the row is the first of the list, where the defined terms open their definition (IHM-15). */
  isFirst: boolean;
}>;

/** The form of a row that the last attempt came from: the one that keeps the event, or erases it. */
type SentFrom = 'keep' | 'erase';

/** Sends the form of a row, with `choice` when the form has no field of its own for it. */
type Submit = (from: SentFrom, choice?: ReviewChoiceValue) => (formData: FormData) => void;

/** The last attempt of a row: the form it came from, its answer and the version it settled. */
type Attempt = Readonly<{ from: SentFrom; state: ReviewState; version: number }>;

const IDLE: ReviewState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};

/** The version of the event that the last attempt leaves on screen: the notice's, once one shows it. */
function versionShown({ state, version }: Attempt): number {
  return state.status === 'changed_elsewhere' ? Math.max(version, state.current.version) : version;
}

/** The error of each field that the last attempt refused, as the form shows it. */
function fieldErrorsOf(state: ReviewState): FieldErrors {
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
function formMessage(state: ReviewState, errors: FieldErrors): string | undefined {
  return state.status === 'failed' && Object.keys(errors).length === 0 ? state.message : undefined;
}

/** The facts of an event, its sheet version opening its definition on the first row (IHM-15). */
function factsOf(event: CurrentEvent, isFirst: boolean): readonly DefinitionItem[] {
  return [
    { term: sentence('sensitivity.referenceDate'), details: event.referenceDate },
    {
      term: <GlossaryTerm term="sheetVersion" plain={!isFirst} />,
      key: 'sheet-version',
      details: event.sheetVersion,
    },
  ];
}

/** The event as it now stands, after a choice refused because it changed meanwhile (CL-IHM-18). */
function ChangedElsewhere({ state }: Readonly<{ state: ReviewState }>): ReactNode {
  if (state.status !== 'changed_elsewhere') {
    return null;
  }
  const { current } = state;
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={state.message}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      <DefinitionList
        items={[
          ...factsOf(current, false),
          { term: sentence('interface.description'), details: current.description },
        ]}
      />
    </ChangedElsewhereNotice>
  );
}

/** What a form shows of the last attempt: its field errors and its message, none for the other form. */
type Shown = Readonly<{ errors: FieldErrors; message: string | undefined }>;

const NOTHING_SHOWN: Shown = { errors: NO_ERRORS, message: undefined };

type FormProps = Readonly<{ shown: Readonly<Record<SentFrom, Shown>>; submit: Submit }>;

/** What each form of a row shows of `attempt`: its answer on the form that sent it, nothing on the other. */
function shownOf({ from, state }: Attempt): Readonly<Record<SentFrom, Shown>> {
  const errors = fieldErrorsOf(state);
  const last = { errors, message: formMessage(state, errors) };
  return {
    keep: from === 'keep' ? last : NOTHING_SHOWN,
    erase: from === 'erase' ? last : NOTHING_SHOWN,
  };
}

/** The field of the type that the event goes to, with no type chosen at first. */
function TargetField({
  label,
  targets,
}: Readonly<{ label: string; targets: readonly SelectOption[] }>) {
  const none = { value: '', label: sentence('taxonomy.reviewChooseType') };
  return (
    <FormField name={TARGET_FIELD} label={label}>
      <Select options={[none, ...targets]} />
    </FormField>
  );
}

/**
 * The erasure of an event that fits no type, under `heading`, behind two questions that say
 * it is permanent and counted on the type sheet (TAX-25, TAX-26, TAX-29, CL-TAX-09);
 * unavailable offline, which it says (IHM-57, IHM-58).
 */
function EraseForm({
  heading,
  choice,
  ...props
}: FormProps & Readonly<{ heading: string; choice: ReviewChoiceValue }>): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Form
      action={props.submit('erase', choice)}
      {...props.shown.erase}
      errorSummaryTitle={sentence('taxonomy.reviewNotSaved')}
    >
      <h3 className="font-semibold">{heading}</h3>
      <p className="text-ink-muted">{sentence('taxonomy.reviewEraseHint')}</p>
      <ConfirmDialog
        variant="danger"
        triggerLabel={sentence('taxonomy.reviewErase')}
        title={sentence('taxonomy.reviewEraseTitle')}
        description={sentence('taxonomy.reviewEraseDescription')}
        confirmLabel={sentence('taxonomy.reviewEraseContinue')}
        cancelLabel={sentence('imports.keepEvent')}
        secondStep={{
          title: sentence('taxonomy.reviewEraseSecondTitle'),
          description: sentence('taxonomy.reviewEraseSecondDescription'),
          confirmLabel: sentence('taxonomy.reviewEraseForGood'),
        }}
        {...(isOffline ? { disabledReason: sentence('interface.unavailableOffline') } : {})}
      />
    </Form>
  );
}

type ChoicesProps = FormProps & Readonly<{ targets: readonly SelectOption[] }>;

/**
 * The choices of an event to requalify (TAX-25, CL-TAX-07): it conforms to the version in
 * force or goes to another validated type, in one form, or it does not conform and is erased,
 * in another. Without another validated research type, the reassignment is not offered.
 */
function RequalifyChoices({ targets, ...props }: ChoicesProps): ReactNode {
  const choices = [
    REVIEW_CHOICES.conforms,
    ...(targets.length > 0 ? [REVIEW_CHOICES.reassigned] : []),
  ];
  const options = choices.map((value) => ({
    value,
    label: valueLabel('RequalificationChoice', value),
  }));
  return (
    <>
      <Form
        action={props.submit('keep')}
        {...props.shown.keep}
        errorSummaryTitle={sentence('taxonomy.reviewNotSaved')}
      >
        <RadioGroup
          name={CHOICE_FIELD}
          legend={sentence('taxonomy.reviewChoiceLegend')}
          options={options}
          {...(targets.length > 0 ? {} : { hint: sentence('taxonomy.reviewNoOtherType') })}
        />
        {targets.length > 0 && (
          <TargetField label={sentence('taxonomy.reviewTargetType')} targets={targets} />
        )}
        <OnlineOnlySubmit label={sentence('taxonomy.reviewSaveChoice')} />
      </Form>
      <EraseForm
        {...props}
        heading={valueLabel('RequalificationChoice', REVIEW_CHOICES.nonConforming)}
        choice={REVIEW_CHOICES.nonConforming}
      />
    </>
  );
}

/**
 * The choices of an event of a split type (TAX-29, CL-TAX-22): one of the types of the split,
 * in one form, or none, when it is erased, in another.
 */
function DistributeChoices({ targets, ...props }: ChoicesProps): ReactNode {
  return (
    <>
      <Form
        action={props.submit('keep', REVIEW_CHOICES.distributed)}
        {...props.shown.keep}
        errorSummaryTitle={sentence('taxonomy.reviewNotSaved')}
      >
        <TargetField label={sentence('taxonomy.reviewNewType')} targets={targets} />
        <OnlineOnlySubmit label={sentence('taxonomy.reviewDistribute')} />
      </Form>
      <EraseForm
        {...props}
        heading={sentence('taxonomy.reviewFitsNone')}
        choice={REVIEW_CHOICES.fitsNone}
      />
    </>
  );
}

/**
 * One event to review (TAX-25, TAX-29): its player, its mark, its reference date, its sheet
 * version and its description, a link to its page, where the owner reads it before judging
 * it, and the choices of its mark. A refusal keeps the owner's input with what to put
 * right; an event changed meanwhile shows as it now stands, and the next choice settles that
 * version, or none once the event is settled (CL-IHM-18).
 */
export function ReviewRow({ action, typeId, event, targets, isFirst }: ReviewRowProps): ReactNode {
  /** What the row sends: the form it came from and the form's data. */
  type Sent = Readonly<{ from: SentFrom; formData: FormData }>;
  const [attempt, dispatch] = useActionState(
    async (previous: Attempt, sent: Sent): Promise<Attempt> => {
      // A row's version only grows: the newer of the list's and the last notice's is settled.
      const version = Math.max(event.version, versionShown(previous));
      const state = await action(
        { typeId, eventId: event.eventId, expectedVersion: version },
        previous.state,
        sent.formData,
      );
      return { from: sent.from, state, version };
    },
    { from: 'keep', state: IDLE, version: event.version },
  );
  const { state } = attempt;
  const submit = useMemo<Submit>(
    () => (from, choice) => (formData) => {
      if (choice !== undefined) {
        formData.set(CHOICE_FIELD, choice);
      }
      dispatch({ from, formData });
    },
    [dispatch],
  );
  // The mark that the choices settle: none once the event, as it now stands, lost it.
  const mark =
    state.status === 'changed_elsewhere' && state.current.mark !== event.mark ? null : event.mark;
  // One errors object per answer, so that the summary takes the focus once per answer.
  const shown = useMemo(() => shownOf(attempt), [attempt]);
  const choices = { shown, submit, targets };
  return (
    <Card title={event.playerName}>
      <div className="flex flex-col gap-3">
        <StatusPill label={valueLabel('EventTypeLinkMark', event.mark)} />
        <DefinitionList items={factsOf(event, isFirst)} />
        <LongText label={sentence('interface.description')} text={event.description} />
        <TextLink href={paths.event(event.eventId)} label={sentence('taxonomy.reviewOpenEvent')} />
        <ChangedElsewhere state={state} />
        {mark === 'to_requalify' && <RequalifyChoices {...choices} />}
        {mark === 'to_distribute' && <DistributeChoices {...choices} />}
      </div>
    </Card>
  );
}
