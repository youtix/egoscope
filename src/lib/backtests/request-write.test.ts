import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { backtestRequests, createTestDatabase } from '@/lib/db';
import { validatedSheets } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest as insertRequestRow,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertRequest } from './request-write';

import type { PlayerRow } from '@/lib/testing';

const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
// The instant a creator gives insertRequest, an hour before the clock reads CREATED_AT.
const REQUESTED_AT = toEpochMs(Date.UTC(2026, 10, 11, 9, 0));
const TODAY = '2026-11-11';

describe('insertRequest', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[BKT-12] writes the type or the import that triggered a request that a validation or an incomplete import calls for', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(CREATED_AT)));
    const { db } = database;
    await insertEventType(db);
    const sheets = await validatedSheets(db, 'research_prompt');
    const first = await insertPlayer(db, { source: 'p01' });
    const second = await insertPlayer(db, { source: 'p02' });
    const toImport = await insertRequestRow(db, { playerId: second.id });
    const imported = await insertImport(db, { request: toImport });
    const newRequest = ({ id, displayName }: PlayerRow) => ({
      player: { id, displayName, firstNbaGameOn: null },
      kind: 'supplement' as const,
      createdAt: REQUESTED_AT,
      createdOn: TODAY,
      types: sheets.map((sheet) => ({ sheet, periodStartOn: null, periodEndOn: TODAY })),
    });

    const [validated, incomplete] = await db.transaction(async (tx) => [
      await insertRequest(tx, {
        ...newRequest(first),
        trigger: { trigger: 'type_validated', eventTypeId: MEDIA_STORM },
      }),
      await insertRequest(tx, {
        ...newRequest(second),
        trigger: { trigger: 'incomplete_import', importId: imported.id },
      }),
    ]);

    const triggers = await db
      .select({
        id: backtestRequests.id,
        trigger: backtestRequests.trigger,
        typeId: backtestRequests.triggerEventTypeId,
        importId: backtestRequests.triggerImportId,
        createdAt: backtestRequests.createdAt,
        promptProducedAt: backtestRequests.promptProducedAt,
      })
      .from(backtestRequests)
      .where(eq(backtestRequests.status, 'to_do'))
      .orderBy(asc(backtestRequests.id));
    // Both instants are the creator's, whatever the clock reads when it writes.
    const instants = {
      createdAt: new Date(REQUESTED_AT),
      promptProducedAt: new Date(REQUESTED_AT),
    };
    expect(triggers).toStrictEqual([
      {
        id: validated.id,
        trigger: 'type_validated',
        typeId: MEDIA_STORM,
        importId: null,
        ...instants,
      },
      {
        id: incomplete.id,
        trigger: 'incomplete_import',
        typeId: null,
        importId: imported.id,
        ...instants,
      },
    ]);
  });
});
