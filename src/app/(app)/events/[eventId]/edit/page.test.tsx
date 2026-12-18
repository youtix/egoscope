import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, parameterOverrides } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import CorrectEventPage from './page';

import type { Database } from '@/lib/db';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, and a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';

/** The page of the segment `eventId`. */
async function pageOf(eventId: string) {
  return CorrectEventPage({
    params: Promise.resolve({ eventId }),
    searchParams: Promise.resolve({}),
  });
}

/** A database of the test's own, which the server reads, behind an open session. */
async function signedIn(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  getDb.mockResolvedValue({ ok: true, db: database.db });
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
    passwordStatus: 'chosen',
  });
  await insertEventType(database.db);
  return database.db;
}

describe('CorrectEventPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IMP-32] [CL-IHM-04] guards its own path, states the owner’s zone and shows the correction of a historical event', async () => {
    const db = await signedIn();
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
    const { id: playerId } = await insertPlayer(db);
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    const event = await insertHistoricalEvent(db, { playerId, originImportId: imported.id });

    render(await pageOf(String(event.id)));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(`/events/${String(event.id)}/edit`);
    expect(screen.getByRole('heading', { level: 1, name: 'Correct an event' })).toBeVisible();
    expect(screen.getByText('Times in New York time')).toBeVisible();
    expect(screen.getByLabelText('Description')).toHaveValue(event.description);
    expect(screen.getByRole('button', { name: 'Save the correction' })).toBeVisible();
  });

  it('[CL-IHM-21] shows nothing of the historical-edit block for a detected event', async () => {
    const db = await signedIn();
    const { id: playerId } = await insertPlayer(db);
    const event = await insertDetectedEvent(db, { playerId });

    render(await pageOf(String(event.id)));

    expect(screen.getByRole('heading', { level: 1, name: 'Correct an event' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save the correction' })).not.toBeInTheDocument();
  });

  it.each(['abc', '0', '-1', '2147483648'])(
    '[CL-IHM-19] shows the generic page for the segment %s, which names no event, before the guard',
    async (segment) => {
      await expect(pageOf(segment)).rejects.toMatchObject({ digest: NOT_FOUND });
      expect(guardScreen).not.toHaveBeenCalled();
    },
  );

  it.each(['999', '2147483647'])(
    '[CL-IHM-19] shows the generic page for an event %s that does not exist, a valid identifier',
    async (segment) => {
      await signedIn();

      await expect(pageOf(segment)).rejects.toMatchObject({ digest: NOT_FOUND });
      expect(guardScreen).toHaveBeenCalledExactlyOnceWith(`/events/${segment}/edit`);
    },
  );

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fevents%2F7%2Fedit');
    });

    await expect(pageOf('7')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fevents%2F7%2Fedit;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });
});
