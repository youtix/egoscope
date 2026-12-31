import { instanceKey } from './instances';
import { expect, test } from './sweep-test';

// Two per-caller scenarios, each of which names its player with the key.
const OWN_REQUEST_TO_DO = 'own-request-to-do';
const OWN_PLAYER_WITH_CASES = 'own-player-with-cases';

test.describe('the rows that the tests of a worker share', () => {
  test('carry the key of the worker, not that of the test', ({ instance }) => {
    const { workerIndex } = test.info();

    expect(instance.key).toBe(instanceKey({ testId: 'worker', retry: workerIndex }));
    expect(instance.key).not.toBe(instanceKey(test.info()));
  });

  // The server refuses a scenario seeded twice under one key, so the test that runs second
  // passes only when the worker has kept the answer that the first one got.
  for (const turn of ['first', 'second']) {
    test(`are written once for every test, however often each asks: the ${turn} test`, async ({
      instance,
    }) => {
      const written = await instance.seed(OWN_REQUEST_TO_DO);

      expect(written.player).toStrictEqual({
        id: expect.any(String),
        name: `Marisol Thackeray ${instance.key}`,
        status: 'paused',
      });
      expect(await instance.seed(OWN_REQUEST_TO_DO)).toStrictEqual(written);
    });
  }

  test('have numbered copies, each with a key of its own and written once', async ({
    instance,
  }) => {
    const written = await instance.seed(OWN_REQUEST_TO_DO);
    const copy = await instance.seed(OWN_REQUEST_TO_DO, 1);

    const copyKey = instanceKey({ testId: instance.key, retry: 1 });
    expect(copy.player.name).toBe(`Marisol Thackeray ${copyKey}`);
    expect(copy.player.id).not.toBe(written.player.id);
    expect(copy.request.id).not.toBe(written.request.id);
    expect(await instance.seed(OWN_REQUEST_TO_DO, 1)).toStrictEqual(copy);
    expect(await instance.seed(OWN_REQUEST_TO_DO, 0)).toStrictEqual(written);
  });

  test('are written once for two calls made at once, and apart for each scenario', async ({
    instance,
  }) => {
    const [first, second, other] = await Promise.all([
      instance.seed(OWN_REQUEST_TO_DO, 2),
      instance.seed(OWN_REQUEST_TO_DO, 2),
      instance.seed(OWN_PLAYER_WITH_CASES, 2),
    ]);

    const copyKey = instanceKey({ testId: instance.key, retry: 2 });
    expect(first.player.name).toBe(`Marisol Thackeray ${copyKey}`);
    expect(second).toStrictEqual(first);
    expect(other.player.name).toBe(`Alaric Penhale ${copyKey}`);
    expect(other.cases).toHaveLength(5);
  });
});
