import { notFound } from 'next/navigation';

import { guardScreen, isLotActive, paths } from '@/lib/navigation';

import { CollectionHub } from './collection-hub';

import type { ReactNode } from 'react';

/**
 * The hub of the More menu, /collection (IHM-71). A Lot 2 screen, not found while the lot
 * is 1 (IHM-16).
 */
export default async function CollectionAndDetectionPage(): Promise<ReactNode> {
  if (!isLotActive(2)) {
    notFound();
  }
  await guardScreen(paths.collection());
  return <CollectionHub />;
}
