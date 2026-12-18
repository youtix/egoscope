import { getDb } from '@/lib/db';
import { activeLot } from '@/lib/env';
import { guardScreen, paths } from '@/lib/navigation';

import { DisplayScreen } from './display-screen';
import { displaySettings } from './queries';

import type { ReactNode } from 'react';

/**
 * /settings/display, the display settings (module map section 3.3; IHM-14, IHM-44, TRV-27):
 * the owner's time zone and the research tool address, read once the session is checked,
 * with the clock times of the scheduled tasks of the active lot; the address may ask for a
 * zone to choose at first (CL-IHM-05). A server without a database is a deployment fault,
 * which the error screen shows.
 */
export default async function DisplayPage({
  searchParams,
}: Readonly<PageProps<'/settings/display'>>): Promise<ReactNode> {
  await guardScreen(paths.display());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the display settings: ${database.error.kind}.`);
  }
  const [settings, { zone }] = await Promise.all([
    displaySettings(database.db, activeLot()),
    searchParams,
  ]);
  return <DisplayScreen settings={settings} requested={zone} />;
}
