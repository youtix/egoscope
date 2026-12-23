import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { requireSession } from '@/lib/auth';
import { createTestDatabase, drafts } from '@/lib/db';
import { seedCandidateTypes } from '@/lib/taxonomy';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { checkDrafts, discardDraftCopy, loadDraft, saveDraftCopy } from './draft-actions';

import type { Database } from '@/lib/db';
import type { DraftTarget } from '@/lib/device-drafts';

vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

const START = toEpochMs(Date.UTC(2026, 10, 26, 9, 0));
const SAVED_AT = toEpochMs(Date.UTC(2026, 10, 26, 8, 30));
const SESSION = {
  id: 4,
  device: 'Tablet',
  openedAt: toEpochMs(Date.UTC(2026, 10, 26, 8)),
  passwordStatus: 'chosen',
} as const;
const GENERAL: DraftTarget = { kind: 'exploration_response', eventTypeId: null };
const TARGETED: DraftTarget = { kind: 'exploration_response', eventTypeId: 'public-humiliation' };

describe('the exploration draft actions', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await seedCandidateTypes(db, START);
    const restoreClock = installFakeClock(fixedClock(START));
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
    getDb.mockResolvedValue({ ok: true, db });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-42] [CL-DSN-17] keeps one server copy per screen, from the session device, and discards it', async () => {
    const saved = await saveDraftCopy({
      target: TARGETED,
      text: 'A targeted response.',
      updatedAt: SAVED_AT,
      knownWithdrawnEventCount: null,
    });

    expect(saved).toMatchObject({ ok: true, value: { wasWritten: true, updatedAt: SAVED_AT } });
    expect(await loadDraft(TARGETED)).toStrictEqual({
      text: 'A targeted response.',
      updatedAt: SAVED_AT,
      originDevice: 'Tablet',
    });
    expect(await loadDraft(GENERAL)).toBeNull();
    const check = await checkDrafts([GENERAL, TARGETED]);
    expect(check.copies.map(({ updatedAt }) => updatedAt)).toStrictEqual([null, SAVED_AT]);

    await discardDraftCopy(TARGETED);

    expect(await db.select().from(drafts)).toStrictEqual([]);
  });

  it('[IHM-42] [IHM-58] rejects without a session or a database, so that the device keeps its copy', async () => {
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in', ended: null },
    });
    await expect(loadDraft(GENERAL)).rejects.toThrow(
      'The draft action needs an open session and a database: the device keeps its copy.',
    );
    expect(getDb).not.toHaveBeenCalled();

    getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });
    await expect(discardDraftCopy(GENERAL)).rejects.toThrow('the device keeps its copy');
  });

  it('[IHM-42] refuses a target that no device sends', async () => {
    await expect(loadDraft({ kind: 'exploration_response', eventTypeId: '' })).rejects.toThrow(
      ZodError,
    );
    await expect(checkDrafts([{ kind: 'research_result', requestId: 0 }])).rejects.toThrow(
      ZodError,
    );
  });

  it('[IHM-42] refuses an upload or a discard that no device sends, writing nothing', async () => {
    const upload = {
      target: GENERAL,
      text: 'A general response.',
      updatedAt: SAVED_AT,
      knownWithdrawnEventCount: null,
    };

    await expect(
      saveDraftCopy({ ...upload, target: { kind: 'exploration_response', eventTypeId: '' } }),
    ).rejects.toThrow(ZodError);
    // @ts-expect-error: a forged upload, whose instant is no instant
    await expect(saveDraftCopy({ ...upload, updatedAt: -1 })).rejects.toThrow(ZodError);
    await expect(saveDraftCopy({ ...upload, knownWithdrawnEventCount: 0.5 })).rejects.toThrow(
      ZodError,
    );
    await expect(discardDraftCopy({ kind: 'research_result', requestId: 0 })).rejects.toThrow(
      ZodError,
    );
    expect(await db.select().from(drafts)).toStrictEqual([]);
  });
});
