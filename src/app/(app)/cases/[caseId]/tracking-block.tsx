import { inArray } from 'drizzle-orm';
import { cache } from 'react';

import { games, getDb } from '@/lib/db';
import { isLotActive } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { trackedCase } from '@/lib/tracking';

import { TrackingCategory } from './tracking-block-category';
import { TrackingForecast } from './tracking-block-forecast';
import { TrackingDecisions, TrackingResults } from './tracking-block-records';
import { TrackingSummary } from './tracking-block-summary';

import type { Database } from '@/lib/db';
import type { TipOff } from '@/lib/time';
import type { TrackedCase } from '@/lib/tracking';
import type { ReactNode } from 'react';

// A case number as an address writes it, and the largest that an integer identifier
// holds: any other segment names no tracked case and never reaches the database.
const CASE_NUMBER = /^[1-9]\d*$/u;
const LARGEST_IDENTIFIER = 2_147_483_647;
// The first lot that serves the tracking block (IHM-16).
const TRACKING_LOT = 2;

/** The database of the request and the owner's zone, read once for the block (IHM-14, CL-IHM-04). */
const screenContext = cache(async (): Promise<Readonly<{ db: Database; zone: string }>> => {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The tracking block cannot reach the database: ${database.error.kind}.`);
  }
  return { db: database.db, zone: await getParam(database.db, 'display.timeZone') };
});

/** The case number that the address holds, or null when it holds none. */
function caseNumberOf(segment: string): number | null {
  const id = Number(segment);
  return CASE_NUMBER.test(segment) && id <= LARGEST_IDENTIFIER ? id : null;
}

/**
 * The expected game and the measured game of a tracked case as tip-offs, each with its
 * flag "time to be determined", which the tracked games do not carry (ADR 0028).
 */
async function tipOffsOf(
  db: Database,
  tracked: TrackedCase,
): Promise<Readonly<{ expected: TipOff | null; measured: TipOff | null }>> {
  const known = [tracked.expectedGame, tracked.measuredGame].filter((game) => game !== null);
  const rows =
    known.length === 0
      ? []
      : await db
          .select({ id: games.id, isStartTimeTbd: games.isStartTimeTbd })
          .from(games)
          .where(
            inArray(
              games.id,
              known.map(({ gameId }) => gameId),
            ),
          );
  const toBeDetermined = new Set(rows.filter((row) => row.isStartTimeTbd).map(({ id }) => id));
  const tipOffOf = (game: TrackedCase['expectedGame']): TipOff | null =>
    game === null
      ? null
      : {
          scheduledStartAt: game.scheduledStartAt,
          isStartTimeTbd: toBeDetermined.has(game.gameId),
        };
  return { expected: tipOffOf(tracked.expectedGame), measured: tipOffOf(tracked.measuredGame) };
}

/**
 * The tracking block of the case detail (SUI-03, SUI-06, SUI-09, SUI-10, SUI-17, SUI-19,
 * SUI-22, CL-SUI-19): for a tracked case, its creation, recording timing and expected game,
 * its forecast with its versions, its category with its history, its transmitted results
 * and its decisions after tip-off. Nothing while the build serves Lot 1, for a historical
 * case, or for an address that names no tracked case.
 */
export async function TrackingBlock({ caseId }: Readonly<{ caseId: string }>): Promise<ReactNode> {
  const id = caseNumberOf(caseId);
  if (id === null || !isLotActive(TRACKING_LOT)) {
    return null;
  }
  const { db, zone } = await screenContext();
  const tracked = await trackedCase(db, id);
  if (tracked === null) {
    return null;
  }
  const tipOffs = await tipOffsOf(db, tracked);
  return (
    <div className="flex flex-col gap-6">
      <TrackingSummary tracked={tracked} games={tipOffs} zone={zone} />
      <TrackingForecast tracked={tracked} zone={zone} />
      <TrackingCategory tracked={tracked} zone={zone} />
      <TrackingResults results={tracked.results} zone={zone} />
      <TrackingDecisions decisions={tracked.decisions} zone={zone} />
    </div>
  );
}
