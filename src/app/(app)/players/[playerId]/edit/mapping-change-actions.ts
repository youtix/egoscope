'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { transaction } from '@/lib/db';
import { changeMapping } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { sentence } from '@/lib/wording';

import type { MappingFormState } from './mapping-fields';

/**
 * Reopens, from the edit screen, the search and the confirmation of the identity of the
 * player `playerId` in the stats source (JOU-12), for an open session only (TRV-58): a
 * device without one goes back to the screen, whose guard sends it to the login page. The
 * change recalculates, derives, queues and runs nothing, since only the confirmation of an
 * identity calls for it (CL-JOU-11). The section, read again, shows the candidates found.
 */
export async function reopenMapping(playerId: string): Promise<MappingFormState> {
  const session = await requireSession(paths.editPlayer(playerId));
  if (!session.ok) {
    redirect(paths.editPlayer(playerId));
  }
  const changed = await transaction(async (tx) => changeMapping(tx, { playerId }));
  if (!changed.ok) {
    return {
      message:
        changed.error.kind === 'mapping_not_found'
          ? sentence('interface.itemNoLongerExists')
          : sentence('players.identityNotStored'),
    };
  }
  refresh();
  return {};
}
