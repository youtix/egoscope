import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';

import { importAddressOf } from './import-address';

import type { ImportAddress } from './import-address';

const MAX_IDENTIFIER = 2_147_483_647;
const MALFORMED = [
  '',
  '0',
  '-1',
  '+1',
  '01',
  ' 1',
  '1 ',
  '1.5',
  '1e3',
  'seven',
  '2147483648',
  '10000000000',
];

/** What `importAddressOf` reads in an address that `paths` built, as Next.js hands it over. */
function readBack(address: string): ImportAddress | null {
  const url = new URL(address, 'https://app.example');
  const segment = /^\/backtests\/(?<requestId>[^/]+)\/import$/u.exec(url.pathname);
  return importAddressOf(
    segment?.groups?.['requestId'] ?? '',
    Object.fromEntries(url.searchParams),
  );
}

describe('importAddressOf', () => {
  it('[IHM-17] reads the request of the address, and no saved import without the parameter', () => {
    expect(importAddressOf('7', {})).toStrictEqual({ requestId: 7, importId: null });
    expect(importAddressOf('7', { import: undefined, page: '2' })).toStrictEqual({
      requestId: 7,
      importId: null,
    });
  });

  it('[IHM-17] reads both bounds of an identifier', () => {
    expect(importAddressOf('1', { import: '2147483647' })).toStrictEqual({
      requestId: 1,
      importId: MAX_IDENTIFIER,
    });
    expect(importAddressOf('2147483647', { import: '1' })).toStrictEqual({
      requestId: MAX_IDENTIFIER,
      importId: 1,
    });
  });

  it.each(MALFORMED)('[CL-IHM-19] names nothing for the malformed identifier "%s"', (written) => {
    expect(importAddressOf(written, {})).toBeNull();
    expect(importAddressOf(written, { import: '42' })).toBeNull();
    expect(importAddressOf('7', { import: written })).toBeNull();
  });

  it('[CL-IHM-19] names nothing for a repeated parameter', () => {
    expect(importAddressOf('7', { import: ['42', '43'] })).toBeNull();
    expect(importAddressOf('7', { import: ['42'] })).toBeNull();
  });

  it('[IHM-17] reads back the addresses that the paths of the screen and of its summary write', () => {
    expect(readBack(paths.importResult(7))).toStrictEqual({ requestId: 7, importId: null });
    expect(readBack(paths.importSummary(7, 42))).toStrictEqual({ requestId: 7, importId: 42 });
    expect(readBack(paths.importSummary(MAX_IDENTIFIER, MAX_IDENTIFIER))).toStrictEqual({
      requestId: MAX_IDENTIFIER,
      importId: MAX_IDENTIFIER,
    });
  });
});
