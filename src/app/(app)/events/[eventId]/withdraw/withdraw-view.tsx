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
  ConfirmDialog,
  DefinitionList,
  Form,
  GlossaryTerm,
  LinkButton,
  Notice,
  TextLink,
} from '@/lib/ui';
import { definition, formatCount, sentence } from '@/lib/wording';

import type { WithdrawalState } from './schema';
import type { DefinitionItem } from '@/lib/ui';
import type { PreviewLine, WithdrawalPreview } from '@/lib/withdrawal';
import type { Route } from 'next';
import type { ReactNode } from 'react';

/** The attempts at the withdrawal, which the screen keeps above the block that reads the event. */
type Attempts = Readonly<{ state: WithdrawalState; withdraw: () => void }>;

const IDLE: WithdrawalState = { status: 'idle' };
const AttemptsContext = createContext<Attempts | null>(null);

export type WithdrawViewProps = Readonly<{
  /** The Server Action that withdraws the event of the page, already bound to it. */
  action: () => Promise<WithdrawalState>;
  /** The block that reads the event and asks for the confirmation, in its `Suspense`. */
  children: ReactNode;
}>;

/**
 * The withdrawal screen around the block that reads the event (IHM-68): it shows the block
 * until the event is withdrawn, then the result in its place, which names nothing and leads
 * to the player's page. The state lives here, above the block, so that the result outlives
 * a refresh of the route, on which the block of an event that is gone would show the generic
 * page; it is in memory only, never stored (CL-TEL-09). What became of the Telegram messages
 * is gone when the owner leaves the screen, which Next.js keeps hidden for Back: only the
 * notice and the link are there on the way back. A withdrawal confirmed twice keeps its first
 * result. The result takes the focus, since the button that held it left with the
 * block: the keyboard goes on from there rather than from the top of the page (CL-IHM-08).
 */
export function WithdrawView({ action, children }: WithdrawViewProps): ReactNode {
  const [state, withdraw] = useActionState(
    async (previous: WithdrawalState) => (previous.status === 'withdrawn' ? previous : action()),
    IDLE,
  );
  const attempts = useMemo(() => ({ state, withdraw }), [state, withdraw]);
  const isWithdrawn = state.status === 'withdrawn';
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isWithdrawn) {
      resultRef.current?.focus();
    }
  }, [isWithdrawn]);
  const [isOutcomeGone, setIsOutcomeGone] = useState(false);
  const leave = useEffectEvent(() => {
    if (isWithdrawn) {
      setIsOutcomeGone(true);
    }
  });
  // React runs this cleanup when Next.js hides the screen that the owner leaves.
  useLayoutEffect(
    () => () => {
      leave();
    },
    [],
  );
  return (
    <AttemptsContext value={attempts}>
      <div ref={resultRef} tabIndex={-1}>
        <Notice
          tone="success"
          message={isWithdrawn ? sentence('sensitiveData.withdrawalDone') : undefined}
        />
      </div>
      {isWithdrawn ? (
        <div className="flex flex-col items-start gap-6">
          {!isOutcomeGone && <TelegramOutcome outcome={state.outcome} zone={state.zone} />}
          <LinkButton href={state.playerPath} label={sentence('sensitiveData.openPlayerPage')} />
        </div>
      ) : (
        children
      )}
    </AttemptsContext>
  );
}

export type EventWithdrawalProps = Readonly<{
  event: Pick<WithdrawalPreview, 'description' | 'origin'>;
  /** The case that holds the event, with its address, or null when it is in none. */
  heldCase: Readonly<{ isRebuilt: boolean; path: Route<`/cases/${string}`> }> | null;
  /** The name of the player whose import draft will be discarded, or null without one. */
  importDraftOf: string | null;
  /** The fingerprint horizon, "56 days", and the day it ends for a withdrawal made now, both written. */
  horizon: Readonly<{ length: string; end: string }>;
  /** What each Lot 2 area reaches, none while Lot 2 is not active (CL-DSN-23). */
  lines: readonly PreviewLine[];
}>;

/**
 * What disappears with the event (DSN-27, DSN-28): a calendar-derived event has no source
 * and no import, and no correction but those of its context (CL-DSN-20); only an import
 * brings a historical event; an event in no case has no case line. In Lot 2, the alert sheets
 * and the articles that it reaches.
 */
function whatDisappears({
  event,
  heldCase,
  lines,
}: EventWithdrawalProps): readonly DefinitionItem[] {
  const isDerived = event.origin === 'calendar';
  return [
    { term: <GlossaryTerm term="event" />, key: 'event', details: event.description },
    ...(isDerived
      ? []
      : [
          {
            term: sentence('sensitivity.sources'),
            details: sentence('sensitiveData.sourcesErased'),
          },
        ]),
    { term: sentence('sensitiveData.context'), details: sentence('sensitiveData.contextErased') },
    ...(heldCase === null
      ? []
      : [
          {
            term: <GlossaryTerm term="case" />,
            key: 'case',
            details: heldCase.isRebuilt
              ? sentence('sensitiveData.caseRebuilt')
              : sentence('sensitiveData.caseErased'),
          },
        ]),
    ...erasedItems(lines),
    {
      term: sentence('interface.correctionHistory'),
      details: isDerived
        ? sentence('sensitiveData.contextCorrectionsErased')
        : sentence('sensitiveData.correctionsErased'),
    },
    ...(event.origin === 'historical'
      ? [
          {
            term: sentence('backtests.importHistory'),
            details: sentence('sensitiveData.importMentionsErased'),
          },
        ]
      : []),
  ];
}

/** The limits of the withdrawal, in the order of CL-DSN-19, those that concern the event. */
function Limits({
  event,
  heldCase,
  importDraftOf,
  horizon,
  lines,
}: Readonly<EventWithdrawalProps>): ReactNode {
  const messageCount = sentMessageCount(lines);
  return (
    <ul className="flex list-disc flex-col gap-2 pl-5">
      {messageCount > 0 && (
        <li>{sentence('sensitiveData.limitMessages', { n: formatCount(messageCount) })}</li>
      )}
      <li>{sentence('sensitiveData.limitBackups', { horizon: horizon.length })}</li>
      <li>{sentence('sensitiveData.limitExports')}</li>
      <li>{sentence('sensitiveData.limitDevices')}</li>
      {importDraftOf !== null && (
        <li>
          {sentence('sensitiveData.importDraftDiscarded', { player: importDraftOf })}{' '}
          {sentence('sensitiveData.limitDraftCopy')}
        </li>
      )}
      <li>{sentence('sensitiveData.limitReturn', { horizonEnd: horizon.end })}</li>
      {event.origin === 'calendar' && (
        <li>
          {sentence('sensitiveData.limitCalendarDerived', { horizon: horizon.length })}{' '}
          {heldCase !== null && (
            <TextLink href={heldCase.path} label={sentence('alerts.openCase')} />
          )}
        </li>
      )}
    </ul>
  );
}

/**
 * The confirmation of the withdrawal, asked twice since nothing undoes it, which says that
 * the player's import draft will be discarded (DSN-28, IHM-68, CL-DSN-22). Offline it is
 * unavailable and says why (IHM-57, IHM-58); an attempt that withdrew nothing says why.
 */
function Confirmation({
  importDraftOf,
}: Readonly<Pick<EventWithdrawalProps, 'importDraftOf'>>): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  const attempts = use(AttemptsContext);
  if (attempts === null) {
    throw new Error('EventWithdrawal renders only inside a WithdrawView, which keeps its result.');
  }
  const { state, withdraw } = attempts;
  return (
    <Form
      action={withdraw}
      message={state.status === 'failed' ? state.message : undefined}
      errorSummaryTitle={sentence('sensitiveData.eventNotWithdrawn')}
    >
      <ConfirmDialog
        variant="danger"
        triggerLabel={definition('eventWithdrawal').label}
        title={sentence('sensitiveData.withdrawalTitle')}
        description={sentence('sensitiveData.withdrawalDescription')}
        confirmLabel={sentence('sensitiveData.withdrawalContinue')}
        cancelLabel={sentence('imports.keepEvent')}
        secondStep={{
          title: sentence('sensitiveData.withdrawalSecondTitle'),
          description: sentence('sensitiveData.withdrawalSecondDescription'),
          confirmLabel: sentence('sensitiveData.withdrawalForGood'),
        }}
        {...(isOffline ? { disabledReason: sentence('interface.unavailableOffline') } : {})}
      >
        {importDraftOf !== null && (
          <p>{sentence('sensitiveData.importDraftDiscarded', { player: importDraftOf })}</p>
        )}
      </ConfirmDialog>
    </Form>
  );
}

/**
 * What the owner reads before he withdraws an event, then his confirmation (DSN-28, IHM-68,
 * CL-DSN-19): a withdrawal is a permanent erasure, neither a dismissal nor a deletion, that
 * answers a sensitivity reason and never the game that followed; what disappears; the
 * limits that concern this event. Renders only inside a `WithdrawView`.
 */
export function EventWithdrawal(props: EventWithdrawalProps): ReactNode {
  return (
    <>
      <div className="flex flex-col gap-2">
        <p>{sentence('sensitiveData.withdrawalExplained')}</p>
        <p>{sentence('sensitiveData.withdrawalReminder')}</p>
      </div>
      <Card title={sentence('sensitiveData.whatDisappears')}>
        <DefinitionList items={whatDisappears(props)} />
      </Card>
      <Card title={sentence('sensitiveData.withdrawalLimits')}>
        <Limits {...props} />
      </Card>
      <Confirmation importDraftOf={props.importDraftOf} />
    </>
  );
}
