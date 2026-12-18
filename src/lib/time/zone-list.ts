import { isTimeZone } from './zones';

// The zone that names no place, which the list of the runtime may leave out.
const UTC = 'UTC';

/** The order of the code units of two distinct names, which never depends on a locale. */
const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

/**
 * The zones that the owner may choose for the `display.timeZone` setting (IHM-14): every
 * zone that the runtime lists, `Intl.supportedValuesOf('timeZone')`, and `UTC`, each once
 * and each one that `isTimeZone` accepts, in code-unit order. The runtime lists one name
 * per zone; an alias of a listed zone, which the setting may hold, is not in the list, so
 * a screen finds it there with `isSameTimeZone`.
 */
export function listTimeZones(): readonly string[] {
  const listed = new Set([...Intl.supportedValuesOf('timeZone'), UTC]);
  return [...listed].filter((zone) => isTimeZone(zone)).toSorted(byCodeUnits);
}
