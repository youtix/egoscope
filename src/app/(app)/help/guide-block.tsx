import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getUiSetting } from '@/lib/params';
import { Card } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { reopenGuideAction } from './actions';
import { ReopenGuide } from './reopen-guide';

import type { ReactNode } from 'react';

/**
 * The getting-started guide's part of Help: "Reopen the guide", which Home's guide hides on
 * every device until then (IHM-53). A server without a database is a deployment fault, which
 * the error screen shows.
 */
export async function GuideBlock(): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the guide: ${database.error.kind}.`);
  }
  const hidden = await getUiSetting(database.db, 'onboardingGuideHidden');
  return (
    <Card title={sentence('interface.gettingStarted')}>
      <p>{sentence('interface.helpGuideExplains')}</p>
      <ReopenGuide
        isHidden={hidden.value}
        version={hidden.version}
        homeHref={paths.home()}
        reopen={reopenGuideAction}
      />
    </Card>
  );
}
