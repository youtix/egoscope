import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { withBacktestStatus } from './player-statuses';

import type { Database } from '@/lib/db';

const NOW = toEpochMs(Date.UTC(2026, 10, 24, 9, 30));
const FIRST_IMPORT_AT = toEpochMs(Date.UTC(2026, 10, 3, 8, 15));
const LAST_IMPORT_AT = toEpochMs(Date.UTC(2026, 10, 20, 18, 45));
const CANCELED = {
  status: 'canceled',
  canceledAt: new Date(Date.UTC(2026, 10, 10, 12, 0)),
  cancellationReasonCode: 'player_withdrawn',
  cancellationReasonText: 'Left the league for a season.',
} as const;
const UNKNOWN_PLAYER = '00000000-0000-4000-8000-000000000000';

/** A database of its own with the media storm validated, closed when the test ends, at a fixed instant. */
async function database(): Promise<Database> {
  const restoreClock = installFakeClock(fixedClock(NOW));
  onTestFinished(restoreClock);
  const opened = await createTestDatabase();
  onTestFinished(opened.close);
  await insertEventType(opened.db);
  return opened.db;
}

describe('the backtest status of many players', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-25] [CL-JOU-14] gives each player his request to do by its kind, else imported with his last import, else never requested', async () => {
    const db = await database();
    const none = await insertPlayer(db, { source: 'p01' });
    const toDo = await insertPlayer(db, { source: 'p02' });
    const supplement = await insertPlayer(db, { source: 'p03' });
    const redo = await insertPlayer(db, { source: 'p04' });
    const imported = await insertPlayer(db, { source: 'p05' });
    const canceled = await insertPlayer(db, { source: 'p06' });
    await insertRequest(db, { playerId: toDo.id });
    const first = await insertRequest(db, { playerId: supplement.id });
    await insertImport(db, { request: first, importedAt: new Date(FIRST_IMPORT_AT) });
    await insertRequest(db, { playerId: supplement.id, overrides: { kind: 'supplement' } });
    await insertRequest(db, { playerId: redo.id, overrides: { kind: 'full_redo' } });
    const earlier = await insertRequest(db, { playerId: imported.id });
    await insertImport(db, { request: earlier, importedAt: new Date(FIRST_IMPORT_AT) });
    const later = await insertRequest(db, { playerId: imported.id });
    await insertImport(db, { request: later, importedAt: new Date(LAST_IMPORT_AT) });
    await insertRequest(db, { playerId: canceled.id, overrides: CANCELED });

    const players = [imported, none, toDo, supplement, redo, canceled];

    const read = await withBacktestStatus(db, players);

    expect(read.map(({ id, backtest }) => [id, backtest])).toStrictEqual([
      [imported.id, { status: 'imported', importedAt: LAST_IMPORT_AT }],
      [none.id, { status: 'never_requested' }],
      [toDo.id, { status: 'request_to_do' }],
      [supplement.id, { status: 'supplementary_request_to_do' }],
      [redo.id, { status: 'full_redo_to_do' }],
      [canceled.id, { status: 'never_requested' }],
    ]);
    expect(read[1]).toStrictEqual({ ...none, backtest: { status: 'never_requested' } });
  });

  it('[JOU-28] reads only the players given, and gives a player that is not followed no request', async () => {
    const db = await database();
    const asked = await insertPlayer(db, { source: 'p01' });
    const other = await insertPlayer(db, { source: 'p02' });
    await insertRequest(db, { playerId: other.id });

    const read = await withBacktestStatus(db, [{ id: asked.id }, { id: UNKNOWN_PLAYER }]);

    expect(read).toStrictEqual([
      { id: asked.id, backtest: { status: 'never_requested' } },
      { id: UNKNOWN_PLAYER, backtest: { status: 'never_requested' } },
    ]);
  });
});
