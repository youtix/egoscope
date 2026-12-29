import { getDb } from '@/lib/db';
import { fetchProgress, teams } from '@/lib/games';
import { guardScreen, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { activeCount } from '@/lib/players';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { addPlayer, findCandidates } from './actions';
import { AddPlayerForm } from './add-player-form';
import { SelectionCriteria } from './selection-criteria';

import type { ReactNode } from 'react';

/**
 * /players/new, the screen that adds a player (module map section 3.3; IHM-66): once the
 * session is checked, the selection criteria and the active players against the maximum in
 * force (JOU-01, JOU-04, JOU-05), then the form, with the current teams and whether the
 * installation's read of the player directory has finished (CL-STA-29). A server without a
 * database is a deployment fault, which the error screen shows.
 */
export default async function AddPlayerPage(): Promise<ReactNode> {
  await guardScreen(paths.newPlayer());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the active players: ${database.error.kind}.`);
  }
  const [activePlayers, maximum, currentTeams, progress] = await Promise.all([
    activeCount(database.db),
    getParam(database.db, 'players.maxActive'),
    teams(database.db),
    fetchProgress(database.db),
  ]);
  return (
    <>
      <PageHeader title={sentence('interface.addPlayer')} />
      <SelectionCriteria activePlayers={activePlayers} maximum={maximum} />
      <AddPlayerForm
        findCandidates={findCandidates}
        addPlayer={addPlayer}
        teams={currentTeams}
        isDirectoryRead={progress.ok && progress.value.isFinished}
      />
    </>
  );
}
