import { describe, expect, it, vi } from 'vitest';

const KEY_BYTES = 32;
// Ends with `c`: the secret one character off ends with `d`.
const SECRET = Buffer.alloc(KEY_BYTES, 7).toString('base64url');

/** `isAuthorized` as a server whose configuration holds `CRON_SECRET` loads it. */
async function withSecret() {
  vi.stubEnv('CRON_SECRET', SECRET);
  vi.resetModules();
  const { isAuthorized } = await import('./bearer');
  return isAuthorized;
}

describe('the bearer check of the tick', () => {
  it('[TRV-65] [CA-TRV-21] accepts exactly the header Bearer and the secret, and nothing that misses it by a character or a space', async () => {
    const isAuthorized = await withSecret();
    const headers = [
      `Bearer ${SECRET}`,
      null,
      '',
      SECRET,
      `Basic ${SECRET}`,
      `Bearer ${SECRET.slice(0, -1)}`,
      `Bearer ${SECRET.slice(0, -1)}d`,
      `Bearer ${SECRET}c`,
      `Bearer ${SECRET} `,
      ` Bearer ${SECRET}`,
      `Bearer  ${SECRET}`,
      'Bearer ',
    ];

    expect(headers.map((header) => isAuthorized(header))).toStrictEqual([
      true,
      ...headers.slice(1).map(() => false),
    ]);
  });
});
