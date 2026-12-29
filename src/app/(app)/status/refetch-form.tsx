'use client';

import { useActionState, useMemo } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Form, FormField, Notice, RadioGroup, Select } from '@/lib/ui';
import { definition, sentence } from '@/lib/wording';

import { GAME_FIELD, PLAYER_FIELD, SCOPE_FIELD, SEASON_FIELD } from './refetch-fields';

import type { Scope } from './refetch-fields';
import type { ActionState } from '@/lib/result';
import type { FieldErrors, SelectOption } from '@/lib/ui';
import type { DefinedTerm } from '@/lib/wording';
import type { ReactNode } from 'react';

/** The Server Action of the refetch, as `useActionState` calls it. */
export type RefetchAction = (previous: ActionState, formData: FormData) => Promise<ActionState>;

/** What the owner can refetch, each choice with its value and its words. */
export type RefetchOptions = Readonly<{
  /** The recent games, the latest first. */
  games: readonly SelectOption[];
  /** The seasons, the latest first. */
  seasons: readonly SelectOption[];
  /** The players, by name. */
  players: readonly SelectOption[];
}>;

export type RefetchFormProps = RefetchOptions & Readonly<{ action: RefetchAction }>;

type ScopeOption = Readonly<{ value: Scope; label: string }>;

type ChoiceFieldProps = Readonly<{
  name: string;
  label: string;
  term?: DefinedTerm;
  /** The words that ask for a choice, while none is made. */
  unchosen: string;
  options: readonly SelectOption[];
}>;

const IDLE: ActionState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};

/** The error of each field that the last attempt refused, as the form shows it. */
function fieldErrorsOf(state: ActionState): FieldErrors {
  return state.status === 'failed'
    ? Object.fromEntries(
        Object.entries(state.fieldErrors).map(([name, messages]) => [
          name,
          (messages ?? []).join(' '),
        ]),
      )
    : NO_ERRORS;
}

/** The scopes that have a choice to offer. */
function scopeOptions({ games, seasons, players }: RefetchOptions): readonly ScopeOption[] {
  const game: ScopeOption = {
    value: 'game',
    label: sentence('crossCutting.statusRefetchOneGame'),
  };
  const season: ScopeOption = { value: 'season', label: sentence('statistics.refetchSeason') };
  const history: ScopeOption = {
    value: 'history',
    label: sentence('crossCutting.statusRefetchOneHistory'),
  };
  return [
    ...(games.length > 0 ? [game] : []),
    ...(seasons.length > 0 ? [season] : []),
    ...(players.length > 0 ? [history] : []),
  ];
}

/** The list of one scope, which starts without a choice, so that no long read is asked by accident; none without options. */
function ChoiceField({ name, label, term, unchosen, options }: ChoiceFieldProps): ReactNode {
  return (
    options.length > 0 && (
      <FormField name={name} label={label} term={term}>
        <Select options={[{ value: '', label: unchosen }, ...options]} />
      </FormField>
    )
  );
}

/**
 * The refetch form of the status screen (STA-44, IHM-58, IHM-70): a radio group chooses one
 * recent game, one season or one player's whole history, each picked in a list of its own.
 * The form has no state of its own: every list shows, and the action reads that of the scope.
 * Its submit needs the server and says so offline.
 */
export function RefetchForm({ action, ...options }: RefetchFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, IDLE);
  const errors = useMemo(() => fieldErrorsOf(state), [state]);
  const scopes = scopeOptions(options);
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={
        state.status === 'failed' && Object.keys(errors).length === 0 ? state.message : undefined
      }
      errorSummaryTitle={sentence('statistics.refetchNotRequested')}
    >
      <Notice tone="success" message={state.status === 'succeeded' ? state.message : undefined} />
      <RadioGroup
        name={SCOPE_FIELD}
        legend={sentence('statistics.refetchWhat')}
        hint={sentence('crossCutting.statusRefetchHint')}
        options={scopes}
        {...(scopes[0] !== undefined && { defaultValue: scopes[0].value })}
      />
      <ChoiceField
        name={GAME_FIELD}
        label={sentence('statistics.refetchGameField')}
        unchosen={sentence('crossCutting.statusRefetchNoGame')}
        options={options.games}
      />
      <ChoiceField
        name={SEASON_FIELD}
        label={sentence('sensitivity.season')}
        unchosen={sentence('crossCutting.statusRefetchNoSeason')}
        options={options.seasons}
      />
      <ChoiceField
        name={PLAYER_FIELD}
        label={definition('followedPlayer').label}
        term="followedPlayer"
        unchosen={sentence('crossCutting.statusRefetchNoPlayer')}
        options={options.players}
      />
      <OnlineOnlySubmit label={sentence('statistics.refetchSubmit')} />
    </Form>
  );
}
