import 'server-only';

import { io } from 'next/cache';

import { isLotActive, paths } from '@/lib/navigation';
import { failedCount, linkStatus } from '@/lib/notifications';
import { getParam } from '@/lib/params';
import { Banner, LinkButton } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { ReactNode } from 'react';

/**
 * The Telegram banners of Home, of Lot 2 (IHM-19), each on its own condition and each leading
 * to the notification settings: the link is broken (TEL-37), messages are in failure, with
 * their number (TEL-36), and the master switch is off, so that nothing is sent (TEL-25).
 * Nothing shows, and nothing is read, while the build serves Lot 1. The broken link is also an
 * incident of the to-do list, whose hiding the banner ignores.
 */
export async function telegramBanners(db: Database): Promise<ReactNode> {
  if (!isLotActive(2)) {
    return null;
  }
  // The status of a link is read against the clock.
  await io();
  const [link, failed, enabled] = await Promise.all([
    linkStatus(db),
    failedCount(db),
    getParam(db, 'notifications.enabled'),
  ]);
  const openSettings = sentence('interface.openNotifications');
  const banners = [
    {
      shows: link.status === 'broken',
      message: sentence('interface.bannerTelegramBroken'),
      linkLabel: sentence('interface.linkTelegramAgain'),
    },
    {
      shows: failed > 0,
      message: sentence('interface.bannerTelegramFailed', { count: formatCount(failed) }),
      linkLabel: openSettings,
    },
    {
      shows: !enabled,
      message: sentence('interface.bannerNotificationsPaused'),
      linkLabel: openSettings,
    },
  ].filter((banner) => banner.shows);
  return banners.length === 0
    ? null
    : banners.map(({ message, linkLabel }) => (
        <Banner
          key={message}
          tone="warning"
          message={message}
          actions={<LinkButton href={paths.notifications()} label={linkLabel} />}
        />
      ));
}
