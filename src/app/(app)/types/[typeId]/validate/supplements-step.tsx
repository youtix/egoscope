import { paths } from '@/lib/navigation';
import { SupplementProposals } from '@/lib/screen-parts';
import { EmptyState, GlossaryTerm } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { AcceptAllForm } from './accept-all-form';
import { AcceptForm } from './accept-form';

import type { AcceptAllAction } from './accept-all-form';
import type { AcceptAction } from './accept-form';
import type { SupplementOffer, SupplementProposal } from '@/lib/backtests';
import type { SupplementLineOffer, SupplementProposalLine } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

/** From how many supplements to create the control that accepts them all shows (BKT-05). */
const MIN_CREATIONS_FOR_ALL = 2;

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
  acceptAllAction: AcceptAllAction;
  typeId: string;
  /** The supplements proposed for the type, `backtests.proposedSupplements` of it. */
  proposals: readonly SupplementProposal[];
}>;

/**
 * The supplementary requests that a validated research type proposes to the players whose
 * imported backtest lacks it (TAX-20, BKT-05, CA-TAX-11, CL-BKT-25): one line per player,
 * each accepted by the owner, or his request to do to update or to wait for (CL-BKT-26);
 * and one control that accepts them all, while at least two are to create.
 */
export function SupplementsStep({
  action,
  acceptAllAction,
  typeId,
  proposals,
}: SupplementsStepProps): ReactNode {
  const creations = proposals.filter(({ offer }) => offer.action === 'create');
  const lines: readonly SupplementProposalLine[] = proposals.map(({ player, offer }) => ({
    playerId: player.id,
    player: player.displayName,
    playerPage: paths.player(player.id),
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
      acceptAll={
        creations.length >= MIN_CREATIONS_FOR_ALL && (
          <AcceptAllForm action={acceptAllAction} typeId={typeId} />
        )
      }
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
