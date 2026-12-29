import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { deletePlayerDataAction } from './actions';
import { DeleteBlock } from './delete-block';
import { DeleteView } from './delete-view';

import type { ReactNode } from 'react';

/**
 * /players/[playerId]/delete, "Delete player data" (module map section 3.3; JOU-24): what
 * disappears, the limits and the two confirmations, then the result, which the view keeps
 * above the block that reads the player.
 */
export default async function DeletePlayerDataPage({
  params,
}: Readonly<PageProps<'/players/[playerId]/delete'>>): Promise<ReactNode> {
  const { playerId } = await params;
  await guardScreen(paths.deletePlayerData(playerId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.deletePlayerData')} />
      <DeleteView
        action={deletePlayerDataAction.bind(null, playerId)}
        addresses={{ player: paths.player(playerId), players: paths.players() }}
      >
        <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
          <DeleteBlock playerId={playerId} />
        </Suspense>
      </DeleteView>
    </div>
  );
}
