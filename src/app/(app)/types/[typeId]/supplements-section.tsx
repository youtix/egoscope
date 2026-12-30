import { paths } from '@/lib/navigation';
import { SupplementProposals } from '@/lib/screen-parts';
import { EmptyState, GlossaryTerm } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { SupplementAcceptForm } from './supplement-accept-form';

import type { SheetSupplementAction } from './supplement-accept-form';
import type { SupplementOffer, SupplementProposal } from '@/lib/backtests';
import type { SupplementLineOffer } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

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

export type SupplementsSectionProps = Readonly<{
  action: SheetSupplementAction;
  typeId: string;
  /** The supplements proposed for the type, `backtests.proposedSupplements` of it. */
  proposals: readonly SupplementProposal[];
}>;

/**
 * The supplements that the sheet of a validated research type proposes (BKT-05, IHM-31,
 * CL-BKT-25): one line per player whose coverage lacks the type, each accepted by the owner,
 * or the player's request to do to update or to wait for (CL-BKT-26), and why the list is
 * empty when none is proposed (IHM-56).
 */
export function SupplementsSection({
  action,
  typeId,
  proposals,
}: SupplementsSectionProps): ReactNode {
  return (
    <SupplementProposals
      heading={
        <GlossaryTerm
          term="supplementaryRequest"
          label={sentence('taxonomy.supplementaryRequests')}
        />
      }
      intro={sentence('taxonomy.broadeningSupplementsIntro')}
      empty={
        <EmptyState
          title={sentence('taxonomy.noSupplementsTitle')}
          reason={sentence('taxonomy.noSupplementsReason')}
          headingLevel="h3"
        />
      }
      lines={proposals.map(({ player, offer }) => ({
        playerId: player.id,
        player: player.displayName,
        offer: offerOf(offer, () => (
          <SupplementAcceptForm action={action} target={{ typeId, playerId: player.id }} />
        )),
      }))}
    />
  );
}
