import { formatZoneName, isSameTimeZone, isTimeZone, listTimeZones } from '@/lib/time';
import { sentence } from '@/lib/wording';

import type { SelectOption } from '@/lib/ui';

/** The zones of the list of the display settings, and the one chosen at first. */
export type ZoneChoices = Readonly<{ options: readonly SelectOption[]; preselected: string }>;

// The names are distinct, so no two compare equal; code units, as listTimeZones orders them.
const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

/**
 * `zones` with `zone`, and the name it has there: its own, or the name of a listed zone that
 * is the same zone under another name, an alias (CL-IHM-05); a zone that no listed name is
 * joins the list in code-unit order, so that it is never listed twice.
 */
function including(zones: readonly string[], zone: string): readonly [readonly string[], string] {
  const listed =
    zones.find((name) => name === zone) ?? zones.find((name) => isSameTimeZone(name, zone));
  return listed === undefined ? [[...zones, zone].toSorted(byCodeUnits), zone] : [zones, listed];
}

/**
 * The choices of the owner's zone (IHM-14): every zone of the time-zone database, each
 * named "<city> time" with its identifier, "New York time, zone America/New_York"
 * (CL-IHM-04), the zone in force always among them; chosen at first, the zone that the
 * offer of the device's zone asks for in the address, `requested`, when it is a zone
 * (CL-IHM-05), and otherwise, silently, the zone in force.
 */
export function zoneChoices(
  inForce: string,
  requested: string | string[] | undefined,
): ZoneChoices {
  const [withInForce] = including(listTimeZones(), inForce);
  const asked = typeof requested === 'string' && isTimeZone(requested) ? requested : inForce;
  const [zones, preselected] = including(withInForce, asked);
  return {
    options: zones.map((zone) => ({
      value: zone,
      label: sentence('interface.zoneOption', { name: formatZoneName(zone), zone }),
    })),
    preselected,
  };
}
