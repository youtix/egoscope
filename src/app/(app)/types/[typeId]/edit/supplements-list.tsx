'use client';

import { startTransition, useActionState, useEffect, useRef, useState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { SupplementAcceptAll, SupplementProposals } from '@/lib/screen-parts';
import { Form, GlossaryTerm, Notice, StatusPill, TextLink } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { acceptAllProposedSupplements } from './supplement-accept-all-actions';
import { acceptProposedSupplement } from './supplement-actions';

import type { SupplementLine } from './schema';
import type { AllAcceptanceAnswer, ServedSupplement } from './supplement-accept-all-actions';
import type { AcceptanceState } from './supplement-actions';
import type { SupplementLineOffer } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

/** What an answer says: the supplement created, or what to do of the request to do (CL-BKT-26). */
const ANSWERS = {
  created: sentence('taxonomy.supplementCreated'),
  update: sentence('taxonomy.supplementUpdateHint'),
  wait: sentence('backtests.supplementWaits'),
} as const;

const IDLE: AcceptanceState = { status: 'idle' };

/** From how many supplements to create the control that accepts them all shows (BKT-05). */
const MIN_CREATIONS_FOR_ALL = 2;

/** What the acceptances for all gave since the save, and how the last one ended. */
type AllAcceptances = Readonly<{
  /** What each player was served, by player: a later refusal takes nothing back. */
  served: ReadonlyMap<string, ServedSupplement>;
  /** The players whom the last one left out, their first NBA game coming after today. */
  playersLeft: readonly string[];
  /** Why the last one was refused. */
  refusal: string | undefined;
}>;

const NONE_SERVED: AllAcceptances = { served: new Map(), playersLeft: [], refusal: undefined };

/** The acceptances for all once one more has been answered. */
function withAnswer(previous: AllAcceptances, answer: AllAcceptanceAnswer): AllAcceptances {
  if (answer.status === 'refused') {
    return { served: previous.served, playersLeft: [], refusal: answer.message };
  }
  const served = new Map(previous.served);
  for (const supplement of answer.served) {
    served.set(supplement.playerId, supplement);
  }
  return { served, playersLeft: answer.playersLeft, refusal: undefined };
}

/**
 * The acceptance of one player's supplement, the owner's own act (BKT-05, CL-BKT-25): a
 * form of its own, unavailable offline, which keeps its button after a refusal. Once
 * answered, the button leaves, and what was answered, with the link to the request, takes
 * the focus, so that the keyboard goes on from that line. `onAnswered` tells the list, which
 * then no longer counts the line among those to create.
 */
function Acceptance({
  typeId,
  playerId,
  onAnswered,
}: Readonly<{ typeId: string; playerId: string; onAnswered: () => void }>): ReactNode {
  const [state, dispatch] = useActionState(async () => {
    const next = await acceptProposedSupplement(typeId, playerId);
    if (next.status === 'answered') {
      // In the transition of the form, so that the line and the list change together.
      startTransition(onAnswered);
    }
    return next;
  }, IDLE);
  const answerRef = useRef<HTMLDivElement>(null);
  const isAnswered = state.status === 'answered';
  useEffect(() => {
    if (isAnswered) {
      answerRef.current?.focus();
    }
  }, [isAnswered]);
  return (
    <>
      <div ref={answerRef} tabIndex={-1} className="flex flex-col gap-2">
        <Notice
          tone={isAnswered && state.action === 'created' ? 'success' : 'info'}
          message={isAnswered ? ANSWERS[state.action] : undefined}
        />
        {isAnswered && (
          <p>
            <TextLink href={state.request.href} label={state.request.reference} />
          </p>
        )}
      </div>
      {!isAnswered && (
        <Form
          action={dispatch}
          message={state.status === 'refused' ? state.message : undefined}
          errorSummaryTitle={sentence('backtests.supplementNotAccepted')}
        >
          <OnlineOnlySubmit label={sentence('backtests.acceptSupplement')} />
        </Form>
      )}
    </>
  );
}

/**
 * What a line offers: the request that an acceptance for all `served` that player, or what the
 * save found, `accept` for a creation, or the request to do with what to do of it (CL-IHM-31).
 */
function offerOf(
  { offer }: SupplementLine,
  served: ServedSupplement | undefined,
  accept: ReactNode,
): SupplementLineOffer {
  if (served !== undefined) {
    const action = served.action === 'update' ? 'update' : 'wait';
    return { action, request: served.request, text: ANSWERS[action] };
  }
  return offer.action === 'create'
    ? { action: 'create', accept }
    : { ...offer, text: ANSWERS[offer.action] };
}

/**
 * The control that accepts every supplement at once (BKT-05, CL-BKT-25), while at least two
 * lines, those of the players `toCreate`, still offer a creation. The lines are those of the
 * save, never read again, so it says that players are left for their first NBA game
 * (CL-BKT-10) only when the last acceptance names every one of them.
 */
function AcceptAll({
  accept,
  acceptances,
  toCreate,
}: Readonly<{
  accept: () => void;
  acceptances: AllAcceptances;
  toCreate: readonly string[];
}>): ReactNode {
  if (toCreate.length < MIN_CREATIONS_FOR_ALL) {
    return null;
  }
  return (
    <SupplementAcceptAll
      action={accept}
      submit={(label) => <OnlineOnlySubmit label={label} />}
      refusal={acceptances.refusal}
      arePlayersLeft={toCreate.every((playerId) => acceptances.playersLeft.includes(playerId))}
    />
  );
}

/**
 * The supplements that a broadening of the type `typeId` proposes, one line per player, with
 * the warning on the coverage of that player (TAX-24, BKT-05, SEN-46, CA-TAX-13, IHM-15);
 * nothing without a line. Above them, the control that accepts them all: each line served
 * then shows its request, except one accepted from its own button, which keeps its answer.
 */
export function SupplementsList({
  typeId,
  lines,
}: Readonly<{ typeId: string; lines: readonly SupplementLine[] }>): ReactNode {
  // The players whose line was accepted from its own button.
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const [acceptances, acceptAll] = useActionState(
    async (previous: AllAcceptances) =>
      withAnswer(previous, await acceptAllProposedSupplements(typeId)),
    NONE_SERVED,
  );
  if (lines.length === 0) {
    return null;
  }
  const shown = lines.map((line) => {
    const { playerId } = line;
    const isAnswered = answered.includes(playerId);
    const served = isAnswered ? undefined : acceptances.served.get(playerId);
    const onAnswered = () => {
      setAnswered((previous) => [...previous, playerId]);
    };
    const accept = <Acceptance typeId={typeId} playerId={playerId} onAnswered={onAnswered} />;
    return { line, isAnswered, offer: offerOf(line, served, accept) };
  });
  const toCreate = shown
    .filter(({ isAnswered, offer }) => offer.action === 'create' && !isAnswered)
    .map(({ line }) => line.playerId);
  return (
    <SupplementProposals
      heading={
        <GlossaryTerm
          term="supplementaryRequest"
          label={sentence('taxonomy.supplementaryRequests')}
        />
      }
      intro={sentence('taxonomy.broadeningSupplementsIntro')}
      acceptAll={<AcceptAll accept={acceptAll} acceptances={acceptances} toCreate={toCreate} />}
      empty={null}
      lines={shown.map(({ line, offer }) => ({
        playerId: line.playerId,
        player: line.player,
        playerPage: line.playerPage,
        offer,
        note: line.warning !== null && (
          <div>
            <StatusPill label={valueLabel('CoverageWarningKind', line.warning)} tone="warning" />
          </div>
        ),
      }))}
    />
  );
}
