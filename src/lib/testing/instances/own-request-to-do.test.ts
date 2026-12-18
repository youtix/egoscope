import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  followedPlayers,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownRequestToDo } from './own-request-to-do';

import type { JsonValue } from '../instance-scenario';
import type { OwnRequestToDo } from './own-request-to-do';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);
const PROMPT_TEXT = [
  'DEEP RESEARCH — EVENT HISTORY OF AN NBA PLAYER',
  'Request issued by Egoscope, a personal app.',
  '',
  'Player: Marisol Thackeray — « événements publics » of “the player”, as he said: "it\'s fine".',
  'Period to cover: from his first NBA game to 2026-11-08 inclusive.',
].join('\n');

describe('ownRequestToDo', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnRequestToDo>().toExtend<JsonValue>();
    expectTypeOf(ownRequestToDo.write).returns.resolves.toEqualTypeOf<OwnRequestToDo>();
  });

  it('writes a paused player named with the key and his request to do, its multi-line prompt never copied, and answers what it wrote', async () => {
    const written = await ownRequestToDo.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Marisol Thackeray 188785e9f1', status: 'paused' },
      request: { id: AN_ID, reference: 'REQ-2026-0001', promptText: PROMPT_TEXT },
    });
    await expect(
      db.select().from(backtestRequests).where(eq(backtestRequests.playerId, written.player.id)),
    ).resolves.toMatchObject([
      {
        id: written.request.id,
        status: 'to_do',
        kind: 'initial',
        trigger: 'manual_action',
        promptText: PROMPT_TEXT,
        lastCopiedAt: null,
      },
    ]);
    await expect(
      db
        .select()
        .from(backtestRequestTypes)
        .where(eq(backtestRequestTypes.backtestRequestId, written.request.id)),
    ).resolves.toMatchObject([{ eventTypeId: 'media-storm' }]);
    await expect(
      db.select().from(followedPlayers).where(eq(followedPlayers.id, written.player.id)),
    ).resolves.toMatchObject([{ displayName: written.player.name, status: 'paused' }]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownRequestToDo.exists(db, A)).resolves.toBe(false);

    await ownRequestToDo.write(db, A);

    await expect(ownRequestToDo.exists(db, A)).resolves.toBe(true);
    await expect(ownRequestToDo.exists(db, B)).resolves.toBe(false);
  });

  it('writes one request for each instance, so that a copy of one leaves the others uncopied', async () => {
    const mine = await ownRequestToDo.write(db, A);
    const theirs = await ownRequestToDo.write(db, B);

    await db
      .update(backtestRequests)
      .set({ lastCopiedAt: new Date(AT) })
      .where(eq(backtestRequests.id, mine.request.id));

    await expect(
      db
        .select({ id: backtestRequests.id, lastCopiedAt: backtestRequests.lastCopiedAt })
        .from(backtestRequests)
        .where(eq(backtestRequests.id, theirs.request.id)),
    ).resolves.toStrictEqual([{ id: theirs.request.id, lastCopiedAt: null }]);
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);
    const active = async () =>
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active'));
    await expect(active()).resolves.toHaveLength(1);

    await ownRequestToDo.write(db, A);
    await ownRequestToDo.write(db, B);

    await expect(active()).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(3);
  });
});
