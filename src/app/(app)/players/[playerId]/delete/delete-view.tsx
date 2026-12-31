'use client';

import {
  createContext,
  use,
  useActionState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { useOnlineStatus } from '@/lib/offline';
import { erasedItems, sentMessageCount, TelegramOutcome } from '@/lib/screen-parts';
import {
  Card,
  ChangedElsewhereNotice,
  ConfirmDialog,
  DefinitionList,
  Form,
  GlossaryTerm,
  LinkButton,
  Notice,
} from '@/lib/ui';
import { formatCount, label, sentence } from '@/lib/wording';

import type { PlayerDeletionState } from './schema';
import type { PlayerStatus } from '@/lib/players';
import type { PreviewLine } from '@/lib/withdrawal';
import type { Route } from 'next';
import type { ReactNode } from 'react';

/** The attempts at the deletion, which the screen keeps above the block that reads the player. */
type Attempts = Readonly<{
  state: PlayerDeletionState;
  /** Sends the version that the screen shows (CL-IHM-18). */
  deleteData: (shownVersion: number) => void;
}>;

const IDLE: PlayerDeletionState = { status: 'idle' };
const AttemptsContext = createContext<Attempts | null>(null);

type PlayerPath = Route<`/players/${string}`>;

export type DeleteViewProps = Readonly<{
  /** The Server Action that deletes the data of the page's player, already bound to them. */
  action: (expectedVersion: number) => Promise<PlayerDeletionState>;
  /** The addresses of the player's page and of the player list. */
  addresses: Readonly<{ player: PlayerPath; players: Route }>;
  /** The block that reads the player and asks for the confirmation, in its `Suspense`. */
  children: ReactNode;
}>;

export type PlayerNotWithdrawnProps = Readonly<{
  playerStatus: PlayerStatus;
  /** The address of the player's page, where the button "Withdraw" is. */
  playerPath: PlayerPath;
}>;

/**
 * The refusal to delete the data of an active or paused player (CA-JOU-15): their status, the
 * invitation to withdraw them first, and the link to their page, with no confirmation.
 */
export function PlayerNotWithdrawn({
  playerStatus,
  playerPath,
}: PlayerNotWithdrawnProps): ReactNode {
  return (
    <div className="flex flex-col items-start gap-6">
      <p>
        {sentence('sensitiveData.deletionNeedsWithdrawal', {
          status: label('PlayerStatus', playerStatus),
        })}
      </p>
      <LinkButton href={playerPath} label={sentence('sensitiveData.openPlayerPage')} />
    </div>
  );
}

/** What the notice says once an answer has replaced the block: the result, or a player gone meanwhile. */
function noticeOf(state: PlayerDeletionState): string | undefined {
  if (state.status === 'deleted') {
    return sentence('sensitiveData.deletionDone');
  }
  return state.status === 'gone' ? sentence('interface.itemNoLongerExists') : undefined;
}

/** One visit of the screen, which calls `onAnswerLeft` when the owner leaves it after an answer. */
function VisitedView({
  action,
  addresses,
  children,
  onAnswerLeft,
}: DeleteViewProps & Readonly<{ onAnswerLeft: () => void }>): ReactNode {
  const [state, deleteData] = useActionState(
    async (previous: PlayerDeletionState, shownVersion: number) =>
      previous.status === 'deleted' ? previous : action(shownVersion),
    IDLE,
  );
  const attempts = useMemo(() => ({ state, deleteData }), [state, deleteData]);
  const isOver = state.status === 'deleted' || state.status === 'gone';
  const isReplaced = isOver || state.status === 'not_withdrawn';
  const answerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isReplaced) {
      answerRef.current?.focus();
    }
  }, [isReplaced]);
  const leave = useEffectEvent(() => {
    if (state.status !== 'idle') {
      onAnswerLeft();
    }
  });
  // React runs this cleanup when Next.js hides the screen that the owner leaves.
  useLayoutEffect(
    () => () => {
      leave();
    },
    [],
  );
  // The notice's region is there before any answer, so that screen readers announce it (`Notice`).
  return (
    <AttemptsContext value={attempts}>
      <div ref={answerRef} tabIndex={-1}>
        <Notice tone={state.status === 'gone' ? 'warning' : 'success'} message={noticeOf(state)} />
        {state.status === 'not_withdrawn' && (
          <PlayerNotWithdrawn playerStatus={state.playerStatus} playerPath={addresses.player} />
        )}
      </div>
      {isOver && (
        <div className="flex flex-col items-start gap-6">
          {state.status === 'deleted' && (
            <TelegramOutcome outcome={state.outcome} zone={state.zone} />
          )}
          <LinkButton href={addresses.players} label={sentence('sensitiveData.openPlayerList')} />
        </div>
      )}
      {!isReplaced && children}
    </AttemptsContext>
  );
}

/**
 * The screen that deletes a player's data, around the block that reads the player (JOU-24): it
 * shows the block until an answer replaces it. The result names nobody and leads to the player
 * list, as does a player gone meanwhile (CL-IHM-19); a player who is not withdrawn is refused
 * (CA-JOU-15). The state lives here, above the block, so that the result outlives a refresh of
 * the route, on which the block of a deleted player would show the generic page; it is in
 * memory only, and gone when the owner leaves the screen, which Next.js keeps hidden for Back
 * (CL-TEL-09). A deletion confirmed twice keeps its first result. What replaces the block takes
 * the focus, since the button that held it left with the block (CL-IHM-08).
 */
export function DeleteView(props: DeleteViewProps): ReactNode {
  const [visit, setVisit] = useState(0);
  return <VisitedView key={visit} {...props} onAnswerLeft={() => setVisit(visit + 1)} />;
}

export type PlayerDeletionProps = Readonly<{
  /** The player's display name. */
  name: string;
  /** The `row_version` of the player that the block shows (CL-IHM-18). */
  version: number;
  /** How many events, cases and backtest requests disappear with the player. */
  counts: Readonly<{ events: number; cases: number; requests: number }>;
  /** The longest time a backup keeps the data, written: "56 days". */
  horizon: string;
  /** What each Lot 2 area reaches, none while Lot 2 is not active (CL-DSN-23). */
  lines: readonly PreviewLine[];
}>;

/**
 * What disappears with the player: their name, how many events, cases and requests (JOU-24),
 * then, in Lot 2, the alert sheets and the articles that the deletion reaches.
 */
function WhatDisappears({
  name,
  counts,
  lines,
}: Readonly<Pick<PlayerDeletionProps, 'name' | 'counts' | 'lines'>>): ReactNode {
  return (
    <DefinitionList
      items={[
        { term: sentence('players.name'), details: name },
        {
          term: <GlossaryTerm term="event" />,
          key: 'event',
          details: sentence('sensitiveData.deletionEvents', { k: formatCount(counts.events) }),
        },
        {
          term: <GlossaryTerm term="case" />,
          key: 'case',
          details: sentence('sensitiveData.deletionCases', { k: formatCount(counts.cases) }),
        },
        {
          term: <GlossaryTerm term="backtestRequest" />,
          key: 'backtestRequest',
          details: sentence('sensitiveData.deletionRequests', { k: formatCount(counts.requests) }),
        },
        ...erasedItems(lines),
      ]}
    />
  );
}

/**
 * The confirmation of the deletion, asked twice since nothing undoes it (JOU-24). Offline it is
 * unavailable and says why (IHM-58). It sends the version that the screen shows: the block's,
 * then the one that the answer to a stale submission brought, with the player as they now stand
 * (CL-IHM-18). An attempt that deleted nothing says why.
 */
function Confirmation({ version }: Readonly<{ version: number }>): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  const attempts = use(AttemptsContext);
  if (attempts === null) {
    throw new Error('PlayerDeletion renders only inside a DeleteView, which keeps its result.');
  }
  const { state, deleteData } = attempts;
  const current = state.status === 'changed_elsewhere' ? state.current : null;
  return (
    <Form
      action={() => deleteData(current?.rowVersion ?? version)}
      message={state.status === 'failed' ? state.message : undefined}
      errorSummaryTitle={sentence('sensitiveData.dataNotDeleted')}
    >
      {state.status === 'changed_elsewhere' && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={state.message}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList
            items={[
              { term: sentence('players.name'), details: state.current.displayName },
              {
                term: sentence('players.status'),
                details: label('PlayerStatus', state.current.status),
              },
            ]}
          />
        </ChangedElsewhereNotice>
      )}
      <ConfirmDialog
        variant="danger"
        triggerLabel={sentence('interface.deletePlayerData')}
        title={sentence('sensitiveData.deletionTitle')}
        description={sentence('sensitiveData.deletionDescription')}
        confirmLabel={sentence('sensitiveData.deletionContinue')}
        cancelLabel={sentence('sensitiveData.deletionKeep')}
        secondStep={{
          title: sentence('sensitiveData.deletionSecondTitle'),
          description: sentence('sensitiveData.deletionSecondDescription'),
          confirmLabel: sentence('sensitiveData.deletionForGood'),
        }}
        {...(isOffline ? { disabledReason: sentence('interface.unavailableOffline') } : {})}
      />
    </Form>
  );
}

/**
 * What the owner reads before they delete the data of a withdrawn player, then their
 * confirmation (JOU-24, CL-JOU-06): what a deletion is, what disappears, and the limits of the
 * deletion. Renders only inside a `DeleteView`.
 */
export function PlayerDeletion({
  name,
  version,
  counts,
  horizon,
  lines,
}: PlayerDeletionProps): ReactNode {
  const messageCount = sentMessageCount(lines);
  return (
    <>
      <p>{sentence('sensitiveData.deletionExplained')}</p>
      <Card title={sentence('sensitiveData.whatDisappears')}>
        <WhatDisappears name={name} counts={counts} lines={lines} />
      </Card>
      <Card title={sentence('sensitiveData.deletionLimits')}>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          {messageCount > 0 && (
            <li>
              {sentence('sensitiveData.deletionLimitMessages', { n: formatCount(messageCount) })}
            </li>
          )}
          <li>{sentence('sensitiveData.deletionLimitBackups', { horizon })}</li>
          <li>{sentence('sensitiveData.deletionLimitExports')}</li>
          <li>{sentence('sensitiveData.deletionLimitFinal')}</li>
        </ul>
      </Card>
      <Confirmation version={version} />
    </>
  );
}
