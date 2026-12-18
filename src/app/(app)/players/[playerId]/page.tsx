import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { BacktestBlock } from './backtest-block';
import { EventsBlock } from './events-block';
import { IdentityBlock } from './identity-block';
import { ProfilesBlock } from './profiles-block';
import { zoneStatement } from './zone-statement';

import type { ReactNode } from 'react';

/**
 * The player page, /players/[playerId] (IHM-22, JOU-27): the zone in use, his identity
 * block with the actions his status allows, then the blocks of the other areas.
 */
export default async function PlayerPage({
  params,
}: Readonly<PageProps<'/players/[playerId]'>>): Promise<ReactNode> {
  const { playerId } = await params;
  await guardScreen(paths.player(playerId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.playerPage')} description={await zoneStatement()} />
      <IdentityBlock playerId={playerId} />

      {/* --- Slot: games-block.tsx, which the statistics-sensitivity area adds --- */}

      <BacktestBlock playerId={playerId} />

      <ProfilesBlock playerId={playerId} />

      <EventsBlock playerId={playerId} />

      {/* --- Slot: detected-block.tsx (Lot 2), which the collection-detection area adds --- */}

      {/* --- Slot: alerts-block.tsx (Lot 2), which the alerts-tracking-telegram area adds --- */}

      {/* --- Slot: tracking-block.tsx (Lot 2), which the alerts-tracking-telegram area adds --- */}
    </div>
  );
}
