import 'server-only';

import { and, eq, isNotNull } from 'drizzle-orm';
import { io } from 'next/cache';

import { pressSources } from '@/lib/db';
import { isLotActive, paths } from '@/lib/navigation';
import { linkStatus } from '@/lib/notifications';
import { sentence } from '@/lib/wording';

import type { GuideStep } from './first-launch-steps';
import type { Database } from '@/lib/db';

/** Whether an active press source was read successfully at least once. */
async function hasReadSource(db: Database): Promise<boolean> {
  const [source] = await db
    .select({ id: pressSources.id })
    .from(pressSources)
    .where(
      and(
        eq(pressSources.activationStatus, 'active'),
        isNotNull(pressSources.lastSuccessfulReadAt),
      ),
    )
    .limit(1);
  return source !== undefined;
}

/**
 * The two steps that Lot 2 adds to the getting-started guide (IHM-53): "Link Telegram",
 * checked while the Telegram link is linked, and "Check the press sources", checked once an
 * active source was read successfully. Both are always open. No step, and no read, while the
 * build serves Lot 1.
 */
export async function lot2GuideSteps(db: Database): Promise<readonly GuideStep[]> {
  if (!isLotActive(2)) {
    return [];
  }
  // The status of a link is read against the clock.
  await io();
  const [link, isSourceRead] = await Promise.all([linkStatus(db), hasReadSource(db)]);
  return [
    {
      key: 'link-telegram',
      label: sentence('interface.guideLinkTelegram'),
      done: link.status === 'linked',
      access: { kind: 'open', href: paths.notifications() },
    },
    {
      key: 'check-press-sources',
      label: sentence('interface.guideCheckPressSources'),
      done: isSourceRead,
      access: { kind: 'open', href: paths.pressSources() },
    },
  ];
}
