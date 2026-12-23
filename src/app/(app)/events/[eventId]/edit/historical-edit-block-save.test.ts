import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, eventSources } from '@/lib/db';
import { registry } from '@/lib/tasks';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { save } from './historical-edit-block-save';

import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

const { requestRun } = vi.hoisted(() => ({ requestRun: vi.fn() }));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun,
}));

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const NO_LONGER_EXISTS = 'This item no longer exists';
const STORED_LINK = 'https://news.example.com/2024/11/20/storm';

/** The form that corrects the context of an event alone, its return from injury set to yes. */
function contextForm(): FormData {
  const formData = new FormData();
  formData.append('injuryReturn', 'yes');
  formData.append('gameStakes', 'normal');
  return formData;
}

/**
 * The task keys of the runs requested so far, without the database that each call holds,
 * which a failure would print whole and exhaust the heap with.
 */
function requestedTasks(): unknown[] {
  return requestRun.mock.calls.map((call: unknown[]) => call[2]);
}

/** The redirect that a Server Action throws to `path`. */
function redirectTo(path: string) {
  return { digest: `NEXT_REDIRECT;replace;${path};307;` };
}

describe('save', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let historical: EventRow;
  let playerId: string;

  /** The return from injury of event `eventId` as the database holds it now. */
  async function injuryReturnOf(eventId: number) {
    const [row] = await db
      .select({ injuryReturn: events.injuryReturn })
      .from(events)
      .where(eq(events.id, eventId));
    return row?.injuryReturn;
  }

  /** Saves the context form on `event`, with the version `version`. */
  async function saveContext(event: Pick<EventRow, 'id'>, version: number) {
    return save({ db, eventId: event.id, version }, contextForm());
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    requestRun.mockReset();
    requestRun.mockResolvedValue({ ok: true, deferred: false });
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    historical = await insertHistoricalEvent(db, { playerId, originImportId: imported.id });
    await db.insert(eventSources).values({
      playerEventId: historical.id,
      position: 1,
      url: STORED_LINK,
      cleanedUrl: STORED_LINK,
      outlet: 'News',
      title: 'Storm',
      publicationDateOn: '2024-11-20',
      addedAt: new Date(AT),
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[CL-SEN-16] starts the recalculation that the correction recorded once its transaction has committed', async () => {
    const steps: string[] = [];
    const commit = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
      const answer = await commit(work, config);
      steps.push('committed');
      return answer;
    });
    requestRun.mockImplementation(() => {
      steps.push('run requested');
      return { ok: true, deferred: false };
    });

    await expect(saveContext(historical, historical.rowVersion)).rejects.toMatchObject(
      redirectTo(`/events/${String(historical.id)}`),
    );
    expect(steps).toStrictEqual(['committed', 'run requested']);
    const calls = requestRun.mock.calls.map(([database, tasks, task]: unknown[]) => ({
      served: database === db,
      tasks,
      task,
    }));
    expect(calls).toStrictEqual([{ served: true, tasks: registry(), task: 'recalculation' }]);
    await expect(injuryReturnOf(historical.id)).resolves.toBe('yes');
  });

  it.each([
    ['a deferred run', { ok: true, deferred: true }],
    ['a task that is not active', { ok: false, error: { kind: 'inactive_task' } }],
  ] as const)(
    '[CL-SEN-16] opens the event page whatever the run request answers: %s',
    async (_answer, answer) => {
      requestRun.mockResolvedValue(answer);

      await expect(saveContext(historical, historical.rowVersion)).rejects.toMatchObject(
        redirectTo(`/events/${String(historical.id)}`),
      );
      await expect(injuryReturnOf(historical.id)).resolves.toBe('yes');
    },
  );

  it('[IMP-32] [CL-SEN-16] opens the event page and requests no run for a save that changes nothing', async () => {
    const unchanged = new FormData();
    unchanged.append('injuryReturn', historical.injuryReturn);
    unchanged.append('gameStakes', historical.gameStakes);

    await expect(
      save({ db, eventId: historical.id, version: historical.rowVersion }, unchanged),
    ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));
    expect(requestedTasks()).toStrictEqual([]);
    const [row] = await db.select().from(events).where(eq(events.id, historical.id));
    expect(row).toStrictEqual(historical);
  });

  it('[CL-IHM-18] [CL-SEN-16] requests no run for a version the page no longer shows', async () => {
    await expect(saveContext(historical, historical.rowVersion + 1)).resolves.toMatchObject({
      status: 'changed_elsewhere',
      version: historical.rowVersion,
    });
    expect(requestedTasks()).toStrictEqual([]);
    await expect(injuryReturnOf(historical.id)).resolves.toBe('unknown');
  });

  it('[CL-IHM-19] [CL-SEN-16] answers that an event removed meanwhile no longer exists, and requests no run', async () => {
    await expect(
      saveContext({ id: historical.id + 1 }, historical.rowVersion),
    ).resolves.toStrictEqual({
      status: 'failed',
      message: NO_LONGER_EXISTS,
      fieldErrors: {},
      version: historical.rowVersion,
    });
    expect(requestedTasks()).toStrictEqual([]);
  });

  it('[CL-IHM-21] [CL-SEN-16] requests no run for a correction refused for its event', async () => {
    const detected = await insertDetectedEvent(db, { playerId });

    await expect(saveContext(detected, detected.rowVersion)).resolves.toStrictEqual({
      status: 'failed',
      message: 'This event was detected in the press: correct it with the detected events.',
      fieldErrors: {},
      version: detected.rowVersion,
    });
    expect(requestedTasks()).toStrictEqual([]);
    await expect(injuryReturnOf(detected.id)).resolves.toBe('unknown');
  });
});
