import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { redirect } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import { setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS, insertCalendarType, insertEventType } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { splitTypeAction } from './actions';
import SplitPage from './page';

import type { Database, DatabaseResult } from '@/lib/db';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops
// it. The Server Action stands in for the real one, which actions.test.ts proves.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('./actions'), () => ({ splitTypeAction: vi.fn() }));

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
const FEUD = 'public-feud';
const SPLIT_TYPE = 'Split the type';
const CO_OCCURRING = 'Co-occurring';

/** A device with an open session, and a database of its own that the page reads. */
async function signedIn(): Promise<Database> {
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: AT,
    passwordStatus: 'chosen',
  });
  const database = await createTestDatabase();
  onTestFinished(database.close);
  getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The page of the type that the address segment `typeId` names. */
const pageOf = async (typeId: string) =>
  SplitPage({ params: Promise.resolve({ typeId }), searchParams: Promise.resolve({}) });

describe('SplitPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TAX-29] [IHM-31] checks the session with the path of the split, then shows the type and the form of its sheets', async () => {
    const db = await signedIn();
    await insertEventType(db, { id: FEUD, name: 'Public feud' });

    render(await pageOf(FEUD));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/types/public-feud/split');
    expect(screen.getByRole('heading', { level: 1, name: 'Split' })).toBeVisible();
    expect(screen.getByText('Public feud')).toBeVisible();
    // Co-occurring cases are not counted as doubtful by default, so no sheet may switch them off.
    expect(
      within(screen.getByRole('region', { name: 'Sheet 1' })).queryAllByRole('option', {
        name: CO_OCCURRING,
      }),
    ).toStrictEqual([]);
    expect(screen.getByRole('button', { name: SPLIT_TYPE })).toBeVisible();
  });

  it('[TAX-29] [TAX-12] [CL-IHM-18] shows the type as stored, asks each sheet for its elements, and binds the form to the version read', async () => {
    const user = userEvent.setup();
    const db = await signedIn();
    await insertEventType(db, {
      id: FEUD,
      name: 'Public feud',
      definition: 'A dispute in public.',
      rowVersion: 4,
    });
    vi.mocked(splitTypeAction).mockResolvedValue({ status: 'idle' });

    render(await pageOf(FEUD));

    expect(screen.getByText('A dispute in public.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the sheet of this type' })).toHaveAttribute(
      'href',
      '/types/public-feud',
    );
    const sheet = within(screen.getByRole('region', { name: 'Sheet 2' }));
    expect(sheet.getByRole('textbox', { name: 'Definition' })).toBeRequired();
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    expect(splitTypeAction).toHaveBeenCalledExactlyOnceWith(
      { typeId: FEUD, expectedVersion: 4 },
      { status: 'idle' },
      expect.any(FormData),
    );
  });

  it('[CL-TAX-20] [TAX-29] says why a withdrawn type offers no split, with no form', async () => {
    const db = await signedIn();
    await insertEventType(db, {
      id: FEUD,
      name: 'Public feud',
      status: 'withdrawn',
      withdrawalReasonKind: 'split_into',
    });

    render(await pageOf(FEUD));

    expect(screen.getByText('Withdrawn type: only a validated type can be split.')).toBeVisible();
    expect(screen.queryByRole('button', { name: SPLIT_TYPE })).not.toBeInTheDocument();
  });

  it('[CL-TAX-17] offers co-occurring cases to each sheet while they are counted as doubtful', async () => {
    const db = await signedIn();
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    const saved = await db.transaction(async (tx) =>
      setParam(tx, {
        key: 'sensitivity.coOccurringCasesDoubtful',
        value: true,
        expectedVersion: 0,
      }),
    );
    expect(saved.ok).toBe(true);

    render(await pageOf(FEUD));

    for (const sheet of ['Sheet 1', 'Sheet 2']) {
      expect(
        within(screen.getByRole('region', { name: sheet })).getAllByRole('option', {
          name: CO_OCCURRING,
        }),
      ).toHaveLength(1);
    }
  });

  it('[CL-TAX-20] says why a calendar-derived type offers no split, with no form', async () => {
    const db = await signedIn();
    await insertCalendarType(db);

    render(await pageOf('birthday'));

    expect(
      screen.getByText(
        'This type is derived from the calendar, and such a type takes part in no split.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: SPLIT_TYPE })).not.toBeInTheDocument();
  });

  it('[CL-IHM-19] is a missing page for an address that names no type', async () => {
    await signedIn();

    await expect(pageOf('not-a-type')).rejects.toMatchObject({ digest: NOT_FOUND });
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Ftypes%2Fpublic-feud%2Fsplit');
    });

    await expect(pageOf(FEUD)).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Ftypes%2Fpublic-feud%2Fsplit;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails to the error screen on a server without a database', async () => {
    await signedIn();
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(pageOf(FEUD)).rejects.toThrow(
      'The server cannot read the type to split: database-not-configured.',
    );
  });
});
