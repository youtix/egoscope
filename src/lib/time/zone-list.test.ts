import { describe, expect, it, vi } from 'vitest';

import { listTimeZones } from './zone-list';
import { isTimeZone } from './zones';

describe('listTimeZones', () => {
  it('[IHM-14] lists every zone of the runtime, Paris and New York among them, and UTC once', () => {
    const zones = listTimeZones();

    expect(zones).toContain('Europe/Paris');
    expect(zones).toContain('America/New_York');
    expect(zones.filter((zone) => zone === 'UTC')).toStrictEqual(['UTC']);
    expect(zones.length).toBeGreaterThanOrEqual(Intl.supportedValuesOf('timeZone').length);
    expect(zones.every((zone) => isTimeZone(zone))).toBe(true);
  });

  it('[IHM-14] adds UTC when the runtime leaves it out, and keeps only the names that are zones', () => {
    vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue([
      'Europe/Paris',
      'Europe/Atlantis',
      'America/New_York',
    ]);

    expect(listTimeZones()).toStrictEqual(['America/New_York', 'Europe/Paris', 'UTC']);
  });

  it('[IHM-14] sorts by code units, whatever a locale would say', () => {
    vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue([
      'Etc/GMT-1',
      'europe/paris',
      'Etc/GMT+1',
      'UTC',
      'Africa/Abidjan',
    ]);

    // "+" comes before "-", and every capital before a small letter.
    expect(listTimeZones()).toStrictEqual([
      'Africa/Abidjan',
      'Etc/GMT+1',
      'Etc/GMT-1',
      'UTC',
      'europe/paris',
    ]);
  });
});
