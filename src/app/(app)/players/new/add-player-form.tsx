'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useRef, useState } from 'react';

import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import { NEW_VARIANT, SharedNames, VariantFields } from '@/lib/screen-parts';
import { Button, Form, FormField, LinkButton, Select, TextInput } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { CandidateList } from './candidate-list';
import { IDENTITY_FIELD, NAME_FIELD, NO_TEAM, NOTHING_SHOWN, TEAM_FIELD } from './schema';

import type { CandidateSearch } from './candidate-list';
import type { AddPlayerState } from './schema';
import type { TeamName } from '@/lib/games';
import type { VariantRow } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

/** A Server Action of the form: the search for the candidates, or the save. */
export type AddPlayerAction = (
  previous: AddPlayerState,
  formData: FormData,
) => Promise<AddPlayerState>;

export type AddPlayerFormProps = Readonly<{
  /** Searches the stored directory, and writes nothing. */
  findCandidates: AddPlayerAction;
  /** Adds the player. */
  addPlayer: AddPlayerAction;
  /** The current teams, none before the first read of the stats source. */
  teams: readonly TeamName[];
  /** Whether the installation's read has finished, so that a search can find candidates (CL-STA-29). */
  isDirectoryRead: boolean;
}>;

/** The name variants, one row each, which the owner adds and removes before the save (JOU-09). */
function VariantList(): ReactNode {
  const [rows, setRows] = useState<readonly VariantRow[]>([]);
  const [nextKey, setNextKey] = useState(0);
  return (
    <VariantFields
      rows={rows}
      isTermShownAbove={false}
      onAdd={() => {
        setRows((current) => [...current, { key: nextKey, variant: NEW_VARIANT }]);
        setNextKey((key) => key + 1);
      }}
      onRemove={(removed) => {
        setRows((current) => current.filter(({ key }) => key !== removed));
      }}
    />
  );
}

/** The current team, required (CL-JOU-20): while no season is stored, the hint says why there is none to choose. */
function TeamField({ teams }: Readonly<{ teams: readonly TeamName[] }>): ReactNode {
  return (
    <FormField
      name={TEAM_FIELD}
      label={sentence('players.currentTeam')}
      requiredMark={sentence('interface.requiredMark')}
      {...(teams.length === 0 && { hint: sentence('players.teamsLoading') })}
    >
      <Select
        options={[
          { value: NO_TEAM, label: sentence('players.chooseTeam') },
          ...teams.map((team) => ({
            value: String(team.teamId),
            label: sentence('interface.teamName', team),
          })),
        ]}
        defaultValue={NO_TEAM}
      />
    </FormField>
  );
}

/** "Find the candidates", which says why it is unavailable offline (IHM-58). */
function SearchButton(): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Button
      type="submit"
      label={sentence('players.findCandidates')}
      {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
    />
  );
}

/** The search to show: before any, that the directory is loading when it is not read (CL-STA-29). */
const shownSearch = (search: CandidateSearch, isDirectoryRead: boolean): CandidateSearch =>
  !isDirectoryRead && search.status === 'not_searched' ? { status: 'loading' } : search;

/** The form of one visit of the screen, which keeps the owner's input after every answer. */
function VisitedForm({
  findCandidates,
  addPlayer,
  teams,
  isDirectoryRead,
}: AddPlayerFormProps): ReactNode {
  // The form data do not say which button sent them: the save button says it here. A press made
  // before the page's code has loaded says nothing, since React sends its form data later without
  // the click: it searches, which writes nothing.
  const isSaveAskedRef = useRef(false);
  const [state, dispatch] = useActionState<AddPlayerState, FormData>(async (previous, formData) => {
    const action = isSaveAskedRef.current ? addPlayer : findCandidates;
    isSaveAskedRef.current = false;
    return action(previous, formData);
  }, NOTHING_SHOWN);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('players.playerNotAdded')}
    >
      {state.followedPage !== undefined && (
        <div>
          <LinkButton href={state.followedPage} label={sentence('players.openPlayerPage')} />
        </div>
      )}
      <FormField
        name={NAME_FIELD}
        label={sentence('players.name')}
        requiredMark={sentence('interface.requiredMark')}
      >
        <TextInput autoComplete="off" />
      </FormField>
      <VariantList />
      <TeamField teams={teams} />
      <div>
        <SearchButton />
      </div>
      <CandidateList name={IDENTITY_FIELD} search={shownSearch(state.search, isDirectoryRead)} />
      <SharedNames sharedNames={state.sharedNames} />
      <div>
        <OnlineOnlySubmit
          label={sentence('players.saveNewPlayer')}
          onClick={() => {
            isSaveAskedRef.current = true;
          }}
        />
      </div>
    </Form>
  );
}

/**
 * The form that adds a player (IHM-66, JOU-08 to JOU-10): the name, the name variants, the
 * current team, the candidates of the stats source, searched when the owner asks and never at
 * a keystroke, the names shared with other followed players, then the save. The search comes
 * before the save, so that Enter searches and never saves; only a press on the save button of
 * the loaded page saves. Every answer keeps what was typed and chosen. Offline, both buttons
 * say why they are unavailable (IHM-58).
 *
 * Next.js keeps a screen that the owner leaves with its state, so the form starts afresh at
 * each new visit, which `bfcacheId` names.
 */
export function AddPlayerForm(props: AddPlayerFormProps): ReactNode {
  const { bfcacheId } = useRouter();
  return <VisitedForm key={bfcacheId} {...props} />;
}
