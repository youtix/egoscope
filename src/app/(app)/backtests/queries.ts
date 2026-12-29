import 'server-only';

import { list } from '@/lib/backtests';
import { getParam } from '@/lib/params';

import type { BacktestRequestStatus, RequestSummary } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** The names of the parameters of the screen's address: the status shown and the page. */
export const PARAMS = { status: 'status', page: 'page' } as const;

/** The statuses that the filter offers, in the order of BKT-13; the first is shown by default (BKT-17). */
export const STATUSES: readonly BacktestRequestStatus[] = ['to_do', 'imported', 'canceled'];

/** The requests asked for: their status and the page. */
export type RequestsQuery = Readonly<{ status: BacktestRequestStatus; page: number }>;

/** The screen's address parameters, as Next.js gives them. */
type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

/**
 * The requests that the address asks for (IHM-26, IHM-18): the status it names, the
 * requests to do otherwise; and the page, which the read turns into the first one when it
 * is not a whole number of at least 1.
 */
export function requestsQueryOf(params: AddressParams): RequestsQuery {
  const status = STATUSES.find((value) => value === params[PARAMS.status]);
  return { status: status ?? 'to_do', page: Number(params[PARAMS.page]) };
}

/** A page of the requests, what it was asked for, and what the screen needs around it. */
export type RequestsPage = Readonly<{
  query: RequestsQuery;
  requests: readonly RequestSummary[];
  hasNextPage: boolean;
  /** The owner's time zone, in which the deadlines are written. */
  zone: string;
  /** The instant of the read, from which the time remaining before a deadline is counted. */
  at: EpochMs;
}>;

/**
 * The page of the requests that `query` asks for, read at `at` (IHM-26, IHM-18, BKT-16,
 * BKT-17): one status, newest first, each with its player, trigger and deadline, in the
 * owner's time zone.
 */
export async function readRequests(
  db: Database,
  query: RequestsQuery,
  at: EpochMs,
): Promise<RequestsPage> {
  const listed = await list(db, at, query);
  const zone = await getParam(db, 'display.timeZone');
  return {
    query: { ...query, page: listed.page },
    requests: listed.requests,
    hasNextPage: listed.hasNextPage,
    zone,
    at,
  };
}
