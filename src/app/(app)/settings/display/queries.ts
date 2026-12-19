import 'server-only';

import { listRegistry, storedValueOf } from '@/lib/params';

import { SCHEDULE_KEYS } from './announcement';

import type { ScheduleKey, WrittenSchedules } from './announcement';
import type { StandingSetting } from './form-fields';
import type { Executor, Lot, ParameterKey, RegistryRow, Setting } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

/**
 * A setting of the screen, written as the registry writes it, with the instant of its last
 * change, or null when it never changed.
 */
type DisplaySetting = StandingSetting & Readonly<{ lastChangedAt: EpochMs | null }>;

/** What the display settings show (IHM-14, IHM-44, TRV-27). */
export type DisplaySettings = Readonly<{
  zone: DisplaySetting;
  address: DisplaySetting;
  schedules: WrittenSchedules;
}>;

type DisplayKey = 'display.timeZone' | 'display.researchToolUrl';

const isScheduleKey = (key: ParameterKey): key is ScheduleKey =>
  SCHEDULE_KEYS.some((scheduleKey) => scheduleKey === key);

/** The setting of `key` among `settings`, which the registry lists in every lot. */
function displaySetting(
  settings: ReadonlyMap<ParameterKey, Setting>,
  key: DisplayKey,
): DisplaySetting {
  const setting = settings.get(key);
  if (setting === undefined) {
    throw new Error(`The registry of the active lot lists no ${key}.`);
  }
  return {
    value: storedValueOf(key, setting.value),
    version: setting.version,
    written: setting.written,
    lastChangedAt: setting.lastChangedAt,
  };
}

/** The settings of the rows that hold a value, by key. */
const settingsOf = (rows: readonly RegistryRow[]): ReadonlyMap<ParameterKey, Setting> =>
  new Map(rows.flatMap(({ key, setting }) => (setting === null ? [] : [[key, setting] as const])));

/**
 * The display settings of `lot`, the active lot, in the two reads of the registry (IHM-14,
 * IHM-44, TRV-27): the owner's zone and the research tool address, each with the version a
 * save sends back (CL-IHM-18), its written form and its last change; and the clock times
 * that the zone moves, every one read from its parameter, written for people, those of Lot 2
 * only while it runs.
 */
export async function displaySettings(db: Executor, lot: Lot): Promise<DisplaySettings> {
  const rows = await listRegistry(db, lot);
  const settings = settingsOf(rows);
  const schedules: WrittenSchedules = Object.fromEntries(
    rows.flatMap(({ key, setting }) =>
      setting !== null && isScheduleKey(key) ? [[key, setting.written]] : [],
    ),
  );
  return {
    zone: displaySetting(settings, 'display.timeZone'),
    address: displaySetting(settings, 'display.researchToolUrl'),
    schedules,
  };
}
