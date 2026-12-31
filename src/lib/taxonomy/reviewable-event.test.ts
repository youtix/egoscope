import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
} from '@/lib/testing';

import { reviewable } from './reviewable-event';

import type { Database, Transaction } from '@/lib/db';
import type { EventRow } from '@/lib/events';

const MISSING_EVENT_ID = 999_999;
const PLAYER_LOCK =
  'select "id" from "followed_players" where "followed_players"."id" = $1 for no key update';
const PLAYER_OF_EVENT = 'select "player_id" from "events" where "events"."id" = $1';
const LOCK_OF_WHOLE_EVENT =
  /^select "id", "player_id", .* from "events" where "events"\."id" = \$1 for update$/u;
const MARKS = ['to_requalify', 'to_distribute'] as const;

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** Notes every statement that `session` sends from now on, as its query logger receives it. */
function recordStatements(session: Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

describe('the event that a review settles', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  const eventWith = async (typeLinkMark: EventRow['typeLinkMark']) =>
    insertDetectedEvent(db, { playerId, overrides: { typeLinkMark } });

  /** What `reviewable` answers for a page that showed `expectedVersion` of the event. */
  const reviewed = async (eventId: number, mark: (typeof MARKS)[number], expectedVersion: number) =>
    db.transaction(async (tx) => reviewable(tx, eventId, { expectedVersion, mark }));

  it.each(MARKS)('gives the event that holds the mark %s at the version shown', async (mark) => {
    const event = await eventWith(mark);

    await expect(reviewed(event.id, mark, event.rowVersion)).resolves.toStrictEqual({
      ok: true,
      value: event,
    });
  });

  it('[CL-IHM-18] refuses an event that is gone', async () => {
    await expect(reviewed(MISSING_EVENT_ID, 'to_requalify', 1)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'no_longer_exists' },
    });
  });

  it.each(['to_requalify', 'to_distribute', null] as const)(
    '[CL-IHM-18] refuses a stale version with the event as it stands before it judges its mark, here %s',
    async (held) => {
      const event = await eventWith(held);

      await expect(reviewed(event.id, 'to_requalify', event.rowVersion + 1)).resolves.toStrictEqual(
        {
          ok: false,
          error: { kind: 'changed_elsewhere', current: event },
        },
      );
    },
  );

  it.each([
    [null, 'to_requalify'],
    ['to_distribute', 'to_requalify'],
    ['to_requalify', 'to_distribute'],
  ] as const)(
    '[CL-IHM-18] refuses last, at the version shown, an event of mark %s reviewed for the mark %s',
    async (held, asked) => {
      const event = await eventWith(held);

      await expect(reviewed(event.id, asked, event.rowVersion)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'not_marked' },
      });
    },
  );

  it('locks the player’s row, then the event’s, and only then reads the whole event', async () => {
    const event = await eventWith('to_requalify');
    const statements: Statement[] = [];

    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await reviewable(tx, event.id, { expectedVersion: event.rowVersion, mark: 'to_requalify' });
    });

    const steps = statements.filter(({ query }) =>
      / for (?:no key )?update$|"events"|savepoint/u.test(query),
    );
    expect(steps.slice(0, -1)).toStrictEqual([
      { query: PLAYER_OF_EVENT, params: [event.id] },
      { query: 'savepoint sp1', params: [] },
      { query: PLAYER_LOCK, params: [playerId] },
      { query: `${PLAYER_OF_EVENT} for update`, params: [event.id] },
      { query: 'release savepoint sp1', params: [] },
    ]);
    expect(steps.at(-1)?.query).toMatch(LOCK_OF_WHOLE_EVENT);
    expect(steps.at(-1)?.params).toStrictEqual([event.id]);
  });
});
