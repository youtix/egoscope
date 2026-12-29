'use client';

import { useActionState, useMemo } from 'react';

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
  return state.status === 'changed_elsewhere' ? state.current.version : version;
}

/**
 * The event as the last answer shows it, when the choice was refused because it changed
 * elsewhere (CL-IHM-18); null otherwise, or once the list, read again, holds that version.
 */
function changedEvent(state: ReviewState, event: ShownEvent): CurrentEvent | null {
  return state.status === 'changed_elsewhere' && state.current.version > event.version
    ? state.current
    : null;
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

/**
 * Why the row offers no choice for `current`, the event as it now stands (IHM-61): it is
 * settled, or it waits for another choice, on the list that its link opens.
 */
function NoChoiceLeft({ current }: Readonly<{ current: CurrentEvent }>): ReactNode {
  return current.mark === null ? (
    <p className="font-semibold">{sentence('taxonomy.reviewSettledElsewhere')}</p>
  ) : (
    <>
      <p className="font-semibold">{sentence('taxonomy.reviewMovedElsewhere')}</p>
      <TextLink href={current.listHref} label={sentence('taxonomy.reviewOpenList')} />
    </>
  );
}

/**
 * The event as it now stands, after a choice refused because it changed meanwhile
 * (CL-IHM-18), with the type it now has, and why it has no choice left here, if so.
 */
function ChangedElsewhere({
  current,
  hasChoice,
}: Readonly<{ current: CurrentEvent; hasChoice: boolean }>): ReactNode {
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={sentence('interface.changedElsewhereMessage')}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      <div className="flex flex-col gap-3">
        {!hasChoice && <NoChoiceLeft current={current} />}
        <DefinitionList
          items={[
            {
              term: <GlossaryTerm term="eventType" plain />,
              key: 'type',
              details: current.typeName,
            },
            ...factsOf(current, false),
            { term: sentence('interface.description'), details: current.description },
          ]}
        />
      </div>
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
          title: sentence('sensitiveData.withdrawalSecondTitle'),
          description: sentence('taxonomy.reviewEraseSecondDescription'),
          confirmLabel: sentence('sensitiveData.withdrawalForGood'),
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
 * in one form, or none, when it is erased, in another. Once none of those types is validated
 * any more, the distribution is unavailable and says how to get one back.
 */
function DistributeChoices({ targets, ...props }: ChoicesProps): ReactNode {
  return (
    <>
      <Form
        action={props.submit('keep', REVIEW_CHOICES.distributed)}
        {...props.shown.keep}
        errorSummaryTitle={sentence('taxonomy.reviewNotSaved')}
      >
        {targets.length > 0 && (
          <TargetField label={sentence('taxonomy.reviewNewType')} targets={targets} />
        )}
        <OnlineOnlySubmit
          label={sentence('taxonomy.reviewDistribute')}
          {...(targets.length > 0
            ? {}
            : { disabledReason: sentence('taxonomy.reviewNoSplitType') })}
        />
      </Form>
      <EraseForm
        {...props}
        heading={sentence('taxonomy.reviewFitsNone')}
        choice={REVIEW_CHOICES.fitsNone}
      />
    </>
  );
}

/** The choices of `mark`: those of a requalification or those of a distribution (TAX-25, TAX-29). */
function Choices({ mark, ...props }: ChoicesProps & Readonly<{ mark: ShownEvent['mark'] }>) {
  return mark === 'to_requalify' ? (
    <RequalifyChoices {...props} />
  ) : (
    <DistributeChoices {...props} />
  );
}

/**
 * One event to review (TAX-25, TAX-29): its player, its mark, its reference date, its sheet
 * version and its description, a link to its page, where the owner reads it before judging
 * it, and the choices of its mark. A refusal keeps the owner's input with what to put
 * right; an event changed meanwhile shows as it now stands, and the next choice settles that
 * version, or none once the event is settled or waits for a choice of another list, which
 * the notice says (CL-IHM-18).
 */
export function ReviewRow({ action, typeId, event, targets, isFirst }: ReviewRowProps): ReactNode {
  /** What the row sends: the form it came from and the form's data. */
  type Sent = Readonly<{ from: SentFrom; formData: FormData }>;
  const initial: Attempt = { from: 'keep', state: IDLE, version: event.version };
  const [attempt, dispatch] = useActionState<Attempt, Sent>(async (previous, sent) => {
    // A row's version only grows: the newer of the list's and the last notice's is settled.
    const version = Math.max(event.version, versionShown(previous));
    const state = await action(
      { typeId, eventId: event.eventId, expectedVersion: version },
      previous.state,
      sent.formData,
    );
    return { from: sent.from, state, version };
  }, initial);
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
  const changed = changedEvent(state, event);
  // The mark that the event now has: none once it was settled on another device.
  const { mark } = changed ?? event;
  // The choices and their targets are those of the mark and the type that the list read.
  const hasChoice = changed === null || (mark === event.mark && changed.typeId === typeId);
  // One errors object per answer, so that the summary takes the focus once per answer.
  const shown = useMemo(() => shownOf(attempt), [attempt]);
  return (
    <Card title={event.playerName}>
      <div className="flex flex-col gap-3">
        {mark !== null && <StatusPill label={valueLabel('EventTypeLinkMark', mark)} />}
        <DefinitionList items={factsOf(event, isFirst)} />
        <LongText label={sentence('interface.description')} text={event.description} />
        <TextLink href={event.href} label={sentence('taxonomy.reviewOpenEvent')} />
        {changed !== null && <ChangedElsewhere current={changed} hasChoice={hasChoice} />}
        {hasChoice && <Choices mark={event.mark} shown={shown} submit={submit} targets={targets} />}
      </div>
    </Card>
  );
}
