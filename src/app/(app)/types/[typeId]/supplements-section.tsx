import { paths } from '@/lib/navigation';
import { SupplementProposals } from '@/lib/screen-parts';
import { EmptyState, GlossaryTerm } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { SupplementAcceptAllForm } from './supplement-accept-all-form';
import { SupplementAcceptForm } from './supplement-accept-form';

import type { SheetSupplementsAction } from './supplement-accept-all-form';
import type { SheetSupplementAction } from './supplement-accept-form';
import type { SupplementOffer, SupplementProposal } from '@/lib/backtests';
import type { SupplementLineOffer } from '@/lib/screen-parts';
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

export type SupplementsSectionProps = Readonly<{
  action: SheetSupplementAction;
  acceptAllAction: SheetSupplementsAction;
  typeId: string;
  /** The supplements proposed for the type, `backtests.proposedSupplements` of it. */
  proposals: readonly SupplementProposal[];
}>;

/**
 * The supplements that the sheet of a validated research type proposes (BKT-05, IHM-31,
 * CL-BKT-25): one line per player whose coverage lacks the type, each accepted by the owner,
 * or the player's request to do to update or to wait for (CL-BKT-26); one control that
 * accepts them all, while at least two are to create; and why the list is empty when none is
 * proposed (IHM-56).
 */
export function SupplementsSection({
  action,
  acceptAllAction,
  typeId,
  proposals,
}: SupplementsSectionProps): ReactNode {
  const creations = proposals.filter(({ offer }) => offer.action === 'create');
  return (
    <SupplementProposals
      heading={
        <GlossaryTerm
          term="supplementaryRequest"
          label={sentence('taxonomy.supplementaryRequests')}
        />
      }
      intro={sentence('taxonomy.broadeningSupplementsIntro')}
      acceptAll={
        creations.length >= MIN_CREATIONS_FOR_ALL && (
          <SupplementAcceptAllForm action={acceptAllAction} typeId={typeId} />
        )
      }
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
        playerPage: paths.player(player.id),
        offer: offerOf(offer, () => (
          <SupplementAcceptForm action={action} target={{ typeId, playerId: player.id }} />
        )),
      }))}
    />
  );
}
