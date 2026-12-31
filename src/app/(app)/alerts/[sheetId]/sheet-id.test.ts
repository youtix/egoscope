import { describe, expect, it, vi } from 'vitest';

import { sheetIdOf } from './sheet-id';

describe('sheetIdOf', () => {
  it('[CL-IHM-19] reads a whole number from 1 to the largest identifier of the column', () => {
    expect(['1', '12', '2147483647'].map((segment) => sheetIdOf(segment))).toStrictEqual([
      1, 12, 2_147_483_647,
    ]);
  });

  it('[CL-IHM-19] names no sheet for a text that is not a whole number of at least 1', () => {
    expect(
      ['abc', '', '0', '-1', '1.5', '007', '1e3', ' 4', '4 ', '0x10'].map((segment) =>
        sheetIdOf(segment),
      ),
    ).toStrictEqual(Array.from({ length: 10 }, () => null));
  });

  it('[CL-IHM-19] names no sheet beyond the identifier that the integer column holds', () => {
    expect(['2147483648', '99999999999'].map((segment) => sheetIdOf(segment))).toStrictEqual([
      null,
      null,
    ]);
  });
});

/** The sheet that the address `segment` names in a build that serves `lot`. */
async function requestedIn(lot: '1' | '2', segment: string): Promise<number | null> {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { requestedSheetId } = await import('./sheet-id');
  return requestedSheetId(Promise.resolve({ sheetId: segment }));
}

describe('requestedSheetId', () => {
  it('[IHM-16] names no sheet while the lot is 1, whatever the address says', async () => {
    await expect(requestedIn('1', '12')).resolves.toBeNull();
  });

  it('[CL-IHM-19] reads the sheet of the address in Lot 2, and none for an address that names none', async () => {
    await expect(requestedIn('2', '12')).resolves.toBe(12);
    await expect(requestedIn('2', 'abc')).resolves.toBeNull();
  });
});
