import { formatZoneName } from '@/lib/time';
import { sentence } from '@/lib/wording';

// The parameters that set the clock times of the scheduled tasks in the owner's zone, which
// move with it (TRV-27, module map section 6): the statistics update and its cut-off, the
// purge, the backup's day and time, and in Lot 2 the collection, which detection follows.
export const SCHEDULE_KEYS = [
  'scheduler.statsUpdateTime',
  'scheduler.statsUpdateCutoff',
  'scheduler.purgeTime',
  'backups.weekday',
  'backups.time',
  'collection.times',
] as const;

export type ScheduleKey = (typeof SCHEDULE_KEYS)[number];

/** The value in force of each schedule parameter of the active lot, written for people ("15:00", "Monday"). */
export type WrittenSchedules = Readonly<Partial<Record<ScheduleKey, string>>>;

/** What the announcement of a new zone says: one line per schedule, and the reminder of Lot 2. */
export type Announcement = Readonly<{ lines: readonly string[]; reminder: string | undefined }>;

/**
 * The announcement of a change of the owner's zone to `zone`, before it is saved (TRV-27,
 * CA-TRV-40, CL-IHM-05): each scheduled task, named by its label of glossary section 9.1,
 * keeps its clock times, now named in the new zone, "Data purge at 04:00 New York time",
 * from the values in force of `schedules`; and while Lot 2 is active, both collection times
 * (CL-TRV-09), then the detection that follows each, with the reminder that they set the
 * share of tracked cases recorded before tip-off.
 */
export function announcement(schedules: WrittenSchedules, zone: string): Announcement {
  const name = formatZoneName(zone);
  const {
    'scheduler.statsUpdateTime': start,
    'scheduler.statsUpdateCutoff': cutoff,
    'scheduler.purgeTime': purge,
    'backups.weekday': day,
    'backups.time': backup,
    'collection.times': times,
  } = schedules;
  const lines = [
    start !== undefined &&
      cutoff !== undefined &&
      sentence('interface.statisticsUpdateSchedule', { start, cutoff, zone: name }),
    purge !== undefined && sentence('interface.purgeSchedule', { time: purge, zone: name }),
    day !== undefined &&
      backup !== undefined &&
      sentence('interface.backupSchedule', { day, time: backup, zone: name }),
    times !== undefined && sentence('interface.collectionSchedule', { times, zone: name }),
    times !== undefined && sentence('interface.detectionSchedule'),
  ];
  return {
    lines: lines.filter((line) => line !== false),
    reminder: times === undefined ? undefined : sentence('interface.collectionTimesReminder'),
  };
}
