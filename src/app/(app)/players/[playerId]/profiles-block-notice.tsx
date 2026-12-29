import { paths } from '@/lib/navigation';
import { MethodNotice } from '@/lib/ui';

import type { ReactNode } from 'react';

/**
 * The method notice that closes the profiles block of the player page once the block has a
 * line, active or archived, and nothing while it has none (IHM-50).
 */
export function ProfilesBlockNotice({ lineCount }: Readonly<{ lineCount: number }>): ReactNode {
  return lineCount > 0 ? <MethodNotice href={paths.method()} /> : null;
}
