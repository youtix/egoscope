import { describe, expect, it, vi } from 'vitest';

import { listTimeZones } from '@/lib/time';

import { zoneChoices } from './zone-choices';

// The runtime lists one of the two names of India's zone: the other is its alias.
const INDIA = listTimeZones().includes('Asia/Kolkata') ? 'Asia/Kolkata' : 'Asia/Calcutta';
const INDIA_ALIAS = INDIA === 'Asia/Kolkata' ? 'Asia/Calcutta' : 'Asia/Kolkata';

/** The zones of `choices`, in their order. */
const valuesOf = (choices: ReturnType<typeof zoneChoices>): readonly string[] =>
  choices.options.map(({ value }) => value);

describe('zoneChoices', () => {
  it('[IHM-14] [CL-IHM-04] offers every zone, each named "<city> time" with its identifier, the zone in force chosen', () => {
    const choices = zoneChoices('Europe/Paris', undefined);

    expect(valuesOf(choices)).toStrictEqual(listTimeZones());
    expect(choices.options).toContainEqual({
      value: 'America/New_York',
      label: 'New York time, zone America/New_York',
    });
    expect(choices.options).toContainEqual({ value: 'UTC', label: 'UTC time, zone UTC' });
    expect(choices.preselected).toBe('Europe/Paris');
  });

  it('[CL-IHM-05] chooses at first the zone that the address asks for, the device zone of the offer', () => {
    expect(zoneChoices('Europe/Paris', 'America/New_York').preselected).toBe('America/New_York');
  });

  it.each([
    ['a name that is no zone', 'Europe/Atlantis'],
    ['an offset', '+02:00'],
    ['a zone given twice', ['America/New_York', 'Asia/Tokyo']],
  ])(
    '[CL-IHM-05] ignores %s in the address, silently, and chooses the zone in force',
    (_, requested) => {
      const choices = zoneChoices('Europe/Paris', requested);

      expect(choices.preselected).toBe('Europe/Paris');
      expect(valuesOf(choices)).toStrictEqual(listTimeZones());
    },
  );

  it('[IHM-14] [CL-IHM-05] lists a zone in force under an alias once, under its listed name, chosen', () => {
    const choices = zoneChoices(INDIA_ALIAS, undefined);

    expect(valuesOf(choices)).toStrictEqual(listTimeZones());
    expect(choices.preselected).toBe(INDIA);
  });

  it('[CL-IHM-05] chooses the listed name of a zone that the address asks for under an alias', () => {
    expect(zoneChoices('Europe/Paris', INDIA_ALIAS).preselected).toBe(INDIA);
  });

  it('[IHM-14] adds the zone in force and the one asked for when the runtime lists neither, in code-unit order', () => {
    vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['Europe/Paris', 'America/New_York']);

    const choices = zoneChoices('Asia/Tokyo', 'Pacific/Auckland');

    expect(valuesOf(choices)).toStrictEqual([
      'America/New_York',
      'Asia/Tokyo',
      'Europe/Paris',
      'Pacific/Auckland',
      'UTC',
    ]);
    expect(choices.preselected).toBe('Pacific/Auckland');
  });

  it('[IHM-14] adds a zone in code-unit order, where a language order would differ', () => {
    vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['Europe/Paris']);

    const choices = zoneChoices('Etc/GMT-5', 'Etc/GMT+5');

    expect(valuesOf(choices)).toStrictEqual(['Etc/GMT+5', 'Etc/GMT-5', 'Europe/Paris', 'UTC']);
    expect(choices.preselected).toBe('Etc/GMT+5');
  });
});
