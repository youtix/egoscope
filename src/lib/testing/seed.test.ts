import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  events,
  eventSources,
  eventTypes,
  followedPlayers,
  imports,
  installation,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { scenarios } from './scenarios';
import { applySeed, instanceScenarios } from './seed';
import { DATABASE_TEST_TIMEOUT_MS } from './timeouts';

import type { InstanceScenario, JsonValue } from './instance-scenario';
import type { Scenario } from './scenarios';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const OWN_PROFILED_PLAYER = 'own-profiled-player';
const OWN_JOURNAL_ENTRIES = 'own-journal-entries';
// The candidate types of the scoping that the reference data loads (TAX-15).
const NINE_CANDIDATE_TYPES = 9;

/**
 * A per-caller scenario of the test's own, which records the start and the end of its
 * write in `ran` and answers its key, and whose instance exists when `isTaken` says so.
 */
function ownScenario(
  ran: string[],
  name: string,
  isTaken = false,
): InstanceScenario<Readonly<{ key: string }>> {
  return {
    exists: async () => {
      await Promise.resolve();
      return isTaken;
    },
    write: async (_db, key) => {
      ran.push(`${name} starts`);
      await Promise.resolve();
      ran.push(`${name} ends`);
      return { key };
    },
  };
}

/** A shared scenario of the test's own, which records its start and its end in `ran`. */
function sharedScenario(ran: string[], name: string): Scenario {
  return async () => {
    ran.push(`${name} starts`);
    await Promise.resolve();
    ran.push(`${name} ends`);
  };
}

/** The followed players of `db`, by name. */
async function playerNames(db: Database): Promise<readonly string[]> {
  const players = await db
    .select({ name: followedPlayers.displayName })
    .from(followedPlayers)
    .orderBy(asc(followedPlayers.displayName));
  return players.map(({ name }) => name);
}

describe('applySeed', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('runs a per-caller scenario under the key and a shared one in the order given, each once the one before it has ended, and answers what the per-caller one wrote', async () => {
    const ran: string[] = [];
    const registries = {
      shared: new Map([['first', sharedScenario(ran, 'first')]]),
      instances: new Map<string, InstanceScenario<JsonValue>>([
        ['own-second', ownScenario(ran, 'own-second')],
      ]),
    };

    await expect(
      applySeed(db, { scenarios: ['own-second', 'first'], instance: A }, registries),
    ).resolves.toStrictEqual({
      ok: true,
      value: { applied: ['own-second', 'first'], written: { 'own-second': { key: A } } },
    });
    expect(ran).toStrictEqual([
      'own-second starts',
      'own-second ends',
      'first starts',
      'first ends',
    ]);
  });

  it('writes one instance of the profiled player per key, each under its own names and numbers', async () => {
    for (const instance of [A, B]) {
      await applySeed(db, { scenarios: [OWN_PROFILED_PLAYER], instance });
    }

    await expect(playerNames(db)).resolves.toStrictEqual([
      'Wystan Fairlow 188785e9f1',
      'Wystan Fairlow d97933a0b4',
    ]);
    await expect(
      db
        .select({ reference: backtestRequests.reference })
        .from(backtestRequests)
        .orderBy(asc(backtestRequests.reference)),
    ).resolves.toStrictEqual([{ reference: 'REQ-2026-0001' }, { reference: 'REQ-2026-0002' }]);
    await expect(
      db
        .select({ number: imports.sequenceNumber })
        .from(imports)
        .orderBy(asc(imports.sequenceNumber)),
    ).resolves.toStrictEqual([{ number: 1 }, { number: 2 }]);
    await expect(db.select({ id: events.id }).from(events)).resolves.toHaveLength(2);
    await expect(db.select({ id: eventSources.id }).from(eventSources)).resolves.toHaveLength(2);
  });

  it('writes the players of the backtest block under the key, and answers what they are', async () => {
    const seeded = await applySeed(db, { scenarios: ['own-backtest-block'], instance: A });

    expect(seeded).toMatchObject({
      ok: true,
      value: {
        applied: ['own-backtest-block'],
        written: {
          'own-backtest-block': {
            withoutBacktest: { name: 'Corwin Halloway 188785e9f1' },
            profiled: { name: 'Ivo Brannick 188785e9f1' },
          },
        },
      },
    });
    await expect(playerNames(db)).resolves.toStrictEqual([
      'Corwin Halloway 188785e9f1',
      'Ivo Brannick 188785e9f1',
    ]);
  });

  it('writes the two players of the detection requests under the key, and answers what they are', async () => {
    const seeded = await applySeed(db, { scenarios: ['own-detection-request'], instance: A });

    expect(seeded).toMatchObject({
      ok: true,
      value: {
        applied: ['own-detection-request'],
        written: {
          'own-detection-request': {
            urgent: { player: { name: 'Elias Fenwick 188785e9f1' } },
            settled: { player: { name: 'Jonas Wetherby 188785e9f1' } },
          },
        },
      },
    });
    await expect(playerNames(db)).resolves.toStrictEqual([
      'Elias Fenwick 188785e9f1',
      'Jonas Wetherby 188785e9f1',
    ]);
  });

  it('refuses an instance that exists under its key, or that the seed names twice, and writes nothing of it', async () => {
    await applySeed(db, { scenarios: [OWN_PROFILED_PLAYER], instance: A });

    await expect(
      applySeed(db, { scenarios: [OWN_PROFILED_PLAYER], instance: A }),
    ).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'instance_exists', instance: A, names: [OWN_PROFILED_PLAYER] },
    });
    await expect(
      applySeed(db, { scenarios: [OWN_PROFILED_PLAYER, OWN_PROFILED_PLAYER], instance: B }),
    ).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'instance_exists', instance: B, names: [OWN_PROFILED_PLAYER] },
    });

    await expect(playerNames(db)).resolves.toStrictEqual(['Wystan Fairlow 188785e9f1']);
    await expect(db.select().from(backtestRequests)).resolves.toHaveLength(1);
  });

  it('decides under the seed lock whether an instance exists: of two identical seeds sent at once, one writes it and the other is refused', async () => {
    const request = { scenarios: [OWN_PROFILED_PLAYER], instance: A };

    const answers = await Promise.all([applySeed(db, request), applySeed(db, request)]);

    expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
    expect(answers.filter((answer) => !answer.ok)).toStrictEqual([
      {
        ok: false,
        error: { kind: 'instance_exists', instance: A, names: [OWN_PROFILED_PLAYER] },
      },
    ]);
    await expect(playerNames(db)).resolves.toStrictEqual(['Wystan Fairlow 188785e9f1']);
  });

  it('[TAX-15] loads the reference data under a key, even for a seed that names no scenario: the installation row and the nine candidate types, proposed', async () => {
    await expect(applySeed(db, { scenarios: [], instance: A })).resolves.toStrictEqual({
      ok: true,
      value: { applied: [], written: {} },
    });

    await expect(db.select().from(installation)).resolves.toStrictEqual([
      { id: 1, firstStartedAt: new Date(AT) },
    ]);
    await expect(
      db
        .select({ status: eventTypes.status })
        .from(eventTypes)
        .where(eq(eventTypes.status, 'proposed')),
    ).resolves.toHaveLength(NINE_CANDIDATE_TYPES);
    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([]);
  });

  it('names each refused instance once, in the order of its first appearance, an existing one named twice included', async () => {
    const ran: string[] = [];
    const registries = {
      shared: new Map<string, Scenario>(),
      instances: new Map<string, InstanceScenario<JsonValue>>([
        ['own-first', ownScenario(ran, 'own-first', true)],
        ['own-second', ownScenario(ran, 'own-second')],
        ['own-third', ownScenario(ran, 'own-third')],
      ]),
    };
    const scenarioNames = ['own-third', 'own-second', 'own-first', 'own-second', 'own-first'];

    await expect(
      applySeed(db, { scenarios: scenarioNames, instance: A }, registries),
    ).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'instance_exists', instance: A, names: ['own-second', 'own-first'] },
    });
    expect(ran).toStrictEqual([]);
  });

  it.each([
    [
      'a per-caller scenario without a key',
      { scenarios: [OWN_PROFILED_PLAYER] },
      { kind: 'instance_required', names: [OWN_PROFILED_PLAYER] },
    ],
    [
      'an unknown name before a per-caller scenario without a key',
      { scenarios: ['a-world-nobody-wrote', OWN_PROFILED_PLAYER] },
      { kind: 'unknown_scenarios', names: ['a-world-nobody-wrote'] },
    ],
  ])('refuses %s and leaves an empty database empty', async (_case, request, error) => {
    await expect(applySeed(db, request)).resolves.toStrictEqual({ ok: false, error });

    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([]);
    await expect(db.select().from(eventTypes)).resolves.toStrictEqual([]);
  });

  it('writes not even the reference data when it refuses an instance', async () => {
    const registries = {
      shared: scenarios,
      instances: new Map<string, InstanceScenario<JsonValue>>([
        ['own-taken', ownScenario([], 'own-taken', true)],
      ]),
    };

    await expect(
      applySeed(db, { scenarios: ['request-to-do', 'own-taken'], instance: A }, registries),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'instance_exists' } });
    await expect(db.select().from(eventTypes)).resolves.toStrictEqual([]);
    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([]);
  });

  it.each([[{ instance: A }], [{}]])(
    'keeps a shared scenario shared, with a key or without: %j',
    async (key) => {
      const request = { scenarios: ['request-to-do'], ...key };
      const answer = { ok: true, value: { applied: ['request-to-do'], written: {} } };

      await expect(applySeed(db, request)).resolves.toStrictEqual(answer);
      await expect(applySeed(db, request)).resolves.toStrictEqual(answer);
      await expect(db.select().from(followedPlayers)).resolves.toHaveLength(1);
    },
  );

  it.each([
    ['before', (own: string[], shared: string[]) => [...own, ...shared]],
    ['after', (own: string[], shared: string[]) => [...shared, ...own]],
  ])(
    'seeds every per-caller scenario together with every shared one, whichever comes first (the per-caller ones %s): none of them disturbs what another computes across players',
    async (_order, arrange) => {
      const names = arrange([...instanceScenarios.keys()], [...scenarios.keys()]);

      const seeded = await applySeed(db, { scenarios: names, instance: A });

      expect(seeded).toMatchObject({ ok: true, value: { applied: names } });
    },
  );

  it('registers the per-caller scenarios under names that start with own-, and no shared one under such a name', () => {
    expect([...instanceScenarios.keys()]).toStrictEqual([
      'own-article-fate',
      'own-backtest-block',
      'own-bereavement-event',
      'own-bereavement-request-to-do',
      'own-copied-requests',
      'own-detection-journal',
      'own-detection-request',
      'own-directory-identity',
      'own-events-to-review',
      OWN_JOURNAL_ENTRIES,
      'own-lot2-event-everywhere',
      'own-player-detected-block',
      'own-player-to-delete',
      'own-player-with-cases',
      OWN_PROFILED_PLAYER,
      'own-remappable-player',
      'own-request-to-do',
      'own-request-to-edit',
      'own-type-occurrences',
      'own-type-to-edit',
      'own-type-to-modify',
      'own-type-to-reject',
      'own-type-to-split',
      'own-type-to-withdraw',
      'own-types-to-merge',
      'own-types-to-validate',
    ]);
    expect([...scenarios.keys()].filter((name) => name.startsWith('own-'))).toStrictEqual([]);
  });
});
