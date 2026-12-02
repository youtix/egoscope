import { getDb } from '@/lib/db';
import { guardScreen, paths } from '@/lib/navigation';
import { now } from '@/lib/time';

import { PlayersList } from './players-list';
import { playersQueryOf, readPlayers } from './queries';

import type { ReactNode } from 'react';

/**
 * /players, the Players screen (module map section 3.3; IHM-18, IHM-21, IHM-54, JOU-28):
 * the page of followed players that the address asks for, read once the session is
 * checked, in a few queries whatever the number of players. A server without a database
 * is a deployment fault, which the error screen shows.
 */
export default async function PlayersPage({
  searchParams,
}: Readonly<PageProps<'/players'>>): Promise<ReactNode> {
  await guardScreen(paths.players());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the players: ${database.error.kind}.`);
  }
  const query = playersQueryOf(await searchParams);
  return <PlayersList page={await readPlayers(database.db, query, now())} />;
}
