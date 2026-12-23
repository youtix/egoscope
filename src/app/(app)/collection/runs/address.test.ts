import { describe, expect, it } from 'vitest';

import { listHref, readAddress } from './address';

// The identifiers of the sources that the filter offers.
const SOURCE_IDS = [4, 17];

describe('readAddress', () => {
  it('[COL-49] [CL-COL-07] reads the source, the origin, the days of the period and the page that the address asks for', () => {
    const address = readAddress(
      { source: '17', origin: 'on_demand', from: '2026-11-02', to: '2026-11-08', page: '3' },
      SOURCE_IDS,
    );

    expect(address).toStrictEqual({
      values: { source: '17', origin: 'on_demand', from: '2026-11-02', to: '2026-11-08' },
      sourceId: 17,
      origin: 'on_demand',
      period: { from: '2026-11-02', to: '2026-11-08' },
      page: 3,
      errors: {},
    });
  });

  it('[COL-49] applies no filter and shows the first page for an address without parameters', () => {
    expect(readAddress({}, SOURCE_IDS)).toStrictEqual({
      values: { source: '', origin: '', from: '', to: '' },
      sourceId: null,
      origin: null,
      period: { from: null, to: null },
      page: 1,
      errors: {},
    });
  });

  it('[CL-COL-07] offers both origins and the catch-up mark, and no other choice', () => {
    expect(
      ['scheduled', 'on_demand', 'with_catch_up', 'catch_up'].map(
        (origin) => readAddress({ origin }, SOURCE_IDS).origin,
      ),
    ).toStrictEqual(['scheduled', 'on_demand', 'with_catch_up', null]);
  });

  it('[IHM-49] refuses a source and an origin that the filter does not offer, and applies neither', () => {
    const address = readAddress({ source: '5', origin: 'weekly' }, SOURCE_IDS);

    expect(address.sourceId).toBeNull();
    expect(address.origin).toBeNull();
    expect(address.errors).toStrictEqual({
      source: 'This source is not in the list: choose one of the sources offered.',
      origin: 'This origin is not in the list: choose one of the origins offered.',
    });
  });

  it('[IHM-49] refuses each unreadable day of the period with its sentence, and applies no period', () => {
    const address = readAddress({ from: '2026-02-30', to: 'soon' }, SOURCE_IDS);

    expect(address.period).toStrictEqual({ from: null, to: null });
    expect(address.errors).toStrictEqual({
      from: 'This day does not exist: choose another day.',
      to: 'This date cannot be read: choose a day in the field.',
    });
  });

  it('[IHM-49] refuses a repeated day of the period, which no field sends, and applies no period', () => {
    const address = readAddress(
      { from: ['2026-11-02', '2026-11-03'], to: ['2026-11-08', '2026-11-09'] },
      SOURCE_IDS,
    );

    expect(address.values).toMatchObject({ from: '', to: '' });
    expect(address.period).toStrictEqual({ from: null, to: null });
    expect(address.errors).toStrictEqual({
      from: 'This date cannot be read: choose a day in the field.',
      to: 'This date cannot be read: choose a day in the field.',
    });
  });

  it('[IHM-18] shows the first page for a page that is not a whole number of at least 1, or repeated', () => {
    expect(
      ['0', '-2', '1.5', 'two', '1234567', '000012'].map(
        (page) => readAddress({ page }, SOURCE_IDS).page,
      ),
    ).toStrictEqual([1, 1, 1, 1, 1, 1]);
    expect(readAddress({ page: '999999' }, SOURCE_IDS).page).toBe(999_999);
    expect(readAddress({ page: ['2', '3'], source: ['4', '17'] }, SOURCE_IDS)).toMatchObject({
      page: 1,
      sourceId: null,
      errors: {},
    });
  });
});

describe('listHref', () => {
  it('[IHM-18] writes the filter as the form sends it, with the page', () => {
    expect(listHref({ source: '4', origin: 'with_catch_up', from: '2026-11-02', to: '' }, 2)).toBe(
      '/collection/runs?source=4&origin=with_catch_up&from=2026-11-02&to=&page=2',
    );
  });
});
