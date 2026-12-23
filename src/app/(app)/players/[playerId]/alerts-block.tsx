import { list } from '@/lib/alerts';
import { getDb, isUuid } from '@/lib/db';
import { isLotActive, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { AlertLine } from '@/lib/screen-parts';
import { Card, EmptyState } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

/**
 * The alerts block of the player page, in Lot 2 only (IHM-16, IHM-22): his alert sheets,
 * the open ones first by their expected game's tip-off, then the closed and the canceled
 * ones, the most recently produced first, in the order that the history gives (CL-IHM-22,
 * CL-IHM-27), each line with its number linking to its sheet, its types, its game, its
 * verdict with its valid cases at issue, its status and its late mark; or why there is
 * none (IHM-56). A term's first label in the block opens its definition (CL-IHM-26).
 */
export async function AlertsBlock({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  // A malformed identifier names no player, and would make Postgres throw.
  if (!isLotActive(2) || !isUuid(playerId)) {
    return null;
  }
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The alert sheets cannot be read: ${database.error.kind}.`);
  }
  const [history, zone] = await Promise.all([
    list(database.db, { playerId }),
    getParam(database.db, 'display.timeZone'),
  ]);
  const lines = [...history.open, ...history.closed, ...history.canceled];
  const firstVerdict = lines.findIndex((line) => line.issuedProfile !== null);
  return (
    <Card title={sentence('interface.alerts')}>
      {lines.length === 0 ? (
        <EmptyState
          title={sentence('tracking.noAlertSheetYet')}
          reason={sentence('interface.noAlertYet')}
          headingLevel="h3"
        />
      ) : (
        <ol className="flex flex-col gap-4">
          {lines.map((line, index) => (
            <li key={line.number} className="border-t border-line pt-4 first:border-t-0 first:pt-0">
              <AlertLine
                line={line}
                zone={zone}
                sheetPath={paths.alertSheet}
                plain={{ eventType: index > 0, verdict: index !== firstVerdict }}
              />
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
