import { Card, TextLink } from '@/lib/ui';

import type { PlayerPage } from '../players/shared-names';
import type { SupplementOffer } from '@/lib/backtests';
import type { Route } from 'next';
import type { ReactElement, ReactNode } from 'react';

/**
 * What one line offers (CL-BKT-26): a supplement to create, with the control that accepts
 * it, or the player's request to do, by its link and reference, to update so that it takes
 * the type, or to wait for until it is imported or canceled, with what to do of it.
 */
export type SupplementLineOffer =
  | Readonly<{ action: 'create'; accept: ReactNode }>
  | Readonly<{
      action: Exclude<SupplementOffer['action'], 'create'>;
      request: Readonly<{ href: Route<`/backtests/${string}`>; reference: string }>;
      text: string;
    }>;

/** One proposal of the list, for one player. */
export type SupplementProposalLine = Readonly<{
  /** The player whom the supplement is for, who keys the line. */
  playerId: string;
  /** His name, which titles the line and links to his page. */
  player: string;
  /** The address of the player's page, which the name leads to. */
  playerPage: PlayerPage;
  offer: SupplementLineOffer;
  /** What the route shows under the line, such as a warning on the player's coverage. */
  note?: ReactNode;
}>;

export type SupplementProposalsProps = Readonly<{
  /** The title of the list: a text, or the `GlossaryTerm` of its first label (IHM-15). */
  heading: string | ReactElement;
  /** What the list is about, above its lines. */
  intro: string;
  /** The control that accepts every supplement at once, between the intro and the lines. */
  acceptAll?: ReactNode;
  /** What shows instead of the lines when none is proposed, such as an `EmptyState`. */
  empty: ReactNode;
  lines: readonly SupplementProposalLine[];
}>;

/** What a line offers: the control of a creation, or the request to do and what to do with it. */
function Offer({ offer }: Readonly<{ offer: SupplementLineOffer }>): ReactNode {
  if (offer.action === 'create') {
    return offer.accept;
  }
  return (
    <p className={offer.action === 'wait' ? 'text-ink-muted' : 'text-ink'}>
      <TextLink href={offer.request.href} label={offer.request.reference} /> {offer.text}
    </p>
  );
}

/**
 * The supplementary requests proposed for one type (TAX-20, TAX-26, TAX-32, BKT-05,
 * CL-BKT-25, CL-BKT-26, CL-IHM-31): one line per player, his name, which links to his page
 * (IHM-17), then the control that accepts the supplement, or his request to do to update, or
 * to wait for, and the route's note; above the lines, the control that accepts them all, if the route passes one; the
 * empty state when no player is proposed one. Every text, the heading and the controls come
 * from the route, which keeps its own forms and actions.
 */
export function SupplementProposals({
  heading,
  intro,
  acceptAll,
  empty,
  lines,
}: SupplementProposalsProps): ReactNode {
  return (
    <Card title={heading}>
      {lines.length === 0 ? (
        empty
      ) : (
        <div className="flex flex-col gap-4">
          <p>{intro}</p>
          {acceptAll}
          <ul className="flex flex-col gap-4">
            {lines.map((line) => (
              <li key={line.playerId} className="flex flex-col gap-2">
                <p className="font-medium">
                  <TextLink href={line.playerPage} label={line.player} />
                </p>
                <Offer offer={line.offer} />
                {line.note}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
