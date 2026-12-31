/**
 * The `test` and `expect` of the sweeps of the interface (`e2e/sweeps/`, and any folder of
 * `e2e/` whose name ends in `sweeps`): those of test.ts, with the session, the watch and every
 * option, except that `instance` gives rows that the tests of one worker share. A sweep changes
 * nothing through the app, so it has no need of rows of its own, and those of each test would
 * pile up on the one server of the sweeps, where Home proposes every validated type for every
 * player with an import. So a worker writes each scenario once, and what the server holds
 * depends on the number of workers, not of tests. Lint keeps the sweeps on this file.
 */
import { instanceKey, seedInstance } from './instances';
import { test as base } from './test';

import type { InstanceAnswer, InstanceName } from './instances';

/**
 * The rows that the tests of a worker share: the key of the worker, and the seed of a
 * per-caller scenario. The first call for a scenario and a copy writes it; every later one, in
 * the same test or in another, gives the same answer without a request. Copy 0 carries the key
 * of the worker, and each other copy a key of its own, for a test that needs several rows of
 * one scenario.
 */
type SharedRows = Readonly<{
  key: string;
  seed: <Name extends InstanceName>(name: Name, copy?: number) => Promise<InstanceAnswer<Name>>;
}>;

export const test = base.extend<{ instance: SharedRows }, { sharedRows: SharedRows }>({
  sharedRows: [
    async ({ playwright }, use, { project, workerIndex }) => {
      const { baseURL = '' } = project.use;
      const request = await playwright.request.newContext({ baseURL });
      // `workerIndex` is unique in a run, over all its projects.
      const key = instanceKey({ testId: 'worker', retry: workerIndex });
      // The answers given under the key of each copy, by scenario. Promises, so that two calls
      // made at once seed once: the server refuses a second seed, and never says again what it
      // wrote.
      type Answers = { [Name in InstanceName]?: Promise<InstanceAnswer<Name>> };
      const copies = new Map<number, Answers>();
      await use({
        key,
        seed: async <Name extends InstanceName>(name: Name, copy = 0) => {
          const answers: Answers = copies.get(copy) ?? {};
          const copyKey = copy === 0 ? key : instanceKey({ testId: key, retry: copy });
          const answer = answers[name] ?? seedInstance(request, copyKey, name);
          copies.set(copy, { ...answers, [name]: answer });
          return answer;
        },
      });
      await request.dispose();
    },
    { scope: 'worker' },
  ],
  instance: async ({ sharedRows }, use) => {
    await use(sharedRows);
  },
});

export { expect } from './test';
