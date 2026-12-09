'use server';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getUiSetting, setUiSetting } from '@/lib/params';
import { now } from '@/lib/time';

/**
 * What the record of the first profile viewed did: recorded now; already recorded, by an
 * earlier visit or by another device between the read and the write; nothing without an
 * open session; nothing on a server that cannot reach its database.
 */
export type FirstViewOutcome = 'recorded' | 'already_recorded' | 'no_session' | 'unavailable';

/**
 * Records now as the instant the first profile was viewed, which the last step of the
 * getting-started guide reads (IHM-53, CL-IHM-13), once a profile detail is shown: it
 * checks the session first, as every Server Action does (module map section 1.5), and
 * writes only while no instant is recorded, with the version it read, so that a later
 * visit never moves it; a save that another device's record outran is done all the same
 * (CL-IHM-18). Without a session nothing is written, and the screen itself sends the
 * device to the login page, so the path given to the check is never followed.
 */
export async function recordFirstProfileView(): Promise<FirstViewOutcome> {
  const session = await requireSession(paths.home());
  if (!session.ok) {
    return 'no_session';
  }
  const database = await getDb();
  if (!database.ok) {
    return 'unavailable';
  }
  return database.db.transaction(async (tx) => {
    const { value, version } = await getUiSetting(tx, 'firstProfileViewedAt');
    if (value !== null) {
      return 'already_recorded';
    }
    const saved = await setUiSetting(tx, {
      key: 'firstProfileViewedAt',
      value: now(),
      expectedVersion: version,
    });
    return saved.ok ? 'recorded' : 'already_recorded';
  });
}
