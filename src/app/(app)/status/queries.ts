import 'server-only';

import { io } from 'next/cache';
import { cache } from 'react';

import { getDb } from '@/lib/db';
import { activeLot } from '@/lib/env';
import { listOpen, LOT_2_INCIDENT_KINDS } from '@/lib/incidents';
import { getParams } from '@/lib/params';
import { triggerStatuses } from '@/lib/scheduler';
import { now } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { OpenIncident } from '@/lib/incidents';
import type { ParamReader } from '@/lib/params';
import type { TriggerStatuses } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

const LOT_2: Lot = 2;

/** What every section of the status screen reads with. */
export type StatusContext = Readonly<{
  db: Database;
  /** The owner's zone, the `display.timeZone` setting, in which the screen writes its instants. */
  zone: string;
  /** The parameters in force. */
  params: ParamReader;
  /** The one instant of the whole screen. */
  at: EpochMs;
}>;

/**
 * The database, the owner's zone, the parameters in force and one instant for the whole
 * status screen, read once for all its sections (TRV-46, CL-TRV-02). A server without a
 * database is a deployment fault, which the error screen shows.
 */
export const statusContext = cache(async (): Promise<StatusContext> => {
  // The instant is that of the request, never of a prerender.
  await io();
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the app status: ${database.error.kind}.`);
  }
  const { db } = database;
  const params = await getParams(db);
  return { db, zone: params.get('display.timeZone'), params, at: now() };
});

/**
 * The status of the trigger service, its callers' last calls and the status of the runtime
 * cache at the instant of the screen, from the tick records alone (TRV-32, TRV-46), read
 * once for the sections that show them.
 */
export const triggerReading = cache(async (): Promise<TriggerStatuses> => {
  const { params, at } = await statusContext();
  return triggerStatuses(at, params.get('scheduler.expectedTickIntervalMinutes'));
});

/**
 * The open incidents of the active lot, oldest first, the hidden ones included, read once for
 * the services and the incidents (TRV-45, TRV-46, CL-TRV-11). As on Home, a kind that only
 * Lot 2 opens is left out while Lot 1 is active.
 */
export const openIncidents = cache(async (): Promise<readonly OpenIncident[]> => {
  const { db } = await statusContext();
  const open = await listOpen(db);
  return activeLot() === LOT_2 ? open : open.filter(({ kind }) => !LOT_2_INCIDENT_KINDS.has(kind));
});
