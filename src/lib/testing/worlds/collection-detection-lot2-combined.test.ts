import { eq, like } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleParts,
  articles,
  createTestDatabase,
  events,
  exposureCounts,
  followedPlayers,
  incidents,
  pressSources,
} from '@/lib/db';
import { queue } from '@/lib/detection';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { leaguePlayerId } from '../factories/players';
import { applyScenarios, scenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const QUEUED = leaguePlayerId('p07');
const SOURCED = leaguePlayerId('p05');
const COUNTED = leaguePlayerId('p10');
const EVENT_COUNT = 6;
const EXPOSURE_DAYS = 3;
const QUEUE_ITEMS = 5;
// The players of the world's scenarios, by the name a journey finds them by.
const NAMES_OF_PLAYERS = new Map([
  [QUEUED, 'Rafe Lindqvist'],
  [SOURCED, 'Ilias Brenner'],
  [COUNTED, 'Elio Marsh'],
]);

const EVERY_SCENARIO = [
  ['in the order they are registered', [...scenarios.keys()]],
  ['in the reverse order', [...scenarios.keys()].toReversed()],
] as const;

describe(
  'the world of collection and detection, Lot 2, with every other scenario',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    /** Applies the scenarios, which must all be known. */
    async function load(names: readonly string[]): Promise<void> {
      await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });
    }

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(AT));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it.each(EVERY_SCENARIO)(
      'combines with every scenario of every world, %s, applied twice, and leaves what it wrote as it is',
      async (_order, names) => {
        const counts = async () => [
          await db.$count(articles),
          await db.$count(articleParts),
          await db.$count(events),
          await db.$count(exposureCounts),
          await db.$count(incidents),
          await db.$count(pressSources),
        ];

        await load(names);
        const first = await counts();
        await load(names.toReversed());

        await expect(counts()).resolves.toStrictEqual(first);
        await expect(
          db.$count(events, like(events.description, 'Harbor City guard%')),
        ).resolves.toBe(EVENT_COUNT);
      },
    );

    it.each(EVERY_SCENARIO)(
      'combines with every scenario of every world, %s, each scenario keeping to its own player',
      async (_order, names) => {
        await load(names);

        await expect(db.$count(events, eq(events.playerId, SOURCED))).resolves.toBe(EVENT_COUNT);
        await expect(
          db
            .selectDistinct({ player: events.playerId })
            .from(events)
            .where(like(events.description, 'Harbor City guard%')),
        ).resolves.toStrictEqual([{ player: SOURCED }]);
        await expect(db.$count(articleParts, eq(articleParts.playerId, QUEUED))).resolves.toBe(
          QUEUE_ITEMS,
        );
        const waiting = await queue(db);
        expect(waiting.eligible.flatMap(({ playerIds }) => playerIds)).toStrictEqual([
          QUEUED,
          QUEUED,
          QUEUED,
          QUEUED,
        ]);
        await expect(db.$count(exposureCounts, eq(exposureCounts.playerId, COUNTED))).resolves.toBe(
          EXPOSURE_DAYS,
        );
      },
    );

    it.each(EVERY_SCENARIO)(
      "combines with every scenario of every world, %s, no two followed players sharing a name, so that a journey finds its scenario's player by name",
      async (_order, names) => {
        await load(names);

        const followed = await db
          .select({ id: followedPlayers.id, name: followedPlayers.displayName })
          .from(followedPlayers);
        expect(new Set(followed.map(({ name }) => name)).size).toBe(followed.length);
        const nameOf = new Map(followed.map(({ id, name }) => [id, name]));
        expect([...NAMES_OF_PLAYERS.keys()].map((id) => nameOf.get(id))).toStrictEqual([
          ...NAMES_OF_PLAYERS.values(),
        ]);
      },
    );
  },
);
