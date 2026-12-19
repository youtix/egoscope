import { describe, expect, it } from 'vitest';

import { announcement } from './announcement';

import type { WrittenSchedules } from './announcement';

// The default clock times, as the parameters write them, in Lot 1 and in Lot 2.
const LOT_1: WrittenSchedules = {
  'scheduler.statsUpdateTime': '15:00',
  'scheduler.statsUpdateCutoff': '20:00',
  'scheduler.purgeTime': '04:00',
  'backups.weekday': 'Monday',
  'backups.time': '05:00',
};
const LOT_2: WrittenSchedules = { ...LOT_1, 'collection.times': '16:30 and 23:00' };
const REMINDER = 'The collection times set the share of tracked cases recorded before tip-off.';

describe('announcement', () => {
  it('[TRV-27] [CL-IHM-04] names each clock time of Lot 1 in the new zone, without the reminder of Lot 2', () => {
    expect(announcement(LOT_1, 'America/New_York')).toStrictEqual({
      lines: [
        'Schedule and statistics update from 15:00, with its cut-off at 20:00 New York time',
        'Data purge at 04:00 New York time',
        'Backup Monday at 05:00 New York time',
      ],
      reminder: undefined,
    });
  });

  it('[CA-TRV-40] [CL-TRV-09] names both collection times in the new zone, and recalls what they set', () => {
    expect(announcement(LOT_2, 'America/New_York')).toStrictEqual({
      lines: [
        'Schedule and statistics update from 15:00, with its cut-off at 20:00 New York time',
        'Data purge at 04:00 New York time',
        'Backup Monday at 05:00 New York time',
        'News collection at 16:30 and 23:00 New York time',
        'Event detection after each news collection',
      ],
      reminder: REMINDER,
    });
  });

  it('[TRV-27] writes the values it is given, never its own, and names a zone without a city by its offset', () => {
    const changed: WrittenSchedules = {
      'scheduler.statsUpdateTime': '14:00',
      'scheduler.statsUpdateCutoff': '21:30',
      'scheduler.purgeTime': '03:15',
      'backups.weekday': 'every day',
      'backups.time': '06:45',
      'collection.times': '07:00',
    };

    expect(announcement(changed, 'Etc/GMT+5').lines).toStrictEqual([
      'Schedule and statistics update from 14:00, with its cut-off at 21:30 UTC-05:00 time',
      'Data purge at 03:15 UTC-05:00 time',
      'Backup every day at 06:45 UTC-05:00 time',
      'News collection at 07:00 UTC-05:00 time',
      'Event detection after each news collection',
    ]);
  });

  it.each([
    [
      'the start of the statistics update',
      'scheduler.statsUpdateTime',
      'Schedule and statistics update',
    ],
    ['its cut-off', 'scheduler.statsUpdateCutoff', 'Schedule and statistics update'],
    ['the time of the purge', 'scheduler.purgeTime', 'Data purge'],
    ['the day of the backup', 'backups.weekday', 'Backup'],
    ['the time of the backup', 'backups.time', 'Backup'],
  ] as const)('[TRV-27] leaves out a schedule without %s', (_, key, task) => {
    const others = Object.fromEntries(Object.entries(LOT_2).filter(([written]) => written !== key));

    const { lines } = announcement(others, 'Europe/Paris');

    expect(lines).toHaveLength(4);
    expect(lines.filter((line) => line.startsWith(task))).toStrictEqual([]);
  });
});
