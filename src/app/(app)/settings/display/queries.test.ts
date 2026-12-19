import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { listRegistry, setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { displaySettings } from './queries';

import type { Database } from '@/lib/db';
import type { Lot, OverridableKey, ParamValue } from '@/lib/params';

// The units of the parameters that set a clock time of a scheduled task in the owner's zone.
const LOCAL_TIME_UNITS: ReadonlySet<string> = new Set(['local time', 'local times']);
const SAVED_AT = toEpochMs(Date.UTC(2026, 10, 18, 9, 30));

describe('displaySettings', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves `value` as the value of `key`, over its first version. */
  async function save<K extends OverridableKey>(key: K, value: ParamValue<K>): Promise<void> {
    const restoreClock = installFakeClock(fixedClock(SAVED_AT));
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key, value, expectedVersion: 0 }),
    );
    restoreClock();
    expect(saved.ok).toBe(true);
  }

  it('[IHM-14] [IHM-44] [TRV-27] reads Paris time, no address and the default clock times of Lot 1', async () => {
    expect(await displaySettings(db, 1)).toStrictEqual({
      zone: { value: 'Europe/Paris', version: 0, written: 'Paris time', lastChangedAt: null },
      address: { value: '', version: 0, written: 'none', lastChangedAt: null },
      schedules: {
        'scheduler.statsUpdateTime': '15:00',
        'scheduler.statsUpdateCutoff': '20:00',
        'scheduler.purgeTime': '04:00',
        'backups.weekday': 'Monday',
        'backups.time': '05:00',
      },
    });
  });

  it('[TRV-27] [CA-TRV-40] [CL-TRV-09] adds the collection times while Lot 2 runs', async () => {
    const { schedules } = await displaySettings(db, 2);

    expect(schedules['collection.times']).toBe('16:30 and 23:00');
  });

  it.each([1, 2] satisfies Lot[])(
    '[TRV-27] reads, in Lot %i, exactly the parameters of a local clock time, and the weekday of the backup',
    async (lot) => {
      const rows = await listRegistry(db, lot);
      const localTimes = rows
        .filter(({ unit }) => LOCAL_TIME_UNITS.has(unit))
        .map(({ key }) => key);

      const { schedules } = await displaySettings(db, lot);

      expect(new Set(Object.keys(schedules))).toStrictEqual(
        new Set([...localTimes, 'backups.weekday']),
      );
    },
  );

  it('[TRV-27] reads each clock time from its own parameter, written for people', async () => {
    await save('scheduler.statsUpdateTime', '14:00');
    await save('scheduler.statsUpdateCutoff', '21:30');
    await save('scheduler.purgeTime', '03:15');
    await save('backups.weekday', 'every_day');
    await save('backups.time', '06:45');
    await save('collection.times', ['07:00', '12:00', '18:30']);

    const { schedules } = await displaySettings(db, 2);

    expect(schedules).toStrictEqual({
      'scheduler.statsUpdateTime': '14:00',
      'scheduler.statsUpdateCutoff': '21:30',
      'scheduler.purgeTime': '03:15',
      'backups.weekday': 'every day',
      'backups.time': '06:45',
      'collection.times': '07:00, 12:00 and 18:30',
    });
  });

  it('[IHM-14] [IHM-44] [CL-IHM-18] reads the saved zone and address, each with its version and last change', async () => {
    await save('display.timeZone', 'America/New_York');
    await save('display.researchToolUrl', 'https://research.example/start');

    const { zone, address } = await displaySettings(db, 1);

    expect({ zone, address }).toStrictEqual({
      zone: {
        value: 'America/New_York',
        version: 1,
        written: 'New York time',
        lastChangedAt: SAVED_AT,
      },
      address: {
        value: 'https://research.example/start',
        version: 1,
        written: 'https://research.example/start',
        lastChangedAt: SAVED_AT,
      },
    });
  });

  it('throws, a bug, when the registry it reads lists no display setting', async () => {
    // @ts-expect-error -- a lot before the first, whose registry lists nothing, which no caller can pass
    await expect(displaySettings(db, 0)).rejects.toThrow(
      'The registry of the active lot lists no display.timeZone.',
    );
  });
});
