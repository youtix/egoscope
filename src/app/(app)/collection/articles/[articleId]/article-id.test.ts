import { describe, expect, it, vi } from 'vitest';

import { articleIdOf } from './article-id';

describe('articleIdOf', () => {
  it('[CL-IHM-19] reads a whole number from 1 to the largest identifier of the column', () => {
    expect(['1', '42', '2147483647'].map((segment) => articleIdOf(segment))).toStrictEqual([
      1, 42, 2_147_483_647,
    ]);
  });

  it('[CL-IHM-19] names no article for a text that is not a whole number of at least 1', () => {
    expect(
      ['abc', '', '0', '-3', '1.5', '007', '1e3', ' 4', '4 ', '0x10'].map((segment) =>
        articleIdOf(segment),
      ),
    ).toStrictEqual(Array.from({ length: 10 }, () => null));
  });

  it('[CL-IHM-19] names no article beyond the identifier that the integer column holds', () => {
    expect(
      ['2147483648', '99999999999', '12345678901234567890'].map((segment) => articleIdOf(segment)),
    ).toStrictEqual([null, null, null]);
  });
});

/** The article that the address `segment` names in a build that serves `lot`. */
async function requestedIn(lot: '1' | '2', segment: string): Promise<number | null> {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { requestedArticleId } = await import('./article-id');
  return requestedArticleId(Promise.resolve({ articleId: segment }));
}

describe('requestedArticleId', () => {
  it('[IHM-16] names no article while the lot is 1, whatever the address says', async () => {
    await expect(requestedIn('1', '12')).resolves.toBeNull();
  });

  it('[CL-IHM-19] reads the article of the address in Lot 2, and none for an address that names none', async () => {
    await expect(requestedIn('2', '12')).resolves.toBe(12);
    await expect(requestedIn('2', 'abc')).resolves.toBeNull();
  });
});
