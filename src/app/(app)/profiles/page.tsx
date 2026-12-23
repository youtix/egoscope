import { getDb } from '@/lib/db';
import { guardScreen, paths } from '@/lib/navigation';

import { ProfileList } from './profile-list';
import { readProfilesScreen } from './queries';
import { profilesQueryOf } from './schema';

import type { ReactNode } from 'react';

/**
 * /profiles, the profile list of the More menu (module map section 3.3; IHM-49, SEN-37,
 * SEN-41, CL-IHM-25): the page asked for of the profiles that the address's filter keeps
 * (IHM-18), with the total, the evaluated pairs, the verdicts chance alone would produce
 * and the last parameter change, read once the session is checked. It only reads. A server without a database is a
 * deployment fault, which the error screen shows.
 */
export default async function ProfilesPage({
  searchParams,
}: Readonly<PageProps<'/profiles'>>): Promise<ReactNode> {
  await guardScreen(paths.profiles());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the profiles: ${database.error.kind}.`);
  }
  const query = profilesQueryOf(await searchParams);
  return <ProfileList screen={await readProfilesScreen(database.db, query)} />;
}
