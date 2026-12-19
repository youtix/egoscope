import { notFound } from 'next/navigation';

import { guardScreen, isLotActive, paths } from '@/lib/navigation';

import { ModelInstructions } from './model-instructions';

import type { ReactNode } from 'react';

/**
 * The instructions given to the model, /collection/instructions: read only (DET-23). A
 * Lot 2 screen, not found while the lot is 1 (IHM-16).
 */
export default async function ModelInstructionsPage(): Promise<ReactNode> {
  if (!isLotActive(2)) {
    notFound();
  }
  await guardScreen(paths.modelInstructions());
  return <ModelInstructions />;
}
