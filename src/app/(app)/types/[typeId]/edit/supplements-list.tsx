'use client';

import { useActionState, useEffect, useRef } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { SupplementProposals } from '@/lib/screen-parts';
import { Form, GlossaryTerm, Notice, StatusPill, TextLink } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { acceptProposedSupplement } from './supplement-actions';

import type { SupplementLine } from './schema';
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

/**
 * The acceptance of one player's supplement, the owner's own act (BKT-05, CL-BKT-25): a
 * form of its own, unavailable offline, which keeps its button after a refusal. Once
 * answered, the button leaves, and what was answered, with the link to the request, takes
 * the focus, so that the keyboard goes on from that line.
 */
function Acceptance({
  typeId,
  playerId,
}: Readonly<{ typeId: string; playerId: string }>): ReactNode {
  const [state, dispatch] = useActionState(
    async () => acceptProposedSupplement(typeId, playerId),
    IDLE,
  );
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

/** What a line offers: the acceptance, or the request to do with what to do of it (CL-IHM-31). */
function offerOf(typeId: string, { playerId, offer }: SupplementLine): SupplementLineOffer {
  return offer.action === 'create'
    ? { action: 'create', accept: <Acceptance typeId={typeId} playerId={playerId} /> }
    : { ...offer, text: ANSWERS[offer.action] };
}

/**
 * The supplements that a broadening of the type `typeId` proposes, one line per player, with
 * the warning on the coverage of that player (TAX-24, BKT-05, SEN-46, CA-TAX-13, IHM-15);
 * nothing without a line.
 */
export function SupplementsList({
  typeId,
  lines,
}: Readonly<{ typeId: string; lines: readonly SupplementLine[] }>): ReactNode {
  if (lines.length === 0) {
    return null;
  }
  return (
    <SupplementProposals
      heading={
        <GlossaryTerm
          term="supplementaryRequest"
          label={sentence('taxonomy.supplementaryRequests')}
        />
      }
      intro={sentence('taxonomy.broadeningSupplementsIntro')}
      empty={null}
      lines={lines.map((line) => ({
        playerId: line.playerId,
        player: line.player,
        offer: offerOf(typeId, line),
        note: line.warning !== null && (
          <div>
            <StatusPill label={valueLabel('CoverageWarningKind', line.warning)} tone="warning" />
          </div>
        ),
      }))}
    />
  );
}
