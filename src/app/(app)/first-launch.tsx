import { getDb } from '@/lib/db';
import { getUiSetting } from '@/lib/params';
import { Card } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { hideGuideAction } from './first-launch-actions';
import { FirstLaunchGuide } from './first-launch-guide';
import { guideSteps } from './first-launch-steps';

import type { ReactNode } from 'react';

/**
 * The first-launch block of Home, last in its order (IHM-19, IHM-53): the two sentences
 * that say what Egoscope measures and what it does not do, and the getting-started guide
 * whose steps, six in Lot 1 and eight in Lot 2, check themselves from stored data and lead
 * to their screens, the one that cannot be requested yet saying why (CA-IHM-13). Hiding the
 * guide hides the whole block on every device, until Help reopens it.
 */
export async function FirstLaunch(): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The getting-started guide cannot be read: ${database.error.kind}.`);
  }
  const { db } = database;
  // The steps are read only for a guide that shows: once hidden, Home pays one query for it.
  const hidden = await getUiSetting(db, 'onboardingGuideHidden');
  if (hidden.value) {
    return null;
  }
  const steps = await guideSteps(db);
  return (
    <Card title={sentence('interface.gettingStarted')}>
      <p>{sentence('interface.firstLaunchPresentation')}</p>
      <FirstLaunchGuide steps={steps} version={hidden.version} hide={hideGuideAction} />
    </Card>
  );
}
