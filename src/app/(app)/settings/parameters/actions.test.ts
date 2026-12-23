import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, recalculationJobs, taskRuns } from '@/lib/db';
import { list } from '@/lib/journal';
import { getParam, setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import type { SaveState } from './schema';
import type { Database } from '@/lib/db';
import type { OverridableKey, ParamValue } from '@/lib/params';
import type { requestRun } from '@/lib/scheduler';
import type { requestRecalculation } from '@/lib/sensitivity';

// The session check, the database behind `getDb()`, the refresh of the screen, the work
// that Next.js runs once the response is sent, and the recording and the start of a
// recalculation, the same functions in every copy of the modules that a test loads afresh.
// The last two do the work of the modules they stand for, through `actual`, and say in
// `steps` when the start was asked for.
const harness = vi.hoisted(() => {
  const actual: {
    requestRecalculation?: typeof requestRecalculation;
    requestRun?: typeof requestRun;
  } = {};
  const steps: string[] = [];
  return {
    requireSession: vi.fn(),
    getDb: vi.fn(),
    refresh: vi.fn(),
    after: vi.fn(),
    requestRecalculation: vi.fn<typeof requestRecalculation>(),
    requestRun: vi.fn<typeof requestRun>(),
    actual,
    steps,
  };
});

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock(import('next/server'), async (importOriginal) => ({
  ...(await importOriginal()),
  after: harness.after,
}));
vi.mock(import('@/lib/sensitivity'), async (importOriginal) => {
  const original = await importOriginal();
  harness.actual.requestRecalculation = original.requestRecalculation;
  return { ...original, requestRecalculation: harness.requestRecalculation };
});
vi.mock(import('@/lib/scheduler'), async (importOriginal) => {
  const original = await importOriginal();
  harness.actual.requestRun = original.requestRun;
  return { ...original, requestRun: harness.requestRun };
});

const NOTHING_SENT: SaveState = {};
const NOT_SAVED = {
  message: 'The app cannot save this setting right now: try again in a few minutes.',
};
const POSSIBLE = 'sensitivity.possibleSignalToNoise';
const POSSIBLE_BOUNDS =
  'Verdict thresholds — signal-to-noise for "possible" accepts 0.5 to 10 times the expected noise, step 0.1; at most the "probable" value.';
const MINIMUM_BOUNDS =
  'Indicative minimum of players accepts 0 to 100 active players, at most the maximum; 0 means no reminder.';

/** A form of the parameters screen with these fields. */
function form(fields: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** The actions, loaded afresh for `lot`, the active lot. */
async function load(lot: '1' | '2' = '1') {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  return import('./actions');
}

describe('the actions of the parameters screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    harness.refresh.mockClear();
    harness.steps.length = 0;
    harness.requestRecalculation.mockImplementation(async (...args) => {
      const original = harness.actual.requestRecalculation;
      if (original === undefined) {
        throw new Error('The actions were loaded without the sensitivity module.');
      }
      return original(...args);
    });
    harness.requestRun.mockImplementation(async (...args) => {
      const original = harness.actual.requestRun;
      if (original === undefined) {
        throw new Error('The actions were loaded without the scheduler.');
      }
      harness.steps.push('run requested');
      return original(...args);
    });
    harness.requireSession.mockResolvedValue({
      ok: true,
      value: {
        id: 4,
        device: 'Phone',
        openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
        passwordStatus: 'chosen',
      },
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves `value` as the value of `key` from elsewhere, as another device would. */
  async function savedElsewhere<K extends OverridableKey>(
    key: K,
    value: ParamValue<K>,
  ): Promise<void> {
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key, value, expectedVersion: 0 }),
    );
    expect(saved.ok).toBe(true);
  }

  /** The recalculation jobs recorded, and the runs of the recalculation task asked for. */
  async function recalculations() {
    const jobs = await db
      .select({ scope: recalculationJobs.scope, cause: recalculationJobs.cause })
      .from(recalculationJobs);
    const runs = await db
      .select({ task: taskRuns.taskKey, trigger: taskRuns.trigger })
      .from(taskRuns);
    return { jobs, runs };
  }

  /** The texts of the parameter changes in the journal, newest first. */
  async function journaled(): Promise<readonly string[]> {
    const page = await list(db, {
      timeZone: 'UTC',
      categories: ['parameter_change'],
      pageSize: 10,
    });
    return page.entries.map((entry) => entry.text);
  }

  describe('saveParameter', () => {
    it('[CA-TRV-11] [TRV-35] saves an allowed value of a calculation parameter, records the full recalculation, starts it after the commit and journals both values', async () => {
      const { saveParameter } = await load();

      const state = await saveParameter(
        NOTHING_SENT,
        form({ key: POSSIBLE, version: '0', value: '2,5' }),
      );

      expect(state).toStrictEqual({ saved: true });
      expect(await getParam(db, POSSIBLE)).toBe(2.5);
      expect(await recalculations()).toStrictEqual({
        jobs: [{ scope: 'full', cause: 'parameter_change' }],
        runs: [{ task: 'recalculation', trigger: 'on_demand' }],
      });
      expect(await journaled()).toStrictEqual([
        'Verdict thresholds — signal-to-noise for "possible" changed from 2 times the expected noise to 2.5 times the expected noise. Every profile is recalculated with it, and the date of the last parameter change moves. What to do: nothing.',
      ]);
      expect(harness.refresh).toHaveBeenCalledOnce();
    });

    it('[CA-TRV-11] keeps nothing of a save whose recalculation cannot be recorded, since both share one transaction', async () => {
      const { saveParameter } = await load();
      harness.requestRecalculation.mockRejectedValueOnce(new Error('No job could be recorded.'));

      await expect(
        saveParameter(NOTHING_SENT, form({ key: POSSIBLE, version: '0', value: '2.5' })),
      ).rejects.toThrow('No job could be recorded.');

      expect(await getParam(db, POSSIBLE)).toBe(2);
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
      expect(await journaled()).toStrictEqual([]);
      expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('[CA-TRV-11] starts the recalculation that a save recorded once its transaction has committed', async () => {
      const { saveParameter } = await load();
      const transaction = db.transaction.bind(db);
      vi.spyOn(db, 'transaction').mockImplementation(async (callback, config) => {
        const committed = await transaction(callback, config);
        harness.steps.push('committed');
        return committed;
      });

      await saveParameter(NOTHING_SENT, form({ key: POSSIBLE, version: '0', value: '2.5' }));

      expect(harness.steps).toStrictEqual(['committed', 'run requested']);
      expect(
        harness.requestRun.mock.calls.map(([database, , task]) => ({
          served: database === db,
          task,
        })),
      ).toStrictEqual([{ served: true, task: 'recalculation' }]);
    });

    it('[CA-TRV-11] [CL-TRV-16] refuses an out-of-bounds value with the allowed values, and saves, records and journals nothing', async () => {
      const { saveParameter } = await load();

      const state = await saveParameter(
        NOTHING_SENT,
        form({ key: POSSIBLE, version: '0', value: '0.05' }),
      );

      expect(state).toStrictEqual({ errors: { value: POSSIBLE_BOUNDS } });
      expect(await getParam(db, POSSIBLE)).toBe(2);
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
      expect(await journaled()).toStrictEqual([]);
      expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('[TRV-35] [CL-TRV-16] refuses beside its field a value that breaks a bound with another parameter', async () => {
      const { saveParameter } = await load();

      const state = await saveParameter(
        NOTHING_SENT,
        form({ key: 'players.indicativeMin', version: '0', value: '40' }),
      );

      expect(state).toStrictEqual({
        errors: {
          value: `${MINIMUM_BOUNDS} Maximum active players is 30 active players.`,
        },
      });
      expect(await getParam(db, 'players.indicativeMin')).toBe(20);
    });

    it('[TRV-35] saves a parameter without effect on the calculations without recording or starting any recalculation', async () => {
      const { saveParameter } = await load();

      const state = await saveParameter(
        NOTHING_SENT,
        form({ key: 'players.maxActive', version: '0', value: '25' }),
      );

      expect(state).toStrictEqual({ saved: true });
      expect(await getParam(db, 'players.maxActive')).toBe(25);
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
      expect(await journaled()).toStrictEqual([
        'Maximum active players changed from 30 active players to 25 active players. The new value applies from now on. What to do: nothing.',
      ]);
    });

    it('[TRV-35] records no recalculation for the value already in force, which changes nothing', async () => {
      const { saveParameter } = await load();

      const state = await saveParameter(
        NOTHING_SENT,
        form({ key: POSSIBLE, version: '0', value: '2' }),
      );

      expect(state).toStrictEqual({ saved: true });
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
      expect(await journaled()).toStrictEqual([]);
    });

    it('[CL-IHM-18] answers a stale version with the setting as it now stands, written as the registry writes it, and saves nothing', async () => {
      const { saveParameter } = await load();
      await savedElsewhere(POSSIBLE, 3);

      const state = await saveParameter(
        NOTHING_SENT,
        form({ key: POSSIBLE, version: '0', value: '2.5' }),
      );

      expect(state).toStrictEqual({
        current: { version: 1, written: '3 times the expected noise' },
      });
      expect(await getParam(db, POSSIBLE)).toBe(3);
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
      expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('[CL-IHM-18] [CL-TRV-16] answers a stale form whose value breaks a bound with another parameter with the setting as it now stands', async () => {
      const { saveParameter } = await load();
      await savedElsewhere('players.indicativeMin', 15);

      const state = await saveParameter(
        NOTHING_SENT,
        form({ key: 'players.indicativeMin', version: '0', value: '40' }),
      );

      expect(state).toStrictEqual({ current: { version: 1, written: '15 active players' } });
    });

    it('[TRV-35] reads the two ends of a time range and an empty switch as off', async () => {
      const { saveParameter } = await load('2');

      const range = await saveParameter(
        NOTHING_SENT,
        form({ key: 'notifications.quietHours', version: '0', value: '22:00', end: '07:00' }),
      );
      const toggle = await saveParameter(
        NOTHING_SENT,
        form({ key: 'imports.linkCheckEnabled', version: '0' }),
      );

      expect([range, toggle]).toStrictEqual([{ saved: true }, { saved: true }]);
      expect(await getParam(db, 'notifications.quietHours')).toStrictEqual({
        start: '22:00',
        end: '07:00',
      });
      expect(await getParam(db, 'imports.linkCheckEnabled')).toBe(false);
    });

    it.each([
      ['a key of no parameter', { key: 'players.unknown', version: '0', value: '3' }],
      ['a value set under Display', { key: 'display.timeZone', version: '0', value: 'Asia/Tokyo' }],
      ['the valueless criterion switch', { key: 'taxonomy.switchedOffCriterion', version: '0' }],
      [
        'a Lot 2 parameter while only Lot 1 runs',
        { key: 'players.exposureWindowDays', version: '0', value: '45' },
      ],
      ['an unreadable version', { key: 'players.maxActive', version: 'first', value: '25' }],
    ])('[CL-IHM-23] [CL-TRV-17] saves nothing for %s', async (_case, fields) => {
      const { saveParameter } = await load();

      expect(await saveParameter(NOTHING_SENT, form(fields))).toStrictEqual(NOT_SAVED);
      expect(await getParam(db, 'display.timeZone')).toBe('Europe/Paris');
      expect(await getParam(db, 'players.exposureWindowDays')).toBe(30);
      expect(await getParam(db, 'players.maxActive')).toBe(30);
      expect(await journaled()).toStrictEqual([]);
    });

    it('[CL-IHM-23] saves a Lot 2 parameter once Lot 2 runs', async () => {
      const { saveParameter } = await load('2');

      expect(
        await saveParameter(
          NOTHING_SENT,
          form({ key: 'players.exposureWindowDays', version: '0', value: '45' }),
        ),
      ).toStrictEqual({ saved: true });
      expect(await getParam(db, 'players.exposureWindowDays')).toBe(45);
    });

    it('[TRV-58] sends a device without a session back to the screen, and saves nothing', async () => {
      const { saveParameter } = await load();
      harness.requireSession.mockResolvedValue({ ok: false, error: { kind: 'no_session' } });

      await expect(
        saveParameter(NOTHING_SENT, form({ key: 'players.maxActive', version: '0', value: '25' })),
      ).rejects.toMatchObject({ to: '/settings/parameters' });
      expect(await getParam(db, 'players.maxActive')).toBe(30);
    });

    it('[TRV-35] says that nothing was saved when the database does not answer', async () => {
      const { saveParameter } = await load();
      harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'not_configured' } });

      expect(
        await saveParameter(
          NOTHING_SENT,
          form({ key: 'players.maxActive', version: '0', value: '25' }),
        ),
      ).toStrictEqual(NOT_SAVED);
    });
  });

  describe('restoreDefault', () => {
    it('[TRV-35] [CL-TRV-12] [CA-TRV-11] restores a quota limit to "not entered", journaled with both values', async () => {
      const { restoreDefault } = await load();
      await savedElsewhere('quotas.statsSource.requestsPerDay', 1000);

      const state = await restoreDefault(
        NOTHING_SENT,
        form({ key: 'quotas.statsSource.requestsPerDay', version: '1' }),
      );

      expect(state).toStrictEqual({ saved: true });
      expect(await getParam(db, 'quotas.statsSource.requestsPerDay')).toBeNull();
      const [entry] = await journaled();
      expect(entry).toBe(
        'Quota limits per service — the stats source, requests a day went back to its default value, not set; it was 1,000 requests. The default value applies from now on. What to do: nothing.',
      );
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
      expect(harness.refresh).toHaveBeenCalledOnce();
    });

    it('[TRV-35] [IHM-37] restores the default of a calculation parameter with its full recalculation, started after the commit', async () => {
      const { restoreDefault } = await load();
      await savedElsewhere(POSSIBLE, 3);

      const state = await restoreDefault(NOTHING_SENT, form({ key: POSSIBLE, version: '1' }));

      expect(state).toStrictEqual({ saved: true });
      expect(await getParam(db, POSSIBLE)).toBe(2);
      expect(await recalculations()).toStrictEqual({
        jobs: [{ scope: 'full', cause: 'parameter_change' }],
        runs: [{ task: 'recalculation', trigger: 'on_demand' }],
      });
    });

    it('[TRV-35] records no recalculation for a parameter already at its default', async () => {
      const { restoreDefault } = await load();

      expect(
        await restoreDefault(NOTHING_SENT, form({ key: POSSIBLE, version: '0' })),
      ).toStrictEqual({ saved: true });
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
    });

    it('[CL-TRV-16] refuses a default that breaks a bound with another parameter, saying why', async () => {
      const { restoreDefault } = await load();
      await savedElsewhere('players.indicativeMin', 5);
      await savedElsewhere('players.maxActive', 10);

      const state = await restoreDefault(
        NOTHING_SENT,
        form({ key: 'players.indicativeMin', version: '1' }),
      );

      expect(state).toStrictEqual({
        message: `${MINIMUM_BOUNDS} Maximum active players is 10 active players.`,
      });
      expect(await getParam(db, 'players.indicativeMin')).toBe(5);
    });

    it('[CL-IHM-18] answers a stale version with the setting as it now stands', async () => {
      const { restoreDefault } = await load();
      await savedElsewhere(POSSIBLE, 3);

      expect(
        await restoreDefault(NOTHING_SENT, form({ key: POSSIBLE, version: '0' })),
      ).toStrictEqual({
        current: { version: 1, written: '3 times the expected noise' },
      });
      expect(await getParam(db, POSSIBLE)).toBe(3);
      expect(await recalculations()).toStrictEqual({ jobs: [], runs: [] });
    });
  });
});
