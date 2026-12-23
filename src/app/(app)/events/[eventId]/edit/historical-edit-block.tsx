'use client';

import { useActionState, useMemo, useState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import {
  Button,
  ChangedElsewhereNotice,
  DateInput,
  DefinitionList,
  Form,
  FormField,
  GlossaryTerm,
  Select,
  Textarea,
  TextInput,
} from '@/lib/ui';
import { definition, formatCount, sentence, valueLabel } from '@/lib/wording';

import {
  FIELDS,
  GAME_STAKES,
  INJURY_RETURNS,
  RESEARCH_CONFIDENCES,
  sourceField,
} from './historical-edit-fields';

import type {
  ContextFields,
  DateFields,
  EditState,
  EventEdit,
  SourceFields,
} from './historical-edit-fields';
import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The action of the form: the Server Action, bound to the event. */
type EditAction = (previous: EditState, formData: FormData) => Promise<EditState>;

type CorrectableEdit = Exclude<EventEdit, Readonly<{ origin: 'detected' }>>;
type HistoricalEdit = Extract<EventEdit, Readonly<{ origin: 'historical' }>>;

const INJURY_RETURN_OPTIONS = INJURY_RETURNS.map((value) => ({
  value,
  label: valueLabel('InjuryReturn', value),
}));
const GAME_STAKES_OPTIONS = GAME_STAKES.map((value) => ({
  value,
  label: valueLabel('GameStakes', value),
}));
const CONFIDENCE_OPTIONS = RESEARCH_CONFIDENCES.map((value) => ({
  value,
  label: valueLabel('ResearchConfidence', value),
}));
const NO_DATE: DateFields = { on: '', time: '', zone: '' };
const NEW_SOURCE: SourceFields = { url: '', outlet: '', title: '', published: NO_DATE };
const FIELDSET_CLASSES = 'flex min-w-0 flex-col gap-4 rounded-lg border border-line p-4';
const LEGEND_CLASSES = 'px-1 leading-snug font-medium';

/** The field errors of a refused save, each field's messages as one text. */
function errorsOf(state: EditState): FieldErrors | undefined {
  if (state.status !== 'failed') {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(state.fieldErrors).map(([field, messages]) => [
      field,
      messages?.join(' ') ?? '',
    ]),
  );
}

/** A day, an optional time and its zone, the owner's when left empty (CL-IMP-31). */
function DateGroup({
  legend,
  names,
  dateLabel,
  value,
  zoneName,
}: Readonly<{
  legend: string;
  names: Readonly<{ on: string; time: string; zone: string }>;
  dateLabel: string;
  value: DateFields;
  zoneName: string;
}>): ReactNode {
  return (
    <fieldset className={FIELDSET_CLASSES}>
      <legend className={LEGEND_CLASSES}>{legend}</legend>
      <FormField name={names.on} label={dateLabel}>
        <DateInput defaultValue={value.on} />
      </FormField>
      <FormField
        name={names.time}
        label={sentence('imports.correctionTime')}
        hint={sentence('imports.correctionTimeHint')}
      >
        <TextInput defaultValue={value.time} autoComplete="off" />
      </FormField>
      <FormField
        name={names.zone}
        label={sentence('imports.correctionZone')}
        hint={sentence('imports.correctionZoneHint', { zone: zoneName })}
      >
        <TextInput defaultValue={value.zone} autoComplete="off" />
      </FormField>
    </fieldset>
  );
}

/** The source rows, each removable while another stays, and the button that adds one (IMP-32). */
function SourceRows({
  initial,
  zoneName,
}: Readonly<{ initial: readonly SourceFields[]; zoneName: string }>): ReactNode {
  /** A source row of the form, under the key of its fields. */
  type SourceRow = Readonly<{ key: number; source: SourceFields }>;
  const [rows, setRows] = useState<readonly SourceRow[]>(() =>
    initial.map((source, key) => ({ key, source })),
  );
  // A key never given before, so that no row takes the fields of a removed one.
  const [nextKey, setNextKey] = useState(initial.length);
  const add = (): void => {
    setRows((current) => [...current, { key: nextKey, source: NEW_SOURCE }]);
    setNextKey(nextKey + 1);
  };
  const remove = (key: number): void => {
    setRows((current) => current.filter((row) => row.key !== key));
  };
  const onlyOne = rows.length === 1 ? sentence('imports.correctionKeepOneSource') : undefined;
  return (
    <div className="flex flex-col gap-4">
      <h3 className="leading-snug font-semibold">{sentence('sensitivity.sources')}</h3>
      {rows.map(({ key, source }, index) => {
        const n = formatCount(index + 1);
        return (
          <fieldset key={key} className={FIELDSET_CLASSES}>
            <legend className={LEGEND_CLASSES}>
              {sentence('imports.correctionSource', { n })}
            </legend>
            <FormField name={sourceField(key, 'url')} label={sentence('interface.sourceLink')}>
              <TextInput type="url" defaultValue={source.url} autoComplete="off" />
            </FormField>
            <FormField name={sourceField(key, 'outlet')} label={sentence('interface.sourceOutlet')}>
              <TextInput defaultValue={source.outlet} autoComplete="off" />
            </FormField>
            <FormField name={sourceField(key, 'title')} label={sentence('interface.sourceTitle')}>
              <TextInput defaultValue={source.title} autoComplete="off" />
            </FormField>
            <DateGroup
              legend={sentence('interface.sourcePublished')}
              names={{
                on: sourceField(key, 'date'),
                time: sourceField(key, 'time'),
                zone: sourceField(key, 'zone'),
              }}
              dateLabel={sentence('imports.correctionDate')}
              value={source.published}
              zoneName={zoneName}
            />
            <div>
              <Button
                label={sentence('imports.correctionRemoveSource', { n })}
                variant="secondary"
                onClick={() => {
                  remove(key);
                }}
                {...(onlyOne !== undefined && { disabledReason: onlyOne })}
              />
            </div>
          </fieldset>
        );
      })}
      <div>
        <Button label={sentence('imports.correctionAddSource')} variant="secondary" onClick={add} />
      </div>
    </div>
  );
}

/** Every field of a historical event but its context (IMP-32): its type, date, description and sources. */
function HistoricalFields({ edit }: Readonly<{ edit: HistoricalEdit }>): ReactNode {
  return (
    <>
      <h2 className="text-lg leading-snug font-semibold">
        <GlossaryTerm term="historicalEvent" />
      </h2>
      <FormField name={FIELDS.eventType} label={definition('eventType').label} term="eventType">
        <Select options={edit.types} defaultValue={edit.typeId} />
      </FormField>
      <DateGroup
        legend={sentence('imports.correctionPublicDate')}
        names={{ on: FIELDS.publicDate, time: FIELDS.publicTime, zone: FIELDS.publicZone }}
        dateLabel={sentence('imports.correctionDate')}
        value={edit.publicDate}
        zoneName={edit.zoneName}
      />
      <FormField name={FIELDS.description} label={sentence('interface.description')}>
        <Textarea defaultValue={edit.description} />
      </FormField>
      <SourceRows initial={edit.sources} zoneName={edit.zoneName} />
    </>
  );
}

/** The two context indications, the only fields of a calendar-derived event (DSN-07, ADR 0015). */
function ContextGroup({ context }: Readonly<{ context: ContextFields }>): ReactNode {
  return (
    <>
      <FormField name={FIELDS.injuryReturn} label={sentence('sensitivity.returnFromInjury')}>
        <Select options={INJURY_RETURN_OPTIONS} defaultValue={context.injuryReturn} />
      </FormField>
      <FormField name={FIELDS.gameStakes} label={sentence('sensitivity.gameStakes')}>
        <Select options={GAME_STAKES_OPTIONS} defaultValue={context.gameStakes} />
      </FormField>
    </>
  );
}

/** The research confidence and the unverified note of a historical event (IMP-15, IMP-32). */
function ResearchFields({ edit }: Readonly<{ edit: HistoricalEdit }>): ReactNode {
  return (
    <>
      <FormField
        name={FIELDS.researchConfidence}
        label={definition('researchConfidence').label}
        term="researchConfidence"
      >
        <Select options={CONFIDENCE_OPTIONS} defaultValue={edit.researchConfidence} />
      </FormField>
      <FormField name={FIELDS.unverifiedNote} label={sentence('imports.correctionUnverifiedNote')}>
        <Textarea defaultValue={edit.unverifiedNote} />
      </FormField>
    </>
  );
}

/** The form of a historical or calendar-derived event, with the answer of its last save. */
function CorrectionForm({
  edit,
  action,
}: Readonly<{ edit: CorrectableEdit; action: EditAction }>): ReactNode {
  const [state, dispatch] = useActionState(action, { status: 'idle', version: edit.version });
  const errors = useMemo(() => errorsOf(state), [state]);
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={state.status === 'failed' ? state.message : undefined}
      errorSummaryTitle={sentence('imports.correctionNotSaved')}
    >
      {state.status === 'changed_elsewhere' && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={state.message}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList items={state.current.map(([term, details]) => ({ term, details }))} />
        </ChangedElsewhereNotice>
      )}
      {edit.origin === 'historical' && <HistoricalFields edit={edit} />}
      <ContextGroup context={edit.context} />
      {edit.origin === 'historical' && <ResearchFields edit={edit} />}
      <div>
        <OnlineOnlySubmit label={sentence('imports.correctionSave')} />
      </div>
    </Form>
  );
}

/**
 * The correction of a historical event or of a calendar-derived one (IMP-32, CL-IMP-31,
 * ADR 0015, CL-IHM-21, CL-IHM-18): a historical event's type among the validated research
 * types, its public date with an optional time and zone, its description, its sources, at
 * least one, its context, research confidence and unverified note; a calendar-derived
 * event's two context indications alone; nothing for a detected event, which the Lot 2
 * block corrects. A refused save shows its messages, or the current version of an event
 * changed elsewhere, and keeps the input; offline, the save is disabled (IHM-58).
 */
export function HistoricalEditBlock({
  edit,
  action,
}: Readonly<{ edit: EventEdit; action: EditAction }>): ReactNode {
  return edit.origin === 'detected' ? null : <CorrectionForm edit={edit} action={action} />;
}
