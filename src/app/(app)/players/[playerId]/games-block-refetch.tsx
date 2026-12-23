'use client';

import { useActionState, useMemo } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Form, FormField, Notice, RadioGroup, Select } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { GAME_FIELD, SCOPE_FIELD, SEASON_FIELD } from './games-block-fields';

import type { RefetchState } from './games-block-actions';
import type { Scope } from './games-block-fields';
import type { FieldErrors, SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The refetch action of the games block, bound to the player. */
export type RefetchAction = (previous: RefetchState, formData: FormData) => Promise<RefetchState>;

export type RefetchFormProps = Readonly<{
  action: RefetchAction;
  /** His seasons, each with its label, the latest first. */
  seasons: readonly SelectOption[];
  /** The final games of the season that his indicators name, each written with its tip-off, the latest first. */
  games: readonly SelectOption[];
}>;

const IDLE: RefetchState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};
const HISTORY: Scope = 'history';

/** The error of each field that the last attempt refused, as the form shows it. */
function fieldErrorsOf(state: RefetchState): FieldErrors {
  return state.status === 'failed'
    ? Object.fromEntries(
        Object.entries(state.fieldErrors).map(([name, messages]) => [
          name,
          (messages ?? []).join(' '),
        ]),
      )
    : NO_ERRORS;
}

/** The choices of what to refetch: the whole history, then a season and a game when he has one. */
function scopeOptions({ seasons, games }: RefetchFormProps): readonly SelectOption[] {
  return [
    { value: HISTORY, label: sentence('statistics.refetchHistory') },
    ...(seasons.length > 0
      ? [{ value: 'season', label: sentence('statistics.refetchSeason') }]
      : []),
    ...(games.length > 0 ? [{ value: 'game', label: sentence('statistics.refetchGame') }] : []),
  ];
}

/**
 * The refetch of the games block (STA-44, CL-STA-33, IHM-58): one form whose radio group
 * chooses his whole history, one of his seasons or one game of the season that the block
 * shows, each choice in a list of its own, with no state of its own; its submit needs the
 * server and says so offline.
 */
export function RefetchForm(props: RefetchFormProps): ReactNode {
  const [state, dispatch] = useActionState(props.action, IDLE);
  const errors = useMemo(() => fieldErrorsOf(state), [state]);
  const { seasons, games } = props;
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
        hint={sentence('statistics.refetchHint')}
        options={scopeOptions(props)}
        defaultValue={HISTORY}
      />
      {seasons.length > 0 && (
        <FormField name={SEASON_FIELD} label={sentence('sensitivity.season')}>
          <Select options={seasons} />
        </FormField>
      )}
      {games.length > 0 && (
        <FormField name={GAME_FIELD} label={sentence('statistics.refetchGameField')}>
          <Select options={games} />
        </FormField>
      )}
      <OnlineOnlySubmit label={sentence('statistics.refetchSubmit')} />
    </Form>
  );
}
