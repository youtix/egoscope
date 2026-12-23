'use client';

import { useActionState } from 'react';

import { paths } from '@/lib/navigation';
import { OnlineOnlySubmit } from '@/lib/offline';
import { SupplementProposals } from '@/lib/screen-parts';
import { EmptyState, Form, GlossaryTerm } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { AcceptanceState, AcceptanceTarget } from './schema';
import type { SupplementOffer, SupplementProposal } from '@/lib/backtests';
import type { SupplementLineOffer, SupplementProposalLine } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

/** The Server Action that accepts one player's supplement for the type. */
type AcceptAction = (
  target: AcceptanceTarget,
  previous: AcceptanceState,
  formData: FormData,
) => Promise<AcceptanceState>;

const IDLE: AcceptanceState = { status: 'idle' };

/**
 * The acceptance of one player's supplement, the owner's own act (BKT-05, CL-BKT-25): one
 * button, unavailable offline, and the refusal of the last attempt.
 */
function AcceptForm({
  action,
  target,
}: Readonly<{ action: AcceptAction; target: AcceptanceTarget }>): ReactNode {
  const [state, dispatch] = useActionState(
    async (previous: AcceptanceState, formData: FormData) => action(target, previous, formData),
    IDLE,
  );
  return (
    <Form
      action={dispatch}
      message={state.status === 'failed' ? state.message : undefined}
      errorSummaryTitle={sentence('backtests.supplementNotAccepted')}
    >
      <OnlineOnlySubmit label={sentence('backtests.acceptSupplement')} />
    </Form>
  );
}

/**
 * What a line offers (CL-BKT-26): the acceptance of a creation, or the player's request to
 * do, to update on its own page so that it takes the type, or to wait for (CL-IHM-31).
 */
function offerOf(offer: SupplementOffer, accept: () => ReactNode): SupplementLineOffer {
  if (offer.action === 'create') {
    return { action: 'create', accept: accept() };
  }
  return {
    action: offer.action,
    request: { href: paths.request(offer.request.id), reference: offer.request.reference },
    text:
      offer.action === 'update'
        ? sentence('taxonomy.supplementUpdateHint')
        : sentence('backtests.supplementWaits'),
  };
}

export type SupplementsStepProps = Readonly<{
  action: AcceptAction;
  typeId: string;
  /** The supplements proposed for the type, `backtests.proposedSupplements` of it. */
  proposals: readonly SupplementProposal[];
}>;

/**
 * The supplementary requests that a validated research type proposes to the players whose
 * imported backtest lacks it (TAX-20, BKT-05, CA-TAX-11, CL-BKT-25): one line per player,
 * each accepted by the owner, or his request to do to update or to wait for (CL-BKT-26).
 */
export function SupplementsStep({ action, typeId, proposals }: SupplementsStepProps): ReactNode {
  const lines: readonly SupplementProposalLine[] = proposals.map(({ player, offer }) => ({
    playerId: player.id,
    player: player.displayName,
    offer: offerOf(offer, () => (
      <AcceptForm action={action} target={{ typeId, playerId: player.id }} />
    )),
  }));
  return (
    <SupplementProposals
      heading={
        <GlossaryTerm
          term="supplementaryRequest"
          label={sentence('taxonomy.supplementaryRequests')}
        />
      }
      intro={sentence('taxonomy.supplementsIntro')}
      empty={
        <EmptyState
          title={sentence('taxonomy.noSupplementsTitle')}
          reason={sentence('taxonomy.noSupplementsReason')}
          headingLevel="h3"
        />
      }
      lines={lines}
    />
  );
}
