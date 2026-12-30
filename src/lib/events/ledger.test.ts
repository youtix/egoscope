import { createHmac } from 'node:crypto';

import { asc, count } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createTestDatabase,
  deletedPlayerEntries,
  journalEntries,
  parameterOverrides,
  withdrawalFingerprints,
  withdrawnEventCounter,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import {
  eraseMatchingFingerprints,
  fingerprintSubjectOf,
  incrementWithdrawnEventCount,
  isDeletedPlayer,
  keepWithdrawnCountAtLeast,
  matchesWithdrawalFingerprint,
  recordDeletedPlayer,
  recordFingerprint,
  withdrawnEventCount,
} from './ledger';

import type { FingerprintSubject } from './ledger';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The bytes of the dummy key that vitest.config.ts pins for every test.
const KEY = Buffer.alloc(32, 1);
const AT = toEpochMs(Date.UTC(2026, 2, 12, 9, 30));
const EARLIER = toEpochMs(Date.UTC(2026, 2, 5, 9, 30));
const LATER = toEpochMs(Date.UTC(2026, 2, 19, 9, 30));
// Invented identifiers: two followed players and two event types.
const PLAYER = '3f2a9c4e-8b1d-4c6a-9e7f-0a1b2c3d4e5f';
const OTHER_PLAYER = '7c6b5a49-3e2d-4f10-8a9b-c0d1e2f3a4b5';
const TYPE = 'missed-practice';
const OTHER_TYPE = 'public-dispute';
// A day whose window crosses the end of February.
const DAY = '2026-03-01';
// 03:30 UTC on 10 March: still 9 March in New York (UTC−4 since daylight saving time
// began on 8 March), 10 March in Paris (UTC+1).
const LATE_EVENING_IN_NEW_YORK = toEpochMs(Date.UTC(2026, 2, 10, 3, 30));
// The widest window that imports.duplicateMaxDateGapDays allows, and a list of subjects
// whose 2 × 7 + 1 = 15 candidate hashes each (75,000) pass the 65,535 parameters that
// one statement can bind, even at one parameter per hash.
const WIDEST_WINDOW = 7;
const LARGE_LIST = 5000;
const MISSING_KEY =
  'The withdrawal ledger needs FINGERPRINT_KEY, which the server environment does not hold ' +
  'valid: set it as its line of .env.example says, FINGERPRINT_KEY=<32 random bytes in ' +
  'base64url, from the command of the accounts-and-keys sheet>.';

/** The hash that the ledger must store for `text`, recomputed here (ADR 0017). */
function hmacOf(text: string): string {
  return createHmac('sha256', KEY).update(text, 'utf8').digest('hex');
}

/**
 * An event of `PLAYER` and `TYPE` on the day written by hand, or at the instant,
 * `reference`, unless `other` says otherwise.
 */
function subject(
  reference: string | EpochMs,
  other: Partial<FingerprintSubject> = {},
): FingerprintSubject {
  const written = typeof reference === 'string' ? toIsoDate(reference) : reference;
  return { playerId: PLAYER, eventTypeId: TYPE, reference: written, ...other };
}

/** An event of `PLAYER` on `day`, of a type of its own for each `index`. */
function typed(index: number, day = DAY): FingerprintSubject {
  return subject(day, { eventTypeId: `type-${String(index)}` });
}

/** The ledger of a server whose configuration holds `variables`, loaded afresh. */
async function ledgerOf(variables: Readonly<Record<string, string>>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return import('./ledger');
}

describe('the withdrawal ledger', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  /** Saves the owner's value of a parameter that the ledger reads. */
  async function setParameter(
    parameterKey: 'display.timeZone' | 'imports.duplicateMaxDateGapDays',
    value: string | number,
  ): Promise<void> {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey, value })
      .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value } });
  }

  /** Runs `write` in a transaction at the instant `instant`. */
  async function writeAt(
    instant: EpochMs,
    write: (tx: Transaction) => Promise<void>,
  ): Promise<void> {
    const restore = installFakeClock(fixedClock(instant));
    try {
      await db.transaction(write);
    } finally {
      restore();
    }
  }

  async function withdraw(entry: FingerprintSubject, instant: EpochMs = AT): Promise<void> {
    await writeAt(instant, async (tx) => recordFingerprint(tx, entry));
  }

  async function match(...subjects: FingerprintSubject[]) {
    return matchesWithdrawalFingerprint(db, subjects);
  }

  /** Every column of every fingerprint, the hash in hexadecimal. */
  async function fingerprintRows() {
    const rows = await db
      .select()
      .from(withdrawalFingerprints)
      .orderBy(asc(withdrawalFingerprints.id));
    return rows.map((row) => ({
      ...row,
      fingerprint: Buffer.from(row.fingerprint).toString('hex'),
    }));
  }

  /** Every column of every deleted-player entry, the hash in hexadecimal. */
  async function deletedPlayerRows() {
    const rows = await db.select().from(deletedPlayerEntries).orderBy(asc(deletedPlayerEntries.id));
    return rows.map((row) => ({
      ...row,
      fingerprint: Buffer.from(row.fingerprint).toString('hex'),
    }));
  }

  describe('the withdrawn-events counter', () => {
    it('[DSN-29] [CL-DSN-04] counts 0 without a row, then adds 1 per withdrawal or decline and the number of events of a deleted player, in one dateless row', async () => {
      await expect(withdrawnEventCount(db)).resolves.toBe(0);

      await db.transaction(async (tx) => incrementWithdrawnEventCount(tx, 1));
      await db.transaction(async (tx) => incrementWithdrawnEventCount(tx, 3));
      await db.transaction(async (tx) => incrementWithdrawnEventCount(tx, 0));

      await expect(withdrawnEventCount(db)).resolves.toBe(4);
      await expect(db.select().from(withdrawnEventCounter)).resolves.toStrictEqual([
        { id: 1, value: 4 },
      ]);
    });

    it('[DSN-29] [CL-TRV-06] raises the counter to the value of a restored backup and never lowers it', async () => {
      await db.transaction(async (tx) => keepWithdrawnCountAtLeast(tx, 5));
      await expect(withdrawnEventCount(db)).resolves.toBe(5);

      await db.transaction(async (tx) => keepWithdrawnCountAtLeast(tx, 3));
      await expect(withdrawnEventCount(db)).resolves.toBe(5);

      await db.transaction(async (tx) => keepWithdrawnCountAtLeast(tx, 7));
      await expect(withdrawnEventCount(db)).resolves.toBe(7);
    });

    it.each([-1, 1.5])(
      '[DSN-29] refuses an increment of %s, so that nothing lowers the counter',
      async (step) => {
        await db.transaction(async (tx) => incrementWithdrawnEventCount(tx, 2));

        await expect(
          db.transaction(async (tx) => incrementWithdrawnEventCount(tx, step)),
        ).rejects.toStrictEqual(
          new RangeError(
            `The withdrawn-events counter moves by whole numbers, not ${String(step)}.`,
          ),
        );
        await expect(withdrawnEventCount(db)).resolves.toBe(2);
      },
    );

    it('[DSN-29] refuses a negative value to keep, which no manifest holds', async () => {
      await db.transaction(async (tx) => incrementWithdrawnEventCount(tx, 2));

      await expect(db.transaction(async (tx) => keepWithdrawnCountAtLeast(tx, -1))).rejects.toThrow(
        RangeError,
      );
      await expect(withdrawnEventCount(db)).resolves.toBe(2);
    });
  });

  describe('the fingerprints', () => {
    it('[DSN-29] [CL-DSN-06] stores only the HMAC-SHA-256 under FINGERPRINT_KEY of `<player uuid>|<type slug>|<YYYY-MM-DD>` and its creation instant', async () => {
      await withdraw(subject('2026-03-09'));

      await expect(fingerprintRows()).resolves.toStrictEqual([
        {
          id: 1,
          fingerprint: hmacOf(`${PLAYER}|${TYPE}|2026-03-09`),
          createdAt: new Date(AT),
        },
      ]);
    });

    it('[CL-DSN-06] [TRV-72] takes the day of an instant in display.timeZone, read at each call', async () => {
      await setParameter('display.timeZone', 'America/New_York');
      await withdraw(subject(LATE_EVENING_IN_NEW_YORK));
      await setParameter('display.timeZone', 'Europe/Paris');
      await withdraw(subject(LATE_EVENING_IN_NEW_YORK));

      const rows = await fingerprintRows();

      expect(rows.map(({ fingerprint }) => fingerprint)).toStrictEqual([
        hmacOf(`${PLAYER}|${TYPE}|2026-03-09`),
        hmacOf(`${PLAYER}|${TYPE}|2026-03-10`),
      ]);
    });

    it('[CL-DSN-06] writes the player identifier in lowercase, as the data model fixes it', async () => {
      await withdraw(subject(DAY, { playerId: PLAYER.toUpperCase() }));

      const [row] = await fingerprintRows();

      expect(row?.fingerprint).toBe(hmacOf(`${PLAYER}|${TYPE}|2026-03-01`));
      await expect(match(subject(DAY))).resolves.toStrictEqual(['exact']);
    });

    it('[CL-DSN-07] keeps one fingerprint for a second withdrawal of the same player, type and day, dated by the later of the two', async () => {
      await withdraw(subject(DAY), AT);
      await withdraw(subject(DAY), LATER);
      await withdraw(subject(DAY), EARLIER);

      const rows = await fingerprintRows();

      expect(rows.map(({ createdAt }) => createdAt)).toStrictEqual([new Date(LATER)]);
    });
  });

  describe('matchesWithdrawalFingerprint', () => {
    it('[CL-DSN-06] [CL-IMP-28] answers exact on the day, window within the default 2 days on either side, none beyond or for another player or type, in the order asked', async () => {
      await withdraw(subject(DAY));

      await expect(
        match(
          subject(DAY),
          subject('2026-02-27'),
          subject('2026-03-03'),
          subject('2026-02-26'),
          subject('2026-03-04'),
          subject(DAY, { playerId: OTHER_PLAYER }),
          subject(DAY, { eventTypeId: OTHER_TYPE }),
        ),
      ).resolves.toStrictEqual(['exact', 'window', 'window', 'none', 'none', 'none', 'none']);
    });

    it('[CL-DSN-06] [CL-IMP-34] reads imports.duplicateMaxDateGapDays at each call, a window of 0 serving the exact-day check of the derivation', async () => {
      await withdraw(subject(DAY));
      const days = ['2026-02-21', '2026-02-22', '2026-02-27', '2026-02-28', '2026-03-01'];
      const subjects = days.map((day) => subject(day));

      await setParameter('imports.duplicateMaxDateGapDays', 7);
      await expect(match(...subjects)).resolves.toStrictEqual([
        'none',
        'window',
        'window',
        'window',
        'exact',
      ]);
      await setParameter('imports.duplicateMaxDateGapDays', 1);
      await expect(match(...subjects)).resolves.toStrictEqual([
        'none',
        'none',
        'none',
        'window',
        'exact',
      ]);
      await setParameter('imports.duplicateMaxDateGapDays', 0);
      await expect(match(...subjects)).resolves.toStrictEqual([
        'none',
        'none',
        'none',
        'none',
        'exact',
      ]);
    });

    it('[CL-DSN-06] [TRV-72] gives an instant the day of display.timeZone, read at each call', async () => {
      await setParameter('imports.duplicateMaxDateGapDays', 0);
      await withdraw(subject('2026-03-09'));

      await setParameter('display.timeZone', 'America/New_York');
      await expect(match(subject(LATE_EVENING_IN_NEW_YORK))).resolves.toStrictEqual(['exact']);
      await setParameter('display.timeZone', 'Europe/Paris');
      await expect(match(subject(LATE_EVENING_IN_NEW_YORK))).resolves.toStrictEqual(['none']);
    });

    it('[CL-DSN-06] answers exact for a subject on a fingerprint’s day even when another lies within its window', async () => {
      await withdraw(subject(DAY));
      await withdraw(subject('2026-03-02'));

      await expect(
        match(subject('2026-03-02'), subject(DAY), subject('2026-02-28')),
      ).resolves.toStrictEqual(['exact', 'exact', 'window']);
    });

    it('[CL-IMP-28] [CL-TRV-06] answers a list of 5,000 subjects at a window of 7 days, whose candidates pass the parameters that one statement can bind, each in its place', async () => {
      await setParameter('imports.duplicateMaxDateGapDays', WIDEST_WINDOW);
      const middle = LARGE_LIST / 2;
      const last = LARGE_LIST - 1;
      // The first subject matches through its first candidate (d − 7) and the last
      // through its last (d + 7), so that every place of the list is read.
      await withdraw(typed(0, '2026-02-22'));
      await withdraw(typed(middle));
      await withdraw(typed(middle + 1, '2026-03-09'));
      await withdraw(typed(last, '2026-03-08'));
      const answers = new Map([
        [0, 'window'],
        [middle, 'exact'],
        [last, 'window'],
      ]);

      await expect(
        match(...Array.from({ length: LARGE_LIST }, (_, index) => typed(index))),
      ).resolves.toStrictEqual(
        Array.from({ length: LARGE_LIST }, (_, index) => answers.get(index) ?? 'none'),
      );
    });

    it('[CL-TRV-06] [CL-DSN-07] answers only by the fingerprints recorded after the instant given, one recorded at that instant left out, and by all of them without it', async () => {
      await withdraw(subject(DAY));
      const subjects = [subject(DAY), subject('2026-03-03')];
      const since = async (instant: EpochMs) => matchesWithdrawalFingerprint(db, subjects, instant);

      await expect(since(toEpochMs(AT - 1))).resolves.toStrictEqual(['exact', 'window']);
      await expect(since(AT)).resolves.toStrictEqual(['none', 'none']);
      await expect(match(...subjects)).resolves.toStrictEqual(['exact', 'window']);

      await withdraw(subject(DAY), LATER);

      await expect(since(AT)).resolves.toStrictEqual(['exact', 'window']);
    });

    it('answers an empty list without a query', async () => {
      const { db: refusing, attempts } = noQueryDatabase();

      await expect(matchesWithdrawalFingerprint(refusing, [])).resolves.toStrictEqual([]);
      expect(attempts()).toStrictEqual([]);
    });
  });

  describe('eraseMatchingFingerprints', () => {
    it('[CL-DSN-06] [CL-IMP-28] erases the fingerprints that a recorded flagged event matches, on its day and within the window, and no other', async () => {
      const kept = [
        subject('2026-03-04'),
        subject(DAY, { playerId: OTHER_PLAYER }),
        subject(DAY, { eventTypeId: OTHER_TYPE }),
      ];
      for (const entry of [subject('2026-02-27'), subject(DAY), subject('2026-03-03'), ...kept]) {
        await withdraw(entry);
      }

      await db.transaction(async (tx) => eraseMatchingFingerprints(tx, subject(DAY)));

      const rows = await fingerprintRows();
      expect(rows.map(({ fingerprint }) => fingerprint)).toStrictEqual([
        hmacOf(`${PLAYER}|${TYPE}|2026-03-04`),
        hmacOf(`${OTHER_PLAYER}|${TYPE}|2026-03-01`),
        hmacOf(`${PLAYER}|${OTHER_TYPE}|2026-03-01`),
      ]);
    });

    it('[CL-DSN-06] reads the window and the zone at each call', async () => {
      await withdraw(subject('2026-03-09'));
      await withdraw(subject('2026-03-10'));
      await setParameter('imports.duplicateMaxDateGapDays', 0);
      await setParameter('display.timeZone', 'America/New_York');

      await db.transaction(async (tx) =>
        eraseMatchingFingerprints(tx, subject(LATE_EVENING_IN_NEW_YORK)),
      );

      const rows = await fingerprintRows();
      expect(rows.map(({ fingerprint }) => fingerprint)).toStrictEqual([
        hmacOf(`${PLAYER}|${TYPE}|2026-03-10`),
      ]);
    });
  });

  describe('the deleted-player entries', () => {
    it('[CL-JOU-24] stores only the keyed hash of the player identifier and its creation instant, and finds him by it alone', async () => {
      await expect(isDeletedPlayer(db, PLAYER)).resolves.toBe(false);

      await writeAt(AT, async (tx) => recordDeletedPlayer(tx, PLAYER));

      await expect(deletedPlayerRows()).resolves.toStrictEqual([
        { id: 1, fingerprint: hmacOf(PLAYER), createdAt: new Date(AT) },
      ]);
      await expect(isDeletedPlayer(db, PLAYER)).resolves.toBe(true);
      await expect(isDeletedPlayer(db, PLAYER.toUpperCase())).resolves.toBe(true);
      await expect(isDeletedPlayer(db, OTHER_PLAYER)).resolves.toBe(false);
    });

    it('[CL-JOU-24] hashes the identifier in lowercase, and keeps one entry for a second deletion, dated by the later of the two', async () => {
      await writeAt(AT, async (tx) => recordDeletedPlayer(tx, PLAYER.toUpperCase()));
      await writeAt(LATER, async (tx) => recordDeletedPlayer(tx, PLAYER));
      await writeAt(EARLIER, async (tx) => recordDeletedPlayer(tx, PLAYER));

      await expect(deletedPlayerRows()).resolves.toStrictEqual([
        { id: 1, fingerprint: hmacOf(PLAYER), createdAt: new Date(LATER) },
      ]);
    });
  });

  it('[DSN-29] gives out no hash: the counter is the only ledger value an operation returns, and none logs or journals', async () => {
    const logged = (['debug', 'info', 'warn', 'error', 'log'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    // The most talkative level, so that even a debug line would be seen.
    const ledger = await ledgerOf({ LOG_LEVEL: 'debug' });
    const operations: readonly (() => Promise<unknown>)[] = [
      async () => db.transaction(async (tx) => ledger.recordFingerprint(tx, subject(DAY))),
      async () => db.transaction(async (tx) => ledger.recordDeletedPlayer(tx, PLAYER)),
      async () => db.transaction(async (tx) => ledger.incrementWithdrawnEventCount(tx, 1)),
      async () => db.transaction(async (tx) => ledger.keepWithdrawnCountAtLeast(tx, 1)),
      async () => ledger.matchesWithdrawalFingerprint(db, [subject(DAY)]),
      async () => ledger.isDeletedPlayer(db, PLAYER),
      async () => ledger.withdrawnEventCount(db),
      async () => db.transaction(async (tx) => ledger.eraseMatchingFingerprints(tx, subject(DAY))),
    ];

    const given: unknown[] = [];
    for (const operation of operations) {
      given.push(await operation());
    }

    expect(given).toStrictEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      ['exact'],
      true,
      1,
      undefined,
    ]);
    expect(logged.flatMap((spy) => spy.mock.calls)).toStrictEqual([]);
    await expect(db.select({ entries: count() }).from(journalEntries)).resolves.toStrictEqual([
      { entries: 0 },
    ]);
  });

  describe('without a valid key', () => {
    it.each([
      ['no FINGERPRINT_KEY', { FINGERPRINT_KEY: '' }],
      ['an invalid configuration', { LOG_LEVEL: 'INFO' }],
    ])(
      'throws, naming the variable and never a value, at each operation that hashes, on %s',
      async (_case, variables) => {
        const ledger = await ledgerOf(variables);
        const hashing: readonly (() => Promise<unknown>)[] = [
          async () => db.transaction(async (tx) => ledger.recordFingerprint(tx, subject(DAY))),
          async () => ledger.matchesWithdrawalFingerprint(db, [subject(DAY)]),
          async () =>
            db.transaction(async (tx) => ledger.eraseMatchingFingerprints(tx, subject(DAY))),
          async () => db.transaction(async (tx) => ledger.recordDeletedPlayer(tx, PLAYER)),
          async () => ledger.isDeletedPlayer(db, PLAYER),
        ];

        for (const operation of hashing) {
          await expect(operation()).rejects.toStrictEqual(new Error(MISSING_KEY));
        }
        await expect(fingerprintRows()).resolves.toStrictEqual([]);
      },
    );

    it('keeps the counter, which needs no key', async () => {
      const ledger = await ledgerOf({ FINGERPRINT_KEY: '' });

      await db.transaction(async (tx) => ledger.incrementWithdrawnEventCount(tx, 2));
      await db.transaction(async (tx) => ledger.keepWithdrawnCountAtLeast(tx, 3));

      await expect(ledger.withdrawnEventCount(db)).resolves.toBe(3);
    });
  });
});

describe('fingerprintSubjectOf', () => {
  it('[CL-DSN-06] takes an event’s instant when it has one, its written date otherwise, and throws on an event with neither', () => {
    const event = {
      playerId: PLAYER,
      eventTypeId: TYPE,
      referenceAt: new Date(LATE_EVENING_IN_NEW_YORK),
      referenceDateOn: '2026-03-10',
    };

    expect(fingerprintSubjectOf(event)).toStrictEqual({
      playerId: PLAYER,
      eventTypeId: TYPE,
      reference: LATE_EVENING_IN_NEW_YORK,
    });
    expect(fingerprintSubjectOf({ ...event, referenceAt: null })).toStrictEqual({
      playerId: PLAYER,
      eventTypeId: TYPE,
      reference: '2026-03-10',
    });
    expect(() =>
      fingerprintSubjectOf({ ...event, referenceAt: null, referenceDateOn: null }),
    ).toThrow(new Error('An event has neither a reference instant nor a reference date.'));
  });
});
