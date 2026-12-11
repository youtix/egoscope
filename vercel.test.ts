import { describe, expect, it } from 'vitest';

import vercel from './vercel.json';

describe('vercel.json', () => {
  it('runs every function in fra1, Frankfurt, next to the database', () => {
    expect(vercel.regions).toStrictEqual(['fra1']);
  });

  it('[TRV-25] wakes the protected tick every 15 minutes as the backstop of the primary caller, its one schedule', () => {
    expect(vercel.schedules).toStrictEqual({
      'tick-backstop': { schedule: '*/15 * * * *', path: '/api/tick', requestMethod: 'POST' },
    });
  });
});
