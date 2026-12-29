'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useEffectEvent, useLayoutEffect, useState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { NEW_VARIANT, SharedNames, VariantFields } from '@/lib/screen-parts';
import { formatDayAndMonth } from '@/lib/time';
import {
  ChangedElsewhereNotice,
  DefinitionList,
  Form,
  FormField,
  GlossaryTerm,
  LinkButton,
  Notice,
  Select,
  TextInput,
} from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { BIRTHDAY_FIELD, BIRTHDAYS, birthdayValue, NAME_FIELD, NONE, TEAM_FIELD } from './schema';

import type { BirthdayPreview, CurrentIdentity, IdentityFormState, IdentityToEdit } from './schema';
import type { Birthday, NewNameVariant } from '@/lib/players';
import type { PlayerPage, SharedName, VariantRow } from '@/lib/screen-parts';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The Server Action that saves the identity, or previews its birthday change first. */
export type IdentityAction = (
  previous: IdentityFormState,
  formData: FormData,
) => Promise<IdentityFormState>;

export type IdentityFormProps = Readonly<{
  action: IdentityAction;
  identity: IdentityToEdit;
}>;

// "Not recorded", then every day and month of birth, never a year (CL-JOU-16, CL-DSN-21).
const BIRTHDAY_OPTIONS: readonly SelectOption[] = [
  { value: NONE, label: sentence('players.birthdayNotRecorded') },
  ...BIRTHDAYS.map((birthday) => ({
    value: birthdayValue(birthday),
    label: formatDayAndMonth(birthday.month, birthday.day),
  })),
];

/** A birthday as the screen writes it: "14 March", or "Not recorded". */
const writtenBirthday = (birthday: Birthday | null): string =>
  birthday === null
    ? sentence('players.birthdayNotRecorded')
    : formatDayAndMonth(birthday.month, birthday.day);

/** A variant as the notice of a change made elsewhere writes it, with its kind and its mark. */
const writtenVariant = ({ kind, text, isAmbiguous }: NewNameVariant): string =>
  sentence(isAmbiguous ? 'players.ambiguousVariantWritten' : 'players.variantWritten', {
    text,
    kind: valueLabel('NameVariantKind', kind),
  });

/** What a birthday change adds and drops, before it is saved (CL-JOU-16). */
const previewSentence = ({ counts }: BirthdayPreview): string =>
  sentence('players.birthdayChangePreview', {
    added: formatCount(counts.eventsAdded),
    addedCases: formatCount(counts.casesAdded),
    dropped: formatCount(counts.eventsDropped),
    droppedCases: formatCount(counts.casesDropped),
  });

/**
 * The player as he now stands, changed elsewhere since the form showed him (CL-IHM-18). It
 * comes above the fields, so its term "Name variants" is the first on the screen and opens
 * the term's definition (IHM-15); a player with no variant says so (IHM-56).
 */
function CurrentVersion({
  current,
  teams,
}: Readonly<{ current: CurrentIdentity; teams: readonly SelectOption[] }>): ReactNode {
  const team = teams.find((option) => option.value === String(current.teamId ?? NONE));
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={sentence('interface.changedElsewhereMessage')}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      <DefinitionList
        items={[
          { term: sentence('players.name'), details: current.displayName },
          {
            term: <GlossaryTerm term="nameVariants" />,
            key: 'nameVariants',
            details:
              current.variants.length === 0 ? (
                sentence('players.noNameVariant')
              ) : (
                <ul>
                  {current.variants.map((variant) => (
                    <li key={variant.text}>{writtenVariant(variant)}</li>
                  ))}
                </ul>
              ),
          },
          { term: sentence('players.birthday'), details: writtenBirthday(current.birthday) },
          { term: sentence('players.currentTeam'), details: team?.label },
        ]}
      />
    </ChangedElsewhereNotice>
  );
}

/**
 * His name variants, one row each, which the owner adds and removes before he saves (JOU-09).
 * Its heading opens the definition of "Name variants" unless the current version of a change
 * made elsewhere, above it, already does (IHM-15).
 */
function VariantList({
  variants,
  isTermShownAbove,
}: Readonly<{ variants: readonly NewNameVariant[]; isTermShownAbove: boolean }>): ReactNode {
  const [rows, setRows] = useState<readonly VariantRow[]>(() =>
    variants.map((variant, key) => ({ key, variant })),
  );
  const [nextKey, setNextKey] = useState(variants.length);
  const add = () => {
    setRows((current) => [...current, { key: nextKey, variant: NEW_VARIANT }]);
    setNextKey((key) => key + 1);
  };
  return (
    <VariantFields
      rows={rows}
      isTermShownAbove={isTermShownAbove}
      onAdd={add}
      onRemove={(removed) => {
        setRows((current) => current.filter(({ key }) => key !== removed));
      }}
    />
  );
}

/** A save that shares some of his names with other followed players: saved, and flagged with their names (JOU-09). */
function SavedWithSharedNames({
  playerPage,
  sharedNames,
}: Readonly<{ playerPage: PlayerPage; sharedNames: readonly SharedName[] }>): ReactNode {
  return (
    <div className="mt-4 flex flex-col gap-4">
      <SharedNames sharedNames={sharedNames} />
      <div>
        <LinkButton href={playerPage} label={sentence('players.openPlayerPage')} />
      </div>
    </div>
  );
}

/**
 * The form of one visit of the screen, which starts from `identity` and keeps the owner's
 * input from then on. Once it has said that a save was made, it calls `onSavedLeft` when the
 * owner leaves the screen.
 */
function VisitedForm({
  action,
  identity,
  onSavedLeft,
}: IdentityFormProps & Readonly<{ onSavedLeft: () => void }>): ReactNode {
  const [state, dispatch] = useActionState(action, {
    playerId: identity.playerId,
    shown: identity.shown,
  });
  const { saved } = state;
  const leave = useEffectEvent(() => {
    if (saved !== undefined) {
      onSavedLeft();
    }
  });
  // React runs this cleanup when Next.js hides the screen that the owner leaves.
  useLayoutEffect(
    () => () => {
      leave();
    },
    [],
  );
  // The result's region is there before any save, so that screen readers announce it (`Notice`).
  return (
    <div>
      <Notice
        tone="success"
        message={saved === undefined ? undefined : sentence('players.identitySaved')}
      />
      {saved === undefined ? (
        <Form
          action={dispatch}
          errors={state.errors}
          message={state.message}
          errorSummaryTitle={sentence('players.identityNotSaved')}
        >
          {state.current !== undefined && (
            <CurrentVersion current={state.current} teams={identity.teams} />
          )}
          <FormField name={NAME_FIELD} label={sentence('players.name')}>
            <TextInput defaultValue={identity.displayName} autoComplete="off" />
          </FormField>
          <VariantList
            variants={identity.variants}
            isTermShownAbove={state.current !== undefined}
          />
          <FormField
            name={TEAM_FIELD}
            label={sentence('players.currentTeam')}
            hint={sentence('players.currentTeamHint')}
          >
            <Select options={identity.teams} defaultValue={String(identity.shown.teamId ?? NONE)} />
          </FormField>
          <FormField
            name={BIRTHDAY_FIELD}
            label={sentence('players.birthday')}
            hint={sentence('players.birthdayHint')}
          >
            <Select
              options={BIRTHDAY_OPTIONS}
              defaultValue={birthdayValue(identity.shown.birthday)}
            />
          </FormField>
          <Notice
            tone="info"
            message={state.preview === undefined ? undefined : previewSentence(state.preview)}
          />
          <div>
            <OnlineOnlySubmit label={sentence('players.saveIdentity')} />
          </div>
        </Form>
      ) : (
        <SavedWithSharedNames playerPage={identity.playerPage} sharedNames={saved.sharedNames} />
      )}
    </div>
  );
}

/**
 * The identity of a followed player (JOU-12, JOU-09, CL-JOU-16, CL-JOU-20): his name, his
 * name variants with their kind and ambiguous mark, his current team or "Without team", and
 * his day and month of birth, never a year. A birthday change shows first what it adds and
 * drops, and the next submission saves it (CL-JOU-16). A stale save shows the player as he
 * now stands beside the owner's kept input (CL-IHM-18); a save that shares one of his names
 * with another followed player names that player (JOU-09). Offline, the save says why it is
 * unavailable (IHM-58).
 *
 * Next.js hides a screen that the owner leaves and keeps its state, so the form starts afresh
 * from the stored identity at each new visit, which `bfcacheId` names, and once he has left
 * the notice of a save. A refresh of the screen keeps that name, and so the owner's input,
 * whatever changed elsewhere meanwhile (CL-IHM-18). Back and Forward keep an input that he
 * has not saved too, but it is lost when the app was loaded again on another screen in
 * between, as it is when he comes back to the app there.
 */
export function IdentityForm({ action, identity }: IdentityFormProps): ReactNode {
  const { bfcacheId } = useRouter();
  const [savesLeft, setSavesLeft] = useState(0);
  return (
    <VisitedForm
      key={`${bfcacheId}${String(savesLeft)}`}
      action={action}
      identity={identity}
      onSavedLeft={() => {
        setSavesLeft((count) => count + 1);
      }}
    />
  );
}
