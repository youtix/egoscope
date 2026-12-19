import { describe, expect, it } from 'vitest';

import { JOURNAL_ENTRY_CATEGORIES } from '@/lib/journal';
import { toEpochMs, toIsoDate } from '@/lib/time';

import {
  cursorOf,
  cursorParam,
  entryDetailsHref,
  exportHref,
  guardedPath,
  identifierOf,
  listedCategories,
  listHref,
  readAddress,
} from './schema';

// 18 November 2026 at 11:00 UTC, the instant of a page's last entry, and that entry.
const LAST_SHOWN = { occurredAt: toEpochMs(Date.UTC(2026, 10, 18, 11)), id: 42 };
const LAST_SHOWN_PARAM = '2026-11-18T11:00:00.000Z_42';
const LOT_1 = listedCategories(1);
const NO_FILTER = { category: '', from: '', to: '', details: false };

describe('the address of the journal', () => {
  it('[IHM-38] [TEL-34] offers every category of the closed list, the Telegram messages only while Lot 2 is active', () => {
    expect(listedCategories(2)).toStrictEqual(JOURNAL_ENTRY_CATEGORIES);
    expect(LOT_1).toStrictEqual(
      JOURNAL_ENTRY_CATEGORIES.filter((category) => category !== 'telegram_message'),
    );
    expect(LOT_1).toHaveLength(10);
  });

  it('[IHM-38] reads the category, the days of the period, the technical-details mark and the page', () => {
    const address = readAddress(
      {
        category: 'incident',
        from: '2026-11-01',
        to: '2026-11-30',
        details: 'on',
        after: LAST_SHOWN_PARAM,
      },
      LOT_1,
    );

    expect(address).toStrictEqual({
      values: { category: 'incident', from: '2026-11-01', to: '2026-11-30', details: true },
      category: 'incident',
      period: { from: toIsoDate('2026-11-01'), to: toIsoDate('2026-11-30') },
      after: LAST_SHOWN,
      errors: {},
    });
  });

  it('[IHM-38] applies no filter for an empty address, every bound of the period open', () => {
    expect(readAddress({}, LOT_1)).toStrictEqual({
      values: NO_FILTER,
      category: null,
      period: { from: null, to: null },
      after: null,
      errors: {},
    });
  });

  it('[IHM-38] [TEL-34] refuses a category outside the list, a Lot 2 one in Lot 1 included, with its field error, and keeps what the owner wrote', () => {
    const unknown = readAddress({ category: 'gossip' }, LOT_1);
    const lot2 = readAddress({ category: 'telegram_message' }, LOT_1);

    expect([unknown.category, unknown.values.category, unknown.errors]).toStrictEqual([
      null,
      'gossip',
      { category: 'This category is not in the list: choose one in the field.' },
    ]);
    expect(lot2.errors).toStrictEqual({
      category: 'This category is not in the list: choose one in the field.',
    });
    expect(readAddress({ category: 'telegram_message' }, listedCategories(2)).category).toBe(
      'telegram_message',
    );
  });

  it('[IHM-49] refuses an unreadable day and a period that ends before it starts, and applies no period then', () => {
    const unreadable = readAddress({ from: '18/11/2026', to: '2026-02-30' }, LOT_1);
    const reversed = readAddress({ from: '2026-11-20', to: '2026-11-18' }, LOT_1);

    expect([unreadable.period, unreadable.errors]).toStrictEqual([
      { from: null, to: null },
      {
        from: 'This date cannot be read: choose a day in the field.',
        to: 'This day does not exist: choose another day.',
      },
    ]);
    expect(reversed.errors).toStrictEqual({
      to: 'The last day is before the first day: choose the first day or a later one.',
    });
    expect(reversed.values).toStrictEqual({ ...NO_FILTER, from: '2026-11-20', to: '2026-11-18' });
  });

  it('[IHM-38] gives the newest entries for a page that cannot be read, and says so', () => {
    for (const after of ['soon', '2026-11-18_42', `${LAST_SHOWN_PARAM.slice(0, -3)}_0`]) {
      expect(readAddress({ after }, LOT_1)).toMatchObject({
        after: null,
        errors: { after: 'The page asked for cannot be read: the newest entries are shown.' },
      });
    }
  });

  it('[IHM-38] reads a repeated parameter as none', () => {
    expect(
      readAddress({ category: ['incident', 'task_pass'], details: ['on', 'on'] }, LOT_1),
    ).toMatchObject({
      values: NO_FILTER,
      errors: {},
    });
  });

  it('[IHM-38] writes the cursor of a page as its instant in ISO 8601 and its entry, and reads it back', () => {
    expect(cursorParam(LAST_SHOWN)).toBe(LAST_SHOWN_PARAM);
    expect(cursorOf(LAST_SHOWN_PARAM)).toStrictEqual(LAST_SHOWN);
    expect(cursorOf('42')).toBeNull();
    expect(cursorOf('2026-11-18T11:00:00.000Z')).toBeNull();
  });

  it('[CL-IHM-19] reads an identifier only as the database writes one, up to the largest an integer column holds', () => {
    expect(
      ['1', '2147483647', '0', '07', '2147483648', '1.5', 'abc', ''].map((text) =>
        identifierOf(text),
      ),
    ).toStrictEqual([1, 2_147_483_647, null, null, null, null, null, null]);
  });

  it('[IHM-38] writes the address of a page with the filter it keeps, and of the page after a cursor', () => {
    const values = { category: 'incident', from: '2026-11-01', to: '', details: true };

    expect(listHref(values)).toBe('/journal?category=incident&from=2026-11-01&to=&details=on');
    expect(listHref({ ...values, details: false }, LAST_SHOWN)).toBe(
      `/journal?category=incident&from=2026-11-01&to=&after=${encodeURIComponent(LAST_SHOWN_PARAM)}`,
    );
  });

  it('[TRV-49] [TRV-44] downloads the export of a period with both its days, with the technical details when they are shown, and none while a day is open', () => {
    const november = { from: toIsoDate('2026-11-01'), to: toIsoDate('2026-11-30') };

    expect(exportHref(november, false)).toBe('/api/exports/journal?from=2026-11-01&to=2026-11-30');
    expect(exportHref(november, true)).toBe(
      '/api/exports/journal?from=2026-11-01&to=2026-11-30&details=1',
    );
    expect(exportHref({ ...november, to: null }, false)).toBeNull();
    expect(exportHref({ ...november, from: null }, false)).toBeNull();
  });

  it('[IHM-51] [IHM-10] guards the path of the entry that the address names, and the journal otherwise', () => {
    expect(guardedPath({ entry: '5' })).toBe('/journal?entry=5');
    expect(guardedPath({ entry: 'abc' })).toBe('/journal');
    expect(guardedPath({})).toBe('/journal');
    expect(entryDetailsHref(5)).toBe('/journal?entry=5&details=on');
  });
});
