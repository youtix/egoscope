import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertCalendarType, insertEventType } from '@/lib/testing';

import { chooseTypes } from './actions';
import { SURVIVOR_FIELD, typeFieldName } from './merge-fields';

import type { ChoiceState } from './merge-fields';

// The session check and the database behind `getDb()`.
const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getDb: vi.fn(),
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), () => ({ requireSession: harness.requireSession }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const RIFT = { id: 'locker-room-rift', name: 'Locker room rift' };
const FEUD = { id: 'public-feud', name: 'Public feud' };
const NOTHING_SENT: ChoiceState = { message: undefined };
const OPEN_SESSION = { ok: true, value: { id: 4, device: 'Phone', passwordStatus: 'chosen' } };

/** A form of the first step: a box per type of `ticked`, and the surviving type if one is chosen. */
function form(ticked: readonly string[], survivor?: string): FormData {
  const formData = new FormData();
  for (const typeId of ticked) {
    formData.append(typeFieldName(typeId), 'on');
  }
  if (survivor !== undefined) {
    formData.append(SURVIVOR_FIELD, survivor);
  }
  return formData;
}

/** Where the action sent the device, or what it answered. */
async function outcomeOf(formData: FormData): Promise<ChoiceState | string> {
  try {
    return await chooseTypes(NOTHING_SENT, formData);
  } catch (error) {
    if (error instanceof Redirected) {
      return error.to;
    }
    throw error;
  }
}

describe('chooseTypes', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(async () => {
    harness.requireSession.mockReset().mockResolvedValue(OPEN_SESSION);
    const database = await createTestDatabase();
    harness.getDb.mockReset().mockResolvedValue({ ok: true, db: database.db });
    await insertEventType(database.db, RIFT);
    await insertEventType(database.db, FEUD);
    await insertCalendarType(database.db);
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-58] checks the session first, and sends a device without one back to the screen before it reads anything', async () => {
    harness.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in?next=%2Ftypes%2Fmerge', ended: null },
    });

    await expect(outcomeOf(form([RIFT.id, FEUD.id], RIFT.id))).resolves.toBe('/types/merge');
    expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith('/types/merge');
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[TAX-27] goes to the address of a choice that holds, each type once and the surviving type', async () => {
    await expect(outcomeOf(form([FEUD.id, RIFT.id], RIFT.id))).resolves.toBe(
      '/types/merge?type=locker-room-rift&type=public-feud&survivor=locker-room-rift',
    );
  });

  it('[TAX-27] answers a refused choice with its reason, and goes nowhere', async () => {
    await expect(outcomeOf(form([RIFT.id]))).resolves.toStrictEqual({
      message: 'Choose two types or more to merge.',
    });
    await expect(outcomeOf(form([RIFT.id, FEUD.id]))).resolves.toStrictEqual({
      message: 'Choose the surviving type among the types to merge.',
    });
  });

  it('[CL-TAX-20] refuses a forged post that names a calendar-derived type, by its name', async () => {
    await expect(outcomeOf(form([RIFT.id, 'birthday'], RIFT.id))).resolves.toStrictEqual({
      message:
        "Player's birthday is derived from the calendar and takes part in no merge: choose another type.",
    });
  });

  it('[TAX-27] says that the choice cannot be checked on a server whose database does not answer', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'not_configured' } });

    await expect(outcomeOf(form([RIFT.id, FEUD.id], RIFT.id))).resolves.toStrictEqual({
      message: 'The app cannot check this choice right now: try again in a few minutes.',
    });
  });
});
