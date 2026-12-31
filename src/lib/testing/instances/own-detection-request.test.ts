import { eq, inArray } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  followedPlayers,
  games,
  teams,
  teamSeasons,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownDetectionRequest } from './own-detection-request';

import type { JsonValue } from '../instance-scenario';
import type { OwnDetectionRequest } from './own-detection-request';
import type * as Backtests from '@/lib/backtests';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const DAY_MS = 86_400_000;
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** A paused player of the instance A as it answers him. */
const player = (name: string) => ({ id: A_UUID, name, status: 'paused' });
/** An event as the instance A answers it. */
const event = (description: string) => ({ id: AN_ID, description });

describe('ownDetectionRequest', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let backtests: typeof Backtests;
  let db: Database;

  // The reads of the attached events as a build of Lot 2 loads them.
  beforeAll(async () => {
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    backtests = await import('@/lib/backtests');
    return () => {
      vi.unstubAllEnvs();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnDetectionRequest>().toExtend<JsonValue>();
    expectTypeOf(ownDetectionRequest.write).returns.resolves.toEqualTypeOf<OwnDetectionRequest>();
  });

  it('writes two paused players named with the key, each with a request to do born of a detection, and answers what it wrote', async () => {
    const written = await ownDetectionRequest.write(db, A);

    expect(written).toStrictEqual({
      eventType: { id: 'media-storm', name: 'Media storm' },
      urgent: {
        player: player('Elias Fenwick 188785e9f1'),
        request: { id: AN_ID, reference: 'REQ-2026-0001' },
        playedEvent: event('Local papers reported a quarrel at practice (188785e9f1).'),
        upcomingEvent: event('A trade rumor filled the sports pages (188785e9f1).'),
      },
      settled: {
        player: player('Jonas Wetherby 188785e9f1'),
        request: { id: AN_ID, reference: 'REQ-2026-0002' },
        playedEvent: event('Reporters questioned his fitness all week (188785e9f1).'),
      },
    });
    await expect(
      db
        .select({
          id: backtestRequests.id,
          status: backtestRequests.status,
          trigger: backtestRequests.trigger,
        })
        .from(backtestRequests)
        .orderBy(backtestRequests.id),
    ).resolves.toStrictEqual([
      { id: written.urgent.request.id, status: 'to_do', trigger: 'detection' },
      { id: written.settled.request.id, status: 'to_do', trigger: 'detection' },
    ]);
  });

  it('asks a period that ends on the day of the seed, so that a result may hold an event of these last days', async () => {
    await ownDetectionRequest.write(db, A);

    const asked = { eventTypeId: 'media-storm', startOn: '2023-10-24', endOn: '2026-11-20' };
    await expect(
      db
        .select({
          eventTypeId: backtestRequestTypes.eventTypeId,
          startOn: backtestRequestTypes.periodStartOn,
          endOn: backtestRequestTypes.periodEndOn,
        })
        .from(backtestRequestTypes),
    ).resolves.toStrictEqual([asked, asked]);
  });

  it('[BKT-18] makes the request of the upcoming event urgent, its events in the order of their games, and the other not', async () => {
    const written = await ownDetectionRequest.write(db, A);

    const urgent = await backtests.attachedEvents(db, written.urgent.request.id, AT);
    const settled = await backtests.attachedEvents(db, written.settled.request.id, AT);

    const shownAs = ({ events }: Backtests.AttachedEvents) =>
      events.map(({ id, timing, expectedGame }) => [
        id,
        timing,
        expectedGame.kind === 'game' ? expectedGame.scheduledStartAt - AT : expectedGame.kind,
      ]);
    expect(urgent.isUrgent).toBe(true);
    expect(shownAs(urgent)).toStrictEqual([
      [written.urgent.playedEvent.id, 'played', -DAY_MS],
      [written.urgent.upcomingEvent.id, 'upcoming', 3 * DAY_MS],
    ]);
    expect(settled.isUrgent).toBe(false);
    expect(shownAs(settled)).toStrictEqual([[written.settled.playedEvent.id, 'played', -DAY_MS]]);
  });

  it('writes teams of its own with no season row, so that no list of teams offers them, and games that are not final', async () => {
    await ownDetectionRequest.write(db, A);

    const own = await db
      .select({ id: teams.id, abbreviation: teams.abbreviation })
      .from(teams)
      .where(inArray(teams.abbreviation, [`H${A}`, `A${A}`]));
    expect(own).toHaveLength(2);
    const ids = own.map(({ id }) => id);
    const ofOwnTeams = inArray(teamSeasons.teamId, ids);
    await expect(db.select().from(teamSeasons).where(ofOwnTeams)).resolves.toStrictEqual([]);
    const refs = [`own-detection-${A}-1`, `own-detection-${A}-2`];
    const written = await db
      .select({ status: games.status })
      .from(games)
      .where(inArray(games.sourceGameRef, refs));
    expect(written).toStrictEqual([{ status: 'scheduled' }, { status: 'scheduled' }]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownDetectionRequest.exists(db, A)).resolves.toBe(false);

    await ownDetectionRequest.write(db, A);

    await expect(ownDetectionRequest.exists(db, A)).resolves.toBe(true);
    await expect(ownDetectionRequest.exists(db, B)).resolves.toBe(false);
  });

  it('writes rows of its own for each instance, which take no place among the active players', async () => {
    await insertPlayer(db);

    const mine = await ownDetectionRequest.write(db, A);
    const theirs = await ownDetectionRequest.write(db, B);

    expect(theirs.urgent.request.id).not.toBe(mine.urgent.request.id);
    await expect(
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active')),
    ).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(5);
  });
});
