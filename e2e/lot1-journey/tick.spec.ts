// The scheduler's tick on the server of the Lot 1 journey, the only hermetic server that holds
// its secret. Temporary: the base of the Lot 1 journey takes these two requests over and deletes
// this file, since an accepted tick runs a pass, which writes into the database that the journey
// must find empty.
import { TEST_CRON_SECRET } from '../fixtures/hermetic-server';
import { expect, test } from '../fixtures/test';

const TICK = '/api/tick';
const ACCEPTED = 202;
const UNAUTHORIZED = 401;

test.describe('the tick of the scheduler', () => {
  test('[TRV-65] refuses a tick posted without the secret', async ({ request }) => {
    const answer = await request.post(TICK);

    expect(answer.status()).toBe(UNAUTHORIZED);
  });

  test('[TRV-65] accepts a tick posted with the secret', async ({ request }) => {
    const answer = await request.post(TICK, {
      headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
    });

    expect(answer.status()).toBe(ACCEPTED);
  });
});
