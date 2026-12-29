import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createTestDatabase, journalEntries, journalTechnicalDetails } from '@/lib/db';
import { list } from '@/lib/journal';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { setOwnerParam } from '../factories/params';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownJournalEntries } from './own-journal-entries';

import type { JsonValue } from '../instance-scenario';
import type { OwnJournalEntries } from './own-journal-entries';
import type { Database } from '@/lib/db';

// 20 November 2026, 08:00 UTC: 09:00 in Paris, the owner's day 20 November there.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);
// The owner's zone by default, and one that is behind UTC.
const PARIS = 'Europe/Paris';
const NEW_YORK = 'America/New_York';

/** The entries of the player of `written`, oldest first, as the database holds them. */
async function entriesOf(db: Database, written: OwnJournalEntries) {
  return db
    .select({
      id: journalEntries.id,
      occurredAt: journalEntries.occurredAt,
      messageKey: journalEntries.messageKey,
      category: journalEntries.category,
    })
    .from(journalEntries)
    .where(eq(journalEntries.playerId, written.player.id))
    .orderBy(asc(journalEntries.occurredAt), asc(journalEntries.id));
}

describe('ownJournalEntries', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnJournalEntries>().toExtend<JsonValue>();
    expectTypeOf(ownJournalEntries.write).returns.resolves.toEqualTypeOf<OwnJournalEntries>();
  });

  it('writes a player named with the key and two entries about him, at the last instant of an owner day three days back and the first of the next, in the owner zone', async () => {
    const written = await ownJournalEntries.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Tobiah Wrenfield 188785e9f1' },
      firstDay: '2026-11-16',
      secondDay: '2026-11-17',
      lateEntry: { id: AN_ID, messageKey: 'player_birthday_entered' },
      earlyEntry: { id: AN_ID, messageKey: 'player_birthday_changed' },
    });
    const entries = await entriesOf(db, written);
    expect(entries.filter((entry) => entry.occurredAt.getTime() !== AT)).toStrictEqual([
      {
        id: written.lateEntry.id,
        occurredAt: new Date(Date.UTC(2026, 10, 16, 22, 59, 59, 999)),
        messageKey: 'player_birthday_entered',
        category: 'user_action',
      },
      {
        id: written.earlyEntry.id,
        occurredAt: new Date(Date.UTC(2026, 10, 16, 23)),
        messageKey: 'player_birthday_changed',
        category: 'user_action',
      },
    ]);
    await expect(
      db
        .select({ details: journalTechnicalDetails.details })
        .from(journalTechnicalDetails)
        .where(eq(journalTechnicalDetails.journalEntryId, written.earlyEntry.id)),
    ).resolves.toStrictEqual([{ details: { operation: 'birthday-change', durationMs: 1250.5 } }]);
  });

  it('reads the days in the zone of the setting: in New York, the boundary falls five hours after midnight UTC', async () => {
    await setOwnerParam(db, 'display.timeZone', NEW_YORK);

    const written = await ownJournalEntries.write(db, A);

    expect([written.firstDay, written.secondDay]).toStrictEqual(['2026-11-16', '2026-11-17']);
    const entries = await entriesOf(db, written);
    expect(
      entries
        .filter((entry) => entry.occurredAt.getTime() !== AT)
        .map((entry) => entry.occurredAt.toISOString()),
    ).toStrictEqual(['2026-11-17T04:59:59.999Z', '2026-11-17T05:00:00.000Z']);
  });

  it('puts one entry in the period of each day, as the screen lists them', async () => {
    const written = await ownJournalEntries.write(db, A);
    const ofPeriod = async (from: number, to: number) => {
      const page = await list(db, {
        timeZone: PARIS,
        period: { from: toEpochMs(from), to: toEpochMs(to) },
        pageSize: 10,
        withTechnicalDetails: false,
      });
      return page.entries.map((entry) => entry.id);
    };

    await expect(
      ofPeriod(Date.UTC(2026, 10, 15, 23), Date.UTC(2026, 10, 16, 23)),
    ).resolves.toStrictEqual([written.lateEntry.id]);
    await expect(
      ofPeriod(Date.UTC(2026, 10, 16, 23), Date.UTC(2026, 10, 17, 23)),
    ).resolves.toStrictEqual([written.earlyEntry.id]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownJournalEntries.exists(db, A)).resolves.toBe(false);

    await ownJournalEntries.write(db, A);

    await expect(ownJournalEntries.exists(db, A)).resolves.toBe(true);
    await expect(ownJournalEntries.exists(db, B)).resolves.toBe(false);
  });
});
