// The lines of the supplements that a saved broadening proposes, as plain data for the
// result of the save, which a client component shows (TAX-24, BKT-05, SEN-46).
import 'server-only';

import { coverage, coverageWarning, plannedEnds, proposedSupplements } from '@/lib/backtests';
import { paths } from '@/lib/navigation';

import type { RequestLink, SupplementLine } from './schema';
import type { CoverageWarningKind, OpenRequest, SupplementOffer } from '@/lib/backtests';
import type { Database } from '@/lib/db';

/** The link to a request to do, written here since `paths` stays out of the browser. */
export function requestLink({ id, reference }: OpenRequest): RequestLink {
  return { href: paths.request(id), reference };
}

/** What a line offers: the creation, or the player's request to do with its address (CL-BKT-26). */
function lineOffer(offer: SupplementOffer): SupplementLine['offer'] {
  return offer.action === 'create'
    ? { action: 'create' }
    : { action: offer.action, request: requestLink(offer.request) };
}

/** The warning on the coverage of the type by the player's backtest, null for none (SEN-46). */
async function warningOf(
  db: Database,
  playerId: string,
  typeId: string,
): Promise<CoverageWarningKind | null> {
  const [covered, planned] = await Promise.all([coverage(db, playerId), plannedEnds(db, playerId)]);
  const entry = covered.find((candidate) => candidate.eventTypeId === typeId);
  return coverageWarning(entry, planned.get(typeId));
}

/**
 * The supplements proposed for the type `typeId`, one line per player, by name: what the
 * line offers and the warning on the coverage of that player (TAX-24, BKT-05, SEN-46,
 * CL-BKT-26). Read once the save has committed, since the planned ends are read through the
 * database and never through a transaction; it creates nothing (CL-BKT-25).
 */
export async function supplementLines(
  db: Database,
  typeId: string,
): Promise<readonly SupplementLine[]> {
  const proposals = await proposedSupplements(db, { eventTypeId: typeId });
  return Promise.all(
    proposals.map(async ({ player, offer }) => ({
      playerId: player.id,
      player: player.displayName,
      playerPage: paths.player(player.id),
      offer: lineOffer(offer),
      warning: await warningOf(db, player.id, typeId),
    })),
  );
}
