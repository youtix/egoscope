import { getDb } from '@/lib/db';
import { guardScreen, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { activeCount } from '@/lib/players';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { SelectionCriteria } from './selection-criteria';

import type { ReactNode } from 'react';

/**
 * /players/new, the screen that adds a player (module map section 3.3; IHM-66): once the
 * session is checked, the selection criteria and the active players against the maximum in
 * force (JOU-01, JOU-04, JOU-05). A server without a database is a deployment fault, which
 * the error screen shows.
 */
export default async function AddPlayerPage(): Promise<ReactNode> {
  await guardScreen(paths.newPlayer());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the active players: ${database.error.kind}.`);
  }
  const [activePlayers, maximum] = await Promise.all([
    activeCount(database.db),
    getParam(database.db, 'players.maxActive'),
  ]);
  return (
    <>
      <PageHeader title={sentence('interface.addPlayer')} />
      <SelectionCriteria activePlayers={activePlayers} maximum={maximum} />
    </>
  );
}
