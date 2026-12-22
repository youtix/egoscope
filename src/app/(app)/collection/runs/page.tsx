import { notFound } from 'next/navigation';

import { guardScreen, isLotActive, paths } from '@/lib/navigation';

import { CollectionJournal } from './collection-journal';
import { collectionJournal } from './queries';

import type { ReactNode } from 'react';

/**
 * /collection/runs, the collection journal (module map section 3.3; COL-48, COL-49): the
 * slice of entries that the address asks for, read once the session is checked. A Lot 2
 * screen, not found while the lot is 1 (IHM-16).
 */
export default async function CollectionJournalPage({
  searchParams,
}: Readonly<PageProps<'/collection/runs'>>): Promise<ReactNode> {
  if (!isLotActive(2)) {
    notFound();
  }
  await guardScreen(paths.collectionRuns());
  return <CollectionJournal screen={await collectionJournal(await searchParams)} />;
}
