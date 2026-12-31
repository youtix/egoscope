import 'server-only';

import { runs } from '@/lib/detection';
import { isLotActive } from '@/lib/navigation';
import { formatInstant } from '@/lib/time';
import { sentence } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { DefinitionItem } from '@/lib/ui';

/**
 * The last detection run among the last updates of Home, of Lot 2 (IHM-19): the start of the
 * newest entry of the detection journal, whatever its task, in the short form under the zone
 * that Home states (CL-IHM-04), or "Never". No item, and no read, while the build serves Lot 1.
 */
export async function lastDetection(
  db: Database,
  zone: string,
): Promise<readonly DefinitionItem[]> {
  if (!isLotActive(2)) {
    return [];
  }
  const [latest] = await runs(db);
  return [
    {
      term: sentence('interface.lastDetection'),
      details:
        latest === undefined
          ? sentence('interface.neverDetected')
          : formatInstant(latest.startedAt, zone, 'short'),
    },
  ];
}
