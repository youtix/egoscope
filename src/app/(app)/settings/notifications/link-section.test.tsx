import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLinkCode,
  insertNotificationMessage,
  insertTelegramLink,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { LinkSection } from './link-section';

import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the section, and what the server logs.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>(), logError: vi.fn() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/log'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, logger: { ...original.logger, error: harness.logError } };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Tuesday 24 November 2026, 09:30 UTC: 10:30 in Paris.
const NOW = toEpochMs(Date.UTC(2026, 10, 24, 9, 30));
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const CHAT = '700000001';
const NOT_LINKED =
  'Telegram not linked: the app sends no message, and the rest of the app works as usual.';

/** A database of its own, which the section reaches through `getDb()`, at a fixed instant. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** Each fact of the section as it reads: its term, then its value. */
function facts(): readonly (readonly [string, string])[] {
  return screen
    .getAllByRole('term')
    .map((term) => [term.textContent, term.nextElementSibling?.textContent ?? '']);
}

/** Renders the section and checks it for accessibility and for the chat identifier, which never shows. */
async function renderSection(): Promise<void> {
  render(await LinkSection());
  expect(screen.getByRole('heading', { level: 2, name: 'Telegram link' })).toBeVisible();
  expect(document.body).not.toHaveTextContent(CHAT);
  await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

const unlinkButton = () => screen.queryByRole('button', { name: 'Unlink' });

/** A link code whose digest is a `Uint8Array` of this environment, jsdom, which PGlite stores. */
const insertCode = async (
  db: Database,
  overrides: Readonly<{ createdAt?: Date; expiresAt?: Date }> = {},
) => insertLinkCode(db, { overrides: { codeSha256: new Uint8Array(32), ...overrides } });

describe('LinkSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TEL-32] [TEL-28] says that Telegram is not linked and that the rest works as usual, with no send on record, no failed message and nothing to unlink', async () => {
    await servedDatabase();

    await renderSection();

    expect(screen.getByText('Not linked')).toBeVisible();
    expect(screen.getByText(NOT_LINKED)).toBeVisible();
    expect(facts()).toStrictEqual([
      ['Last successful send', 'None on record'],
      ['Failed messages', '0'],
    ]);
    expect(unlinkButton()).not.toBeInTheDocument();
  });

  it('[TEL-32] [CL-IHM-04] says until when the code that waits for a chat is valid, and offers to unlink', async () => {
    const db = await servedDatabase();
    await insertTelegramLink(db, {
      overrides: { status: 'awaiting_confirmation', chatId: null, linkedAt: null },
    });
    await insertCode(db);

    await renderSection();

    expect(screen.getByText('Awaiting confirmation')).toBeVisible();
    expect(
      screen.getByText('The link code is valid until Tuesday 24 November 2026, 10:45 Paris time.'),
    ).toBeVisible();
    expect(screen.queryByText(NOT_LINKED)).not.toBeInTheDocument();
    expect(unlinkButton()).toBeEnabled();
  });

  it('[TEL-32] tells a code that expired unused as not linked, with nothing to unlink', async () => {
    const db = await servedDatabase();
    await insertTelegramLink(db, {
      overrides: { status: 'awaiting_confirmation', chatId: null, linkedAt: null },
    });
    await insertCode(db, {
      createdAt: new Date(NOW - 20 * MINUTE_MS),
      expiresAt: new Date(NOW - 5 * MINUTE_MS),
    });

    await renderSection();

    expect(screen.getByText('Not linked')).toBeVisible();
    expect(screen.getByText(NOT_LINKED)).toBeVisible();
    expect(unlinkButton()).not.toBeInTheDocument();
  });

  it('[TEL-32] gives the day of the linking in the owner’s zone, the last successful send with its zone and the failed messages alone', async () => {
    const db = await servedDatabase();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    // Monday 23 November in Paris, still Sunday 22 November in New York.
    const linkedAt = new Date(Date.UTC(2026, 10, 23, 2, 0));
    await insertTelegramLink(db, {
      overrides: {
        statusChangedAt: linkedAt,
        linkedAt,
        lastSuccessfulSendAt: new Date(NOW - DAY_MS),
      },
    });
    for (const status of ['failed', 'failed', 'to_send'] as const) {
      await insertNotificationMessage(db, {
        overrides: { status, ...(status === 'failed' && { failureReason: 'permanent' }) },
      });
    }

    await renderSection();

    expect(screen.getByText('Linked since Sunday 22 November 2026')).toBeVisible();
    expect(screen.getByText('The app sends its messages to the linked chat.')).toBeVisible();
    expect(facts()).toStrictEqual([
      ['Last successful send', 'Monday 23 November 2026, 04:30 New York time'],
      ['Failed messages', '2'],
    ]);
    expect(unlinkButton()).toBeEnabled();
  });

  it('[TEL-32] [TEL-30] says, while another code waits, that another chat takes the place of the linked one if it confirms in time', async () => {
    const db = await servedDatabase();
    await insertTelegramLink(db);
    await insertCode(db);

    await renderSection();

    expect(screen.getByText('Linked since Tuesday 24 November 2026')).toBeVisible();
    expect(
      screen.getByText(
        'A link code is waiting: if another chat confirms it before Tuesday 24 November 2026, 10:45 Paris time, it takes the place of this one.',
      ),
    ).toBeVisible();
    expect(unlinkButton()).toBeEnabled();
  });

  it('[TEL-32] [TEL-37] says that a broken link sends nothing and needs a chat linked again, and offers to unlink', async () => {
    const db = await servedDatabase();
    await insertTelegramLink(db, { overrides: { status: 'broken' } });

    await renderSection();

    expect(screen.getByText('Broken')).toBeVisible();
    expect(
      screen.getByText('Nothing is sent: link a chat again to receive the messages.'),
    ).toBeVisible();
    expect(unlinkButton()).toBeEnabled();
  });

  it('[TEL-32] tells a database that cannot be reached in words, offers no unlinking and logs the kind of the error alone', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await renderSection();

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The app cannot read the Telegram link right now: try again in a few minutes.',
    );
    expect(screen.queryByRole('term')).not.toBeInTheDocument();
    expect(unlinkButton()).not.toBeInTheDocument();
    expect(harness.logError.mock.calls).toStrictEqual([
      ['The Telegram link could not be read.', { cause: 'database-not-configured' }],
    ]);
  });
});
