import { getDb } from '@/lib/db';
import { guardScreen, paths } from '@/lib/navigation';
import { now } from '@/lib/time';

import { readRequests, requestsQueryOf } from './queries';
import { RequestsList } from './requests-list';

import type { ReactNode } from 'react';

/**
 * /backtests, the Backtest requests screen (module map section 3.3; IHM-26, IHM-18): the
 * page of requests that the address asks for, read once the session is checked. A server
 * without a database is a deployment fault, which the error screen shows.
 */
export default async function BacktestRequestsPage({
  searchParams,
}: Readonly<PageProps<'/backtests'>>): Promise<ReactNode> {
  await guardScreen(paths.backtestRequests());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the backtest requests: ${database.error.kind}.`);
  }
  const query = requestsQueryOf(await searchParams);
  return <RequestsList page={await readRequests(database.db, query, now())} />;
}
