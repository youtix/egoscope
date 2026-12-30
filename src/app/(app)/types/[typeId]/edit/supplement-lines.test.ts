import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  eventTypeStatusChanges,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertRequest,
  insertUnmappedPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { supplementLines } from './supplement-lines';

import type { Database } from '@/lib/db';

// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const SEP_1 = new Date(Date.UTC(2026, 8, 1));
const OCT_1 = new Date(Date.UTC(2026, 9, 1));
const NOV_5 = new Date(Date.UTC(2026, 10, 5));
const WALKOUT = 'practice-walkout';
const FEUD = 'public-feud';

const covers = (eventTypeId: string) => [
  { eventTypeId, startOn: '2023-10-24', endOn: '2026-11-08' },
];

/** The walkout, validated on 1 October 2026 and broadened on 5 November, and another type. */
async function broadenedType(db: Database): Promise<void> {
  await insertEventType(db, { id: WALKOUT, name: 'Practice walkout' });
  await insertEventType(db, { id: FEUD, name: 'Public feud' });
  await db.insert(eventTypeStatusChanges).values({
    eventTypeId: WALKOUT,
    changedAt: OCT_1,
    fromStatus: 'proposed',
    toStatus: 'validated',
  });
  await db.insert(typeSheetVersions).values({
    eventTypeId: WALKOUT,
    versionNumber: 2,
    createdAt: NOV_5,
    kind: 'substantive_change',
    substantiveScope: 'broadens',
    isBroadening: true,
    content: { name: 'Practice walkout' },
  });
}

/** A player whose imported backtest covered the type `covered`, by identifier. */
async function profiled(db: Database, displayName: string, covered: string): Promise<string> {
  const { id } = await insertUnmappedPlayer(db, { displayName });
  const request = await insertRequest(db, { playerId: id, types: covers(covered) });
  await insertImport(db, { request, covered: covers(covered) });
  return id;
}

describe('supplementLines', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TAX-24] [SEN-46] [BKT-05] [CL-BKT-26] [IHM-17] gives each player by name, with the warning on the type and the creation, or the request to do to update or to wait for, and creates nothing', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await broadenedType(db);
    const zeke = await profiled(db, 'Zeke Marlow', FEUD);
    const nico = await profiled(db, 'Nico Ferrand', FEUD);
    const dario = await profiled(db, 'Dario Penn', WALKOUT);
    const abel = await profiled(db, 'Abel Quinto', WALKOUT);
    // The request to do of one was created before the validation, without the type; that of
    // the other already asks for the type.
    const toUpdate = await insertRequest(db, {
      playerId: zeke,
      types: covers(FEUD),
      overrides: { createdAt: SEP_1 },
    });
    const toWaitFor = await insertRequest(db, { playerId: dario, types: covers(WALKOUT) });

    await expect(supplementLines(db, WALKOUT)).resolves.toStrictEqual([
      {
        playerId: abel,
        player: 'Abel Quinto',
        playerPage: `/players/${abel}`,
        offer: { action: 'create' },
        warning: 'incomplete_profile',
      },
      {
        playerId: dario,
        player: 'Dario Penn',
        playerPage: `/players/${dario}`,
        offer: {
          action: 'wait',
          request: { href: `/backtests/${String(toWaitFor.id)}`, reference: toWaitFor.reference },
        },
        warning: 'incomplete_profile',
      },
      {
        playerId: nico,
        player: 'Nico Ferrand',
        playerPage: `/players/${nico}`,
        offer: { action: 'create' },
        warning: 'type_not_covered',
      },
      {
        playerId: zeke,
        player: 'Zeke Marlow',
        playerPage: `/players/${zeke}`,
        offer: {
          action: 'update',
          request: { href: `/backtests/${String(toUpdate.id)}`, reference: toUpdate.reference },
        },
        warning: 'type_not_covered',
      },
    ]);
    const toDo = await db
      .select({ id: backtestRequests.id })
      .from(backtestRequests)
      .where(eq(backtestRequests.status, 'to_do'))
      .orderBy(backtestRequests.id);
    expect(toDo.map(({ id }) => id)).toStrictEqual([toUpdate.id, toWaitFor.id]);
  });
});
