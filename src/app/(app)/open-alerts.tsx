import 'server-only';

import { io } from 'next/cache';

import { openSheets } from '@/lib/alerts';
import { getDb } from '@/lib/db';
import { isLotActive, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { AlertLine } from '@/lib/screen-parts';
import { formatTimeRemaining, now } from '@/lib/time';
import { Card } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ExpectedGameEntry } from '@/lib/alerts';
import type { EpochMs } from '@/lib/time';
import type { ReactNode } from 'react';

/** The time remaining before the expected game at `at`, none for an unknown or a started game (ALE-15, CL-ALE-23). */
function timeRemainingOf(
  entry: ExpectedGameEntry | null,
  at: EpochMs,
  zone: string,
): string | null {
  if (entry === null) {
    return null;
  }
  const { scheduledStartAt, isStartTimeTbd } = entry;
  return scheduledStartAt === null
    ? null
    : formatTimeRemaining({ scheduledStartAt, isStartTimeTbd }, at, zone);
}

/**
 * The open alert sheets that Home shows, in Lot 2 only (IHM-16, IHM-19, CL-IHM-22): nearest
 * tip-off first, then those with no known game, in the order that `openSheets` gives, each
 * line with its number linking to its sheet, its player, its types, its expected game in the
 * owner's zone with the time remaining when the screen is read (ALE-15, CL-ALE-23) and its
 * verdict with its confidence and valid cases at issue. A term's first label in the block
 * opens its definition (CL-IHM-26). Nothing, its heading included, while no sheet is open.
 * Home's kept copy holds the block, which needs no request of its own offline (IHM-57).
 */
export async function OpenAlertsBlock(): Promise<ReactNode> {
  if (!isLotActive(2)) {
    return null;
  }
  await io();
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The open alert sheets cannot be read: ${database.error.kind}.`);
  }
  const [lines, zone] = await Promise.all([
    openSheets(database.db),
    getParam(database.db, 'display.timeZone'),
  ]);
  if (lines.length === 0) {
    return null;
  }
  const at = now();
  const firstVerdict = lines.findIndex((line) => line.issuedProfile !== null);
  const title = sentence('alerts.openSheetsOfHome');
  return (
    <Card title={title}>
      <ol aria-label={title} className="flex flex-col gap-4">
        {lines.map((line, index) => (
          <li key={line.number} className="border-t border-line pt-4 first:border-t-0 first:pt-0">
            <AlertLine
              line={line}
              zone={zone}
              sheetPath={paths.alertSheet}
              plain={{
                eventType: index > 0,
                followedPlayer: index > 0,
                verdict: index !== firstVerdict,
              }}
              isFull
              timeRemaining={timeRemainingOf(line.expectedGame, at, zone)}
            />
          </li>
        ))}
      </ol>
    </Card>
  );
}
