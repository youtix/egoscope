import 'server-only';

import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { UpdateBanner } from '@/lib/offline';
import { getParam } from '@/lib/params';

import { telegramBanners } from './telegram-banners';
import { TimeZoneOffer } from './time-zone-offer';

import type { ReactNode } from 'react';

/**
 * The system banners of Home (IHM-19), which follow the request in progress: a new version of
 * the app (IHM-03), which every other screen shows in the app-wide device pieces, and the
 * offer to adopt the device's time zone (IHM-14, CL-IHM-05). The device alone knows whether
 * either shows, so nothing wraps them: with nothing to report they leave no heading, no empty
 * region and no gap. A server without a database is a deployment fault, which the error
 * screen shows.
 */
export async function SystemBanners(): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the owner's time zone: ${database.error.kind}.`);
  }
  const setting = await getParam(database.db, 'display.timeZone');
  return (
    <>
      <UpdateBanner />
      <TimeZoneOffer setting={setting} displayPath={paths.display()} />

      {/* --- Slot: the Telegram banners (Lot 2), a broken link and messages that failed --- */}
      {await telegramBanners(database.db)}
    </>
  );
}
