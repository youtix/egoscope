import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, eventSources, parameterOverrides } from '@/lib/db';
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
const PARIS = 'Europe/Paris';
const NEW_YORK = 'America/New_York';
// 14:30 in New York on 20 November 2024, at its offset then, -05:00, and 15 seconds later,
// an instant that no form field holds, which only a date left out of the save keeps.
const NEW_YORK_AFTERNOON = Date.UTC(2024, 10, 20, 19, 30);
const NEW_YORK_SECONDS = Date.UTC(2024, 10, 20, 19, 30, 15);
const NEW_YORK_OFFSET = -300;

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
    return save({ db, eventId: event.id, version, zone: PARIS }, contextForm());
  }

  /** The form that the historical event shows, its public date and its source at `time`, with `changes`. */
  function shownForm(time: string, changes: Readonly<Record<string, string>> = {}): FormData {
    const formData = new FormData();
    const fields = {
      eventType: historical.eventTypeId,
      publicDate: '2024-11-20',
      publicTime: time,
      publicZone: '',
      description: historical.description,
      'sources.0.url': STORED_LINK,
      'sources.0.outlet': 'News',
      'sources.0.title': 'Storm',
      'sources.0.date': '2024-11-20',
      'sources.0.time': time,
      'sources.0.zone': '',
      injuryReturn: historical.injuryReturn,
      gameStakes: historical.gameStakes,
      researchConfidence: 'high',
      unverifiedNote: '',
      ...changes,
    };
    for (const [name, value] of Object.entries(fields)) {
      formData.append(name, value);
    }
    return formData;
  }

  /** The public date of the historical event as the database holds it now. */
  async function publicDateOf() {
    const [row] = await db
      .select({ at: events.referenceAt, offset: events.referenceOffsetMinutes })
      .from(events)
      .where(eq(events.id, historical.id));
    return row;
  }

  /**
   * The historical event of an owner in New York, its public date and its source both at
   * `at`, in the minute of 14:30 there, whose form shows them at 14:30 with no zone; then the
   * owner adopts Paris.
   */
  async function shownInNewYorkThenParis(at = NEW_YORK_AFTERNOON) {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: NEW_YORK });
    const afternoon = new Date(at);
    await db
      .update(events)
      .set({
        referenceAt: afternoon,
        referenceOffsetMinutes: NEW_YORK_OFFSET,
        referenceDatePrecision: 'exact',
      })
      .where(eq(events.id, historical.id));
    await db
      .update(eventSources)
      .set({ publicationAt: afternoon, publicationOffsetMinutes: NEW_YORK_OFFSET })
      .where(eq(eventSources.playerEventId, historical.id));
    const sources = await db
      .select()
      .from(eventSources)
      .where(eq(eventSources.playerEventId, historical.id));
    await db
      .update(parameterOverrides)
      .set({ value: PARIS })
      .where(eq(parameterOverrides.parameterKey, 'display.timeZone'));
    return sources;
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
      save({ db, eventId: historical.id, version: historical.rowVersion, zone: PARIS }, unchanged),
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

  it.each([
    ['at a whole minute', NEW_YORK_AFTERNOON],
    ['with seconds', NEW_YORK_SECONDS],
  ])(
    '[IMP-32] [CL-IMP-31] [CL-IHM-04] [CL-IHM-05] keeps the dates written %s that the owner left as shown when he adopted another zone since the form opened',
    async (_case, at) => {
      const sources = await shownInNewYorkThenParis(at);
      const changed = shownForm('14:30', {
        description: 'A media storm after a heated interview.',
      });

      await expect(
        save(
          { db, eventId: historical.id, version: historical.rowVersion, zone: NEW_YORK },
          changed,
        ),
      ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));
      await expect(publicDateOf()).resolves.toStrictEqual({
        at: new Date(at),
        offset: NEW_YORK_OFFSET,
      });
      await expect(
        db.select().from(eventSources).where(eq(eventSources.playerEventId, historical.id)),
      ).resolves.toStrictEqual(sources);
      const [row] = await db
        .select({ description: events.description })
        .from(events)
        .where(eq(events.id, historical.id));
      expect(row?.description).toBe('A media storm after a heated interview.');
    },
  );

  it('[CL-IMP-31] [CL-IHM-04] [CL-IHM-05] reads a time typed with no zone in the zone the form was shown in, not in the one adopted since', async () => {
    await shownInNewYorkThenParis();

    await expect(
      save(
        { db, eventId: historical.id, version: historical.rowVersion, zone: NEW_YORK },
        shownForm('14:30', { publicTime: '15:00' }),
      ),
    ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));
    await expect(publicDateOf()).resolves.toStrictEqual({
      at: new Date(Date.UTC(2024, 10, 20, 20)),
      offset: NEW_YORK_OFFSET,
    });
  });

  it('[CL-IMP-31] [CL-IHM-04] reads a time typed with no zone in the zone in force when the posted zone names none', async () => {
    await expect(
      save(
        { db, eventId: historical.id, version: historical.rowVersion, zone: 'Mars/Olympus' },
        shownForm('', { publicTime: '15:00' }),
      ),
    ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));
    await expect(publicDateOf()).resolves.toStrictEqual({
      at: new Date(Date.UTC(2024, 10, 20, 14)),
      offset: 60,
    });
  });
});
