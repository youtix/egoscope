import { getDb } from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { guardScreen, paths } from '@/lib/navigation';
import { listProfiles } from '@/lib/sensitivity';

import { MethodAndLimits } from './method-and-limits';

import type { ReactNode } from 'react';

/**
 * /method, the Method and limits page (module map section 3.3; VUE-09, IHM-69, SEN-41,
 * DSN-29): the hypothesis, the known limits and the pitfalls, with the withdrawn-events
 * counter and the verdicts chance alone would produce, read once the session is checked. A
 * server without a database is a deployment fault, which the error screen shows.
 */
export default async function MethodAndLimitsPage(): Promise<ReactNode> {
  await guardScreen(paths.method());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the method page: ${database.error.kind}.`);
  }
  const [withdrawnCount, listing] = await Promise.all([
    withdrawnEventCount(database.db),
    listProfiles(database.db),
  ]);
  return <MethodAndLimits withdrawnCount={withdrawnCount} chance={listing.expectedFalseSignals} />;
}
