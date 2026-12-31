import 'server-only';

import { getDb } from '@/lib/db';
import { lastUpdateAt } from '@/lib/games';
import { getParam } from '@/lib/params';
import { formatInstant } from '@/lib/time';
import { DefinitionList } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { lastDetection } from './last-detection';
import { RefreshButton } from './refresh-button';

import type { EpochMs } from '@/lib/time';
import type { ReactNode } from 'react';

/** The source's refresh that the last update fetched, in the owner's zone, or "Never" (CL-TRV-23). */
function lastUpdateText(at: EpochMs | null, zone: string): string {
  return at === null
    ? sentence('interface.neverUpdated')
    : sentence('interface.sourceDataOf', { date: formatInstant(at, zone, 'short') });
}

/**
 * The last updates of Home (IHM-19): the last statistics update, dated by the source's
 * refresh whose data it fetched (CL-TRV-23), in the short form under the zone that Home
 * states (CL-IHM-04), and the button that refreshes Home. A server without a database is a
 * deployment fault, which the error screen shows.
 */
export async function LastUpdates(): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the last updates: ${database.error.kind}.`);
  }
  const { db } = database;
  const [updatedAt, zone] = await Promise.all([lastUpdateAt(db), getParam(db, 'display.timeZone')]);
  return (
    <div className="flex flex-col items-start gap-3">
      <DefinitionList
        items={[
          {
            term: sentence('interface.lastStatisticsUpdate'),
            details: lastUpdateText(updatedAt, zone),
          },
          // --- Slot: the last detection (Lot 2) ---
          ...(await lastDetection(db, zone)),
        ]}
      />
      <RefreshButton />
    </div>
  );
}
