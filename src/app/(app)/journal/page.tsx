import { getDb } from '@/lib/db';
import { activeLot } from '@/lib/env';
import { guardScreen } from '@/lib/navigation';

import { JournalScreenView } from './journal-filters';
import { readJournalScreen } from './queries';
import { guardedPath } from './schema';

import type { ReactNode } from 'react';

/**
 * /journal, the activity journal (module map section 3.3; IHM-38, TRV-41 to TRV-44,
 * TRV-49), read once the session is checked: the page of entries that the address asks
 * for, or /journal?entry=<id>, one entry, which a login keeps (IHM-10) and an identifier
 * that names none answers as "This item no longer exists" (CL-IHM-19). A server without a
 * database is a deployment fault, which the error screen shows.
 */
export default async function ActivityJournalPage({
  searchParams,
}: Readonly<PageProps<'/journal'>>): Promise<ReactNode> {
  const params = await searchParams;
  await guardScreen(guardedPath(params));
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the journal: ${database.error.kind}.`);
  }
  return <JournalScreenView screen={await readJournalScreen(database.db, params, activeLot())} />;
}
