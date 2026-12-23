import { describe, expect, it } from 'vitest';

import { pageHref, readAddress } from './params';

const OPEN = { from: null, to: null };

describe('readAddress', () => {
  it('[DET-56] [IHM-18] reads no day and the first page from an empty address', () => {
    expect(readAddress({})).toStrictEqual({
      values: { from: '', to: '' },
      period: OPEN,
      page: 1,
      errors: {},
    });
  });

  it('[DET-56] [IHM-18] reads the two days of the period, the same day allowed, and the page', () => {
    expect(readAddress({ from: '2026-11-17', to: '2026-11-17', page: '3' })).toStrictEqual({
      values: { from: '2026-11-17', to: '2026-11-17' },
      period: { from: '2026-11-17', to: '2026-11-17' },
      page: 3,
      errors: {},
    });
  });

  it('[IHM-49] refuses each day that cannot be read or that does not exist, keeps what the owner wrote, and applies no day', () => {
    expect(readAddress({ from: '17/11/2026', to: '2026-02-30' })).toStrictEqual({
      values: { from: '17/11/2026', to: '2026-02-30' },
      period: OPEN,
      page: 1,
      errors: {
        from: 'This date cannot be read: choose a day in the field.',
        to: 'This day does not exist: choose another day.',
      },
    });
  });

  it('[IHM-49] refuses a last day before the first, and a day written twice', () => {
    expect(readAddress({ from: '2026-11-18', to: '2026-11-17' })).toMatchObject({
      period: OPEN,
      errors: { to: 'The last day is before the first day: choose the first day or a later one.' },
    });
    expect(readAddress({ from: ['2026-11-17', '2026-11-18'] })).toStrictEqual({
      values: { from: '', to: '' },
      period: OPEN,
      page: 1,
      errors: { from: 'This date cannot be read: choose a day in the field.' },
    });
  });

  it.each([['0'], ['-1'], ['1.5'], ['two'], ['9007199254740993']])(
    '[IHM-18] shows the first page for a page that is not a whole number of at least 1: %s',
    (page) => {
      expect(readAddress({ page }).page).toBe(1);
    },
  );
});

describe('pageHref', () => {
  it('[IHM-18] writes the address of a page with the period as the address wrote it', () => {
    expect(pageHref({ from: '2026-11-17', to: '' }, 2)).toBe(
      '/collection/detection-journal?from=2026-11-17&to=&page=2',
    );
  });
});
