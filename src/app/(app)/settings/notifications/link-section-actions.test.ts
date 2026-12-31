import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  createTestDatabase,
  getDb,
  notificationMessages,
  serveTestDatabase,
  telegramLinkCodes,
  telegramLinks,
} from '@/lib/db';
import { logger } from '@/lib/log';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLinkCode,
  insertNotificationMessage,
  insertTelegramLink,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { unlinkAction } from './link-section-actions';

import type { Database } from '@/lib/db';

/** What `redirect()` throws in these tests: its message is the address it sends to. */
class Redirected extends Error {}

// The session check is proven by @/lib/auth.
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, getDb: vi.fn(original.getDb) };
});
vi.mock(import('@/lib/log'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, logger: { ...original.logger, error: vi.fn() } };
});
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const NOW = toEpochMs(Date.UTC(2026, 10, 24, 9, 30));
const SETTINGS = '/settings/notifications';
const UNLINKED = 'Telegram unlinked: the app sends no message any more.';

/** A database of its own, served to `getDb()`, with a linked chat, a waiting code and a message to send. */
async function linkedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  await insertTelegramLink(database.db, {
    overrides: { lastSuccessfulSendAt: new Date(NOW - 60_000) },
  });
  await insertLinkCode(database.db);
  await insertNotificationMessage(database.db);
  return database.db;
}

/** The link, the codes and the messages as the database holds them. */
async function stored(db: Database) {
  const [link] = await db.select().from(telegramLinks);
  const codes = await db.select().from(telegramLinkCodes);
  const messages = await db.select().from(notificationMessages);
  return {
    link: {
      status: link?.status,
      chatId: link?.chatId,
      lastSuccessfulSendAt: link?.lastSuccessfulSendAt,
    },
    codesExpiringAt: codes.map((code) => code.expiresAt.getTime()),
    messages: messages.map((message) => message.status),
  };
}

const UNTOUCHED = {
  link: {
    status: 'linked',
    chatId: 700_000_001,
    lastSuccessfulSendAt: new Date(NOW - 60_000),
  },
  codesExpiringAt: [NOW + 900_000],
  messages: ['to_send'],
};

describe('unlinkAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue({
      ok: true,
      value: { id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' },
    });
  });

  it('[TRV-58] sends a device without a session back to the screen, the database never opened and nothing changed', async () => {
    const db = await linkedDatabase();
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in', ended: null },
    });

    await expect(unlinkAction()).rejects.toThrow(SETTINGS);

    expect(vi.mocked(requireSession).mock.calls).toStrictEqual([[SETTINGS]]);
    expect(getDb).toHaveBeenCalledTimes(0);
    expect(refresh).not.toHaveBeenCalled();
    await expect(stored(db)).resolves.toStrictEqual(UNTOUCHED);
  });

  it('[TEL-30] [CL-TEL-20] empties the link, the last send included, cancels the code and discards the unsent message, then has the section read again', async () => {
    const db = await linkedDatabase();

    await expect(unlinkAction()).resolves.toStrictEqual({ notice: UNLINKED });

    await expect(stored(db)).resolves.toStrictEqual({
      link: { status: 'not_linked', chatId: null, lastSuccessfulSendAt: null },
      codesExpiringAt: [NOW],
      messages: ['discarded'],
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[TEL-30] says that a link already gone was unlinked already, and has the section read again', async () => {
    await linkedDatabase();
    await unlinkAction();
    vi.mocked(refresh).mockClear();

    await expect(unlinkAction()).resolves.toStrictEqual({
      notice: 'Telegram was already unlinked.',
    });

    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[TEL-30] leaves the link as it was when the database cannot be reached, said in words and logged by the kind of its error alone', async () => {
    const db = await linkedDatabase();
    vi.mocked(getDb).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(unlinkAction()).resolves.toStrictEqual({
      message: 'The app cannot unlink Telegram right now: try again in a few minutes.',
    });

    expect(vi.mocked(logger.error).mock.calls).toStrictEqual([
      ['Telegram could not be unlinked.', { cause: 'database-not-configured' }],
    ]);
    expect(refresh).not.toHaveBeenCalled();
    await expect(stored(db)).resolves.toStrictEqual(UNTOUCHED);
  });
});
