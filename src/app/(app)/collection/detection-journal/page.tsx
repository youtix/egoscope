import { notFound } from 'next/navigation';

import { guardScreen, isLotActive, paths } from '@/lib/navigation';

import { DetectionJournal } from './detection-journal';
import { readDetectionJournalScreen } from './queries';

import type { ReactNode } from 'react';

/**
 * /collection/detection-journal, the detection journal and the quality indicators of the
 * detection (module map section 3.3; DET-55, DET-56, DET-25, CA-DET-33), read once the
 * session is checked. A Lot 2 screen, not found while the lot is 1 (IHM-16). A server
 * without a database is a deployment fault, which the error screen shows.
 */
export default async function DetectionJournalPage({
  searchParams,
}: Readonly<PageProps<'/collection/detection-journal'>>): Promise<ReactNode> {
  if (!isLotActive(2)) {
    notFound();
  }
  await guardScreen(paths.detectionJournal());
  return <DetectionJournal screen={await readDetectionJournalScreen(await searchParams)} />;
}
