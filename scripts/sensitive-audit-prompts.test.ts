import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { cancel } from '@/lib/backtests';
import { createTestDatabase, eventTypes, followedPlayers } from '@/lib/db';
import { getParams, listRegistry, storedValueOf } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, userDay } from '@/lib/time';

import {
  auditPrompts,
  changeEveryParameter,
  MARKER,
  writePrompts,
} from './sensitive-audit-prompts';

import type { Prompts } from './sensitive-audit-prompts';
import type { Database } from '@/lib/db';
import type { PlayerRow } from '@/lib/testing';

const NOW = toEpochMs(Date.UTC(2026, 11, 1, 9));
const EVERY_LOT = 2;
const PROPOSED = 'public-feud';
const BIRTHDAY = { birthdayMonth: 7, birthdayDay: 19 };
const OTHER_BIRTHDAY = { birthdayMonth: 3, birthdayDay: 28 };
// The two limits that the research prompt states by design (DSN-20, H-BKT-09).
const STATED = ['events.maxDescriptionLength', 'backtests.maxSourcesPerEvent'] as const;

describe('the prompts that leave the application', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let player: PlayerRow;

  // A player with a birthday, an event with a note, a canceled request, and types of every
  // status, with a marker in each text that no prompt may send.
  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    ({ db } = database);
    await insertEventType(db, { cautionNotes: `${MARKER} caution` });
    await insertEventType(db, { id: PROPOSED, name: 'Public feud', status: 'proposed' });
    await insertEventType(db, {
      id: 'bad-press',
      name: 'Bad press',
      status: 'rejected',
      rejectionReason: 'not_datable',
      rejectionComment: `${MARKER} comment`,
    });
    await insertEventType(db, {
      id: 'late-return',
      name: 'Late return',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: `${MARKER} withdrawal`,
    });
    player = await insertPlayer(db, { overrides: BIRTHDAY });
    const imported = await insertImport(db, {
      request: await insertRequest(db, { playerId: player.id }),
    });
    await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      overrides: { description: `${MARKER} description`, unverifiedNote: `${MARKER} note` },
    });
    const canceled = await insertRequest(db, { playerId: player.id });
    const edit = { requestId: canceled.id, expectedVersion: canceled.rowVersion };
    await db.transaction(async (tx) => {
      const saved = await cancel(tx, { ...edit, reason: `${MARKER} reason` });
      if (!saved.ok) {
        throw new Error('The request is not canceled.');
      }
    });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Every prompt as the database now makes it, written in a transaction rolled back. */
  async function prompts(): Promise<Prompts> {
    let written: Prompts = new Map();
    await expect(
      db.transaction(async (tx) => {
        written = await writePrompts(tx, { playerId: player.id, typeId: PROPOSED });
        tx.rollback();
      }),
    ).rejects.toThrow('Rollback');
    return written;
  }

  it('[DSN-04] hold no marker of the owner and no time zone, under a configuration full of them', async () => {
    await changeEveryParameter(db);
    const rows = await listRegistry(db, EVERY_LOT);
    const settings = rows.flatMap(({ key, setting }) => (setting === null ? [] : { key, setting }));
    expect(
      settings.filter(
        ({ setting }) => JSON.stringify(setting.value) === JSON.stringify(setting.defaultValue),
      ),
    ).toStrictEqual([]);
    const params = await getParams(db);
    expect([
      params.get('display.researchToolUrl'),
      ...params.get('imports.disallowedSourceDomains'),
    ]).toStrictEqual([`https://tool.${MARKER}.example.com/research`, `${MARKER}.example.com`]);

    expect(auditPrompts(await prompts())).toStrictEqual([]);
  });

  it('[DSN-04] are those that the owner copies: the player, the sheets and the types known', async () => {
    const written = await prompts();
    expect(written.get('research')).toContain(player.displayName);
    expect(written.get('research')).toContain('Wide coverage of one player by the press');
    expect(written.get('general exploration')).toContain('Bad press');
    expect(written.get('exploration of an idea')).toContain('Bad press');
    expect(written.get('exploration of a proposal')).toContain('Public feud');
  });

  it('[DSN-04] depend on no parameter but the two limits that the research prompt states', async () => {
    const underDefaults = await prompts();
    await changeEveryParameter(db);
    const params = await getParams(db);
    expect(userDay(NOW, params.get('display.timeZone'))).toBe(
      userDay(NOW, storedValueOf('display.timeZone', undefined)),
    );

    // The overrides are read: the two limits that they change show in the research prompt.
    const changed = await prompts();
    expect(
      [...changed.keys()].filter((name) => changed.get(name) !== underDefaults.get(name)),
    ).toStrictEqual(['research']);
    for (const key of STATED) {
      await setOwnerParam(db, key, storedValueOf(key, undefined));
    }
    expect(await prompts()).toStrictEqual(underDefaults);
  });

  it('[DSN-04] [CL-DSN-21] [CL-TAX-10] hold nothing of the birthday, the comments, the reasons and the notes', async () => {
    const written = await prompts();
    expect(auditPrompts(written)).toStrictEqual([]);
    await db.update(followedPlayers).set(OTHER_BIRTHDAY).where(eq(followedPlayers.id, player.id));
    expect(await prompts()).toStrictEqual(written);
  });

  it('[DSN-04] are found at fault when a text of the owner or a zone enters one', async () => {
    await db
      .update(eventTypes)
      .set({ definition: `A feud, ${MARKER.toUpperCase()}, as seen from europe/paris.` })
      .where(eq(eventTypes.id, PROPOSED));
    const proposal = 'exploration of a proposal';
    expect(auditPrompts(await prompts())).toStrictEqual(
      ['general exploration', 'exploration of an idea', proposal].flatMap((name) => [
        `${name}: ${MARKER}`,
        `${name}: Europe/Paris`,
      ]),
    );
  });
});
