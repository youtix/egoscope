import { notFound } from 'next/navigation';

import { guardScreen, isLotActive, paths } from '@/lib/navigation';

import { readRunDetail } from './queries';
import { RunDetail } from './run-detail';
import { runIdOf } from './run-id';

import type { ReactNode } from 'react';

/**
 * /collection/runs/[runId], the detail of a collection run (module map section 3.3;
 * COL-48, COL-49): a Lot 2 screen, not found while the lot is 1 (IHM-16), and not found for
 * a segment that names no run (CL-IHM-19), both before the session is checked; then the run,
 * read once the session of its own path is checked. The lot is judged before the address is
 * read, so that the page answers its missing status at once.
 */
export default async function RunDetailPage({
  params,
}: Readonly<PageProps<'/collection/runs/[runId]'>>): Promise<ReactNode> {
  if (!isLotActive(2)) {
    notFound();
  }
  const { runId } = await params;
  const id = runIdOf(runId) ?? notFound();
  await guardScreen(paths.collectionRun(id));
  return <RunDetail screen={await readRunDetail(id)} />;
}
