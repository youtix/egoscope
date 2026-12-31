import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLinkCode,
  insertPressSource,
  insertTelegramLink,
  noQueryDatabase,
} from '@/lib/testing';
import { now } from '@/lib/time';

import type { Database } from '@/lib/db';

/** The function of a build that serves `lot`, which reads the lot when it loads. */
async function stepsOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { lot2GuideSteps } = await import('./first-launch-steps-lot2');
  return lot2GuideSteps;
}

/** Whether the stored data check each of the two steps, in their order. */
async function done(db: Database): Promise<(boolean | null)[]> {
  const lot2GuideSteps = await stepsOfLot('2');
  const steps = await lot2GuideSteps(db);
  return steps.map((step) => step.done);
}

/** A press source read once, with the columns of `overrides` otherwise. */
async function readSource(
  db: Database,
  overrides: NonNullable<Parameters<typeof insertPressSource>[1]>['overrides'] = {},
): Promise<void> {
  const readAt = new Date(now());
  await insertPressSource(db, {
    overrides: { firstSuccessfulReadAt: readAt, lastSuccessfulReadAt: readAt, ...overrides },
  });
}

describe('lot2GuideSteps', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-53] adds no step, and reads nothing, while the build serves Lot 1', async () => {
    const lot2GuideSteps = await stepsOfLot('1');
    const refusing = noQueryDatabase();

    await expect(lot2GuideSteps(refusing.db)).resolves.toStrictEqual([]);
    expect(refusing.attempts()).toStrictEqual([]);
  });

  it('[IHM-53] gives "Link Telegram" then "Check the press sources", neither checked, each leading to its screen, on an empty installation', async () => {
    const lot2GuideSteps = await stepsOfLot('2');

    await expect(lot2GuideSteps(db)).resolves.toStrictEqual([
      {
        key: 'link-telegram',
        label: 'Link Telegram',
        done: false,
        access: { kind: 'open', href: '/settings/notifications' },
      },
      {
        key: 'check-press-sources',
        label: 'Check the press sources',
        done: false,
        access: { kind: 'open', href: '/collection/sources' },
      },
    ]);
  });

  it('[IHM-53] checks "Link Telegram" once the link is confirmed', async () => {
    await insertTelegramLink(db);

    await expect(done(db)).resolves.toStrictEqual([true, false]);
  });

  it('[IHM-53] leaves "Link Telegram" unchecked while a code waits for its confirmation', async () => {
    await insertTelegramLink(db, {
      overrides: { status: 'awaiting_confirmation', chatId: null, linkedAt: null },
    });
    await insertLinkCode(db);

    await expect(done(db)).resolves.toStrictEqual([false, false]);
  });

  it('[IHM-53] leaves "Link Telegram" unchecked once the link is broken', async () => {
    await insertTelegramLink(db, { overrides: { status: 'broken' } });

    await expect(done(db)).resolves.toStrictEqual([false, false]);
  });

  it('[IHM-53] checks "Check the press sources" once an active source has been read', async () => {
    await readSource(db);

    await expect(done(db)).resolves.toStrictEqual([false, true]);
  });

  it('[IHM-53] leaves it unchecked while the only source read is deactivated or withdrawn, and the active one was never read', async () => {
    await readSource(db, { activationStatus: 'deactivated' });
    await readSource(db, { activationStatus: 'withdrawn', withdrawnAt: new Date(now()) });
    await insertPressSource(db);

    await expect(done(db)).resolves.toStrictEqual([false, false]);
  });
});
