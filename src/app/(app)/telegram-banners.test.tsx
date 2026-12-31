import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertNotificationMessage,
  insertTelegramLink,
  noQueryDatabase,
  setOwnerParam,
} from '@/lib/testing';
import { now } from '@/lib/time';

import type { Database } from '@/lib/db';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const SETTINGS_PATH = '/settings/notifications';
const OPEN_SETTINGS = 'Open the notification settings';
const BROKEN = {
  text: 'The Telegram link is broken: no message is sent until you link Telegram again.',
  link: 'Link Telegram again',
};
const PAUSED = {
  text: 'Notifications are paused: nothing is sent to Telegram.',
  link: OPEN_SETTINGS,
};

const failedBanner = (messages: string) => ({
  text: `${messages} could not be sent.`,
  link: OPEN_SETTINGS,
});

/** The function of a build that serves `lot`, which reads the lot when it loads. */
async function bannersOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { telegramBanners } = await import('./telegram-banners');
  return telegramBanners;
}

/** The banners of a Lot 2 build over `db`, rendered. */
async function shown(db: Database): Promise<HTMLElement> {
  const telegramBanners = await bannersOfLot('2');
  return render(<>{await telegramBanners(db)}</>).container;
}

/** What each banner says, then the label of its link, after checking where it leads. */
function banners() {
  return screen.queryAllByRole('status').map((banner) => {
    const link = within(banner).getByRole('link');
    expect(link).toHaveAttribute('href', SETTINGS_PATH);
    return { text: banner.textContent.replace(link.textContent, ''), link: link.textContent };
  });
}

async function expectNoViolation(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

async function failMessage(db: Database): Promise<void> {
  await insertNotificationMessage(db, { overrides: { status: 'failed' } });
}

describe('telegramBanners', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-19] reads nothing and shows nothing while the build serves Lot 1', async () => {
    const telegramBanners = await bannersOfLot('1');
    const refusing = noQueryDatabase();

    await expect(telegramBanners(refusing.db)).resolves.toBeNull();
    expect(refusing.attempts()).toStrictEqual([]);
  });

  it('[IHM-19] shows nothing with a linked chat, no failed message and notifications on', async () => {
    await insertTelegramLink(db);
    const telegramBanners = await bannersOfLot('2');

    await expect(telegramBanners(db)).resolves.toBeNull();
  });

  it('[IHM-19] shows no banner for a chat that was never linked', async () => {
    const telegramBanners = await bannersOfLot('2');

    await expect(telegramBanners(db)).resolves.toBeNull();
  });

  it('[IHM-19] [TEL-37] says that the Telegram link is broken and leads to the notification settings to link again', async () => {
    await insertTelegramLink(db, { overrides: { status: 'broken' } });

    const container = await shown(db);

    expect(banners()).toStrictEqual([BROKEN]);
    await expectNoViolation(container);
  });

  it('[IHM-19] [TEL-36] gives the number of the messages in failure, in the singular for one', async () => {
    await failMessage(db);

    await shown(db);

    expect(banners()).toStrictEqual([failedBanner('1 Telegram message')]);
  });

  it('[IHM-19] [TEL-36] gives the number of the messages in failure while the chat is linked', async () => {
    await insertTelegramLink(db);
    await failMessage(db);
    await failMessage(db);

    const container = await shown(db);

    expect(banners()).toStrictEqual([failedBanner('2 Telegram messages')]);
    await expectNoViolation(container);
  });

  it('[IHM-19] [TEL-36] [CL-TEL-12] counts the messages whose status is failed, and no message of another status', async () => {
    const instant = new Date(now());
    await failMessage(db);
    await failMessage(db);
    await failMessage(db);
    await insertNotificationMessage(db);
    await insertNotificationMessage(db, {
      overrides: { status: 'deferred', scheduledSendAt: instant },
    });
    await insertNotificationMessage(db, {
      overrides: {
        status: 'sent',
        sentAt: instant,
        text: 'This is a test.',
        chatId: 700_000_001,
        telegramMessageId: 1,
      },
    });
    await insertNotificationMessage(db, { overrides: { status: 'grouped' } });
    await insertNotificationMessage(db, {
      overrides: { status: 'discarded', discardReason: 'moot' },
    });

    await shown(db);

    expect(banners()).toStrictEqual([failedBanner('3 Telegram messages')]);
  });

  it('[IHM-19] [TEL-25] says that nothing is sent while notifications are paused and no chat was ever linked', async () => {
    await setOwnerParam(db, 'notifications.enabled', false);

    await shown(db);

    expect(banners()).toStrictEqual([PAUSED]);
  });

  it('[IHM-19] [TEL-25] says that nothing is sent while notifications are paused and the chat stays linked', async () => {
    await insertTelegramLink(db);
    await setOwnerParam(db, 'notifications.enabled', false);

    const container = await shown(db);

    expect(banners()).toStrictEqual([PAUSED]);
    await expectNoViolation(container);
  });

  it('[IHM-19] [TEL-25] [TEL-36] [TEL-37] shows the three banners together, the broken link first, then the failed messages, then the pause', async () => {
    await insertTelegramLink(db, { overrides: { status: 'broken' } });
    await failMessage(db);
    await failMessage(db);
    await setOwnerParam(db, 'notifications.enabled', false);

    const container = await shown(db);

    expect(banners()).toStrictEqual([BROKEN, failedBanner('2 Telegram messages'), PAUSED]);
    await expectNoViolation(container);
  });
});
