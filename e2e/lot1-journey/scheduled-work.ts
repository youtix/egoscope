// Stand-in, replaced by PT-lot1-journey: the scheduler posts one tick, whose work nobody waits
// for, since the player to read is seeded with their figures already calculated.
import { TEST_CRON_SECRET } from '../fixtures/hermetic-server';
import { expect } from '../fixtures/test';

import type { APIRequestContext } from '@playwright/test';

const TICK = '/api/tick';
const ACCEPTED = 202;
const UNAUTHORIZED = 401;

/** Posts a tick without the secret, which the app refuses, then with it, which it accepts (TRV-65). */
export async function runScheduledWork(request: APIRequestContext): Promise<void> {
  const refused = await request.post(TICK);
  expect(refused.status()).toBe(UNAUTHORIZED);

  const accepted = await request.post(TICK, {
    headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
  });
  expect(accepted.status()).toBe(ACCEPTED);
}
