import { render, screen } from '@testing-library/react';
import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events } from '@/lib/db';
import {
  applySeed,
  DATABASE_TEST_TIMEOUT_MS,
  insertHistoricalEvent,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { previewWithdrawal } from '@/lib/withdrawal';

import { WithdrawBlock } from './withdraw-block';
import { WithdrawView } from './withdraw-view';

import type { Database, getDb } from '@/lib/db';
import type * as Withdrawal from '@/lib/withdrawal';

// The database that `getDb()` gives the block, each test serving one of its own, and the
// server's log.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<typeof getDb>(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/log'), () => ({ logger: harness.logger }));
// The real preview, to whose answer one test adds the lines of Lot 2.
vi.mock(import('@/lib/withdrawal'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, previewWithdrawal: vi.fn(original.previewWithdrawal) };
});

const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
const INSTANCE = '4b7d02e9c1';
const UNKNOWN_EVENT = 999;
// 23:30 in Paris on Friday 20 November 2026, already Saturday in Tokyo.
const LATE_EVENING = toEpochMs(Date.UTC(2026, 10, 20, 22, 30));

/** The events and the cases that the paused player of `own-player-to-delete` has, in a database that the block reads. */
async function seeded(): Promise<
  Readonly<{ db: Database; historicalId: number; calendarId: number; trackedCaseId: number }>
> {
  onTestFinished(installFakeClock(fixedClock(LATE_EVENING)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  await applySeed(database.db, { scenarios: ['own-player-to-delete'], instance: INSTANCE });
  const written = await database.db.query.events.findMany();
  const historical = written.find(({ origin }) => origin === 'historical');
  const calendar = written.find(({ origin }) => origin === 'calendar');
  return {
    db: database.db,
    historicalId: historical?.id ?? 0,
    calendarId: calendar?.id ?? 0,
    trackedCaseId: calendar?.caseId ?? 0,
  };
}

/** A second historical event of the player of the event `eventId`, in the same case or in none. */
async function eventBeside(db: Database, eventId: number, place: 'same case' | 'no case') {
  const [event] = await db.select().from(events).where(eq(events.id, eventId));
  if (event === undefined) {
    throw new Error('The instance wrote no historical event.');
  }
  return insertHistoricalEvent(db, {
    playerId: event.playerId,
    originImportId: event.originImportId ?? 0,
    overrides: {
      eventTypeId: event.eventTypeId,
      sheetEventTypeId: event.sheetEventTypeId,
      caseId: place === 'same case' ? event.caseId : null,
      referenceDateOn: '2025-01-14',
      description: 'The player changes agents.',
    },
  });
}

/** Shows the block of the event `eventId`, inside the view that the page gives it. */
async function show(eventId: number): Promise<void> {
  const block = await WithdrawBlock({ eventId });
  render(<WithdrawView action={vi.fn()}>{block}</WithdrawView>);
}

/** The text of each limit. */
const limits = () => screen.getAllByRole('listitem').map((item) => item.textContent.trim());

describe('WithdrawBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DSN-28] [IHM-68] [CL-DSN-07] [CL-DSN-19] [CL-DSN-22] shows the event, the horizon of 56 days with its last day in Paris, and the draft of its player', async () => {
    const { historicalId } = await seeded();

    await show(historicalId);

    expect(
      screen.getByText(`Every outlet covered the player on the same day, instance ${INSTANCE}.`),
    ).toBeVisible();
    expect(screen.getByText('Erased with the event: it holds no other.')).toBeVisible();
    expect(limits()).toStrictEqual([
      'Backups keep this event until they rotate out, at most 56 days. A restore made before then withdraws it again, except a restore into a new database without the old one.',
      'Exports you already downloaded keep it; deleting them is up to you.',
      'A device left offline shows it until its next refresh.',
      `The import draft in progress for Corwin Tallis ${INSTANCE} will be discarded. A device keeps its copy of that draft until it next connects, and at most until the draft expires.`,
      'Until Fri 15 Jan 2027, detection will not recreate it and a later import will flag it; after that, collection or a later backtest can bring it back, to decline or withdraw again.',
    ]);
  });

  it('[DSN-27] [DSN-28] [CA-DSN-11] shows the lines that the preview gives', async () => {
    const { historicalId } = await seeded();
    const original = await vi.importActual<typeof Withdrawal>('@/lib/withdrawal');
    vi.mocked(previewWithdrawal).mockImplementationOnce(async (db, eventId) => {
      const preview = await original.previewWithdrawal(db, eventId);
      return (
        preview && {
          ...preview,
          lines: [
            ...preview.lines,
            { kind: 'messages', sentCount: 2 },
            { kind: 'alertSheets', erasedCount: 1, keptCount: 0 },
            { kind: 'articles', erasedCount: 0, keptCount: 5 },
          ],
        }
      );
    });

    await show(historicalId);

    expect(limits()[0]).toBe(
      '2 messages already sent mention this event. Telegram may refuse to delete the older ones; they then stay in the chat for you to delete.',
    );
    expect(
      screen.getByText('1 sheet erased whole, with its entry in the alert history.'),
    ).toBeVisible();
    expect(screen.getByText('5 articles kept for another event.')).toBeVisible();
  });

  it('[DSN-28] [CL-DSN-09] links the calendar-derived event to its own case, and counts the horizon from the day of the owner’s zone', async () => {
    const { db, calendarId, trackedCaseId } = await seeded();
    await setOwnerParam(db, 'display.timeZone', 'Asia/Tokyo');

    await show(calendarId);

    expect(screen.getByRole('link', { name: 'Open the case' })).toHaveAttribute(
      'href',
      `/cases/${String(trackedCaseId)}`,
    );
    expect(limits()).toContainEqual(expect.stringContaining('Until Sat 16 Jan 2027, detection'));
  });

  it('[DSN-28] [CL-SUI-17] says that a case which holds another event is rebuilt', async () => {
    const { db, historicalId } = await seeded();
    const beside = await eventBeside(db, historicalId, 'same case');

    await show(beside.id);

    expect(screen.getByText(/^Rebuilt from its other events/u)).toBeVisible();
  });

  it('[DSN-28] says nothing of a case for an event in none', async () => {
    const { db, historicalId } = await seeded();
    const alone = await eventBeside(db, historicalId, 'no case');

    await show(alone.id);

    expect(screen.getByText('The player changes agents.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Case' })).not.toBeInTheDocument();
  });

  it('[CL-DSN-05] shows the one generic page for an event that is gone', async () => {
    await seeded();

    await expect(WithdrawBlock({ eventId: UNKNOWN_EVENT })).rejects.toMatchObject({
      digest: NOT_FOUND,
    });
  });

  it('[IHM-55] says that the event could not be read without a database, offers no confirmation, and logs why', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await show(1);

    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(harness.logger.error).toHaveBeenCalledExactlyOnceWith(
      'The withdrawal of an event could not be previewed.',
      { cause: 'database-not-configured' },
    );
  });
});
