import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { accounts, journalEntries, sessions } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import {
  check,
  CHOSEN,
  chosenOn,
  cookieJar,
  logIn,
  openServer,
  requestHarness,
  START,
} from './request-harness';

import type { Database, DatabaseResult, Transaction } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

// The logout as the requests reach it (IHM-08, TRV-62, DSN-33, CL-IHM-10): the sessions end in
// the database first, and the cookie goes only once the database has answered.

// The session cookie of the requests, which the `next/headers` mock below gives them.
const jar = cookieJar();

// The database behind `getDb()`.
const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The cookies of one request: those the device sent, and those the response sets.
vi.mock(import('next/headers'), () => ({ cookies: async () => jar.cookies() }));

const { instance, lastSent, device } = requestHarness(jar, vi);

type Auth = Awaited<ReturnType<typeof instance>>;
type Scope = Parameters<Auth['logOut']>[0];

const DATABASE_SUITE = { timeout: DATABASE_TEST_TIMEOUT_MS };
const SCOPES = ['this-device', 'all-devices'] as const satisfies readonly Scope[];
const DAY = 86_400_000;
// 31 days: one more than the 30 days without use (`auth.sessionIdleDays`) that expire a session.
const PAST_IDLE_EXPIRY = 31 * DAY;
const NO_SESSION = { ok: false, error: { kind: 'no-session' } };
const NOT_CONFIGURED = { ok: false, error: { kind: 'database-not-configured' } };
const OK = { ok: true, value: undefined };
// What a response sets to remove the session cookie, with the attributes its name requires.
const REMOVAL = {
  name: '__Host-egoscope-session',
  value: '',
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
  maxAge: 0,
};
const OPEN = { endedAt: null, endReason: null };
// The first session of the computer, which its choice of the password ended at the start.
const PASSWORD_CHANGED = { endedAt: new Date(START), endReason: 'password_changed' };
const loggedOut = (at: number) => ({ endedAt: new Date(at), endReason: 'logged_out' });

// The computer logs in and chooses the password, then the phone logs in; one instance.
async function twoDevices() {
  const auth = await instance();
  const [computer, phone] = [device('Computer'), device('Phone')];
  await chosenOn(auth, computer);
  await logIn(auth, phone, CHOSEN);
  return { auth, computer, phone };
}

/** Notes every statement that `tx` sends from now on, as its query logger receives it. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

/** Logs `on` out with `scope`, as a request. */
async function logOutOf(auth: Auth, on: ReturnType<typeof device>, scope: Scope) {
  return on.request(async () => auth.logOut(scope));
}

describe('logging out', DATABASE_SUITE, () => {
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    const server = await openServer();
    ({ db, clock } = server);
    harness.getDb.mockReset().mockResolvedValue({ ok: true, db });
    onTestFinished(server.restoreClock);
    return server.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  const journalKeys = async () => {
    const entries = await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
    return entries.map((entry) => entry.key);
  };

  // The sessions in identifier order, the account's ending of every session and the journal.
  const rows = async () => ({
    sessions: await db
      .select({ endedAt: sessions.endedAt, endReason: sessions.endReason })
      .from(sessions)
      .orderBy(asc(sessions.id)),
    account: await db
      .select({
        endedAt: accounts.allSessionsEndedAt,
        reason: accounts.allSessionsEndReason,
      })
      .from(accounts),
    journal: await journalKeys(),
  });

  it.each(SCOPES)(
    '[IHM-08] without a session cookie, answers no-session for %s, asks nothing of the database and sets no cookie',
    async (scope) => {
      const auth = await instance();
      harness.getDb.mockClear();

      await expect(logOutOf(auth, device(), scope)).resolves.toStrictEqual(NO_SESSION);

      expect(harness.getDb).not.toHaveBeenCalled();
      expect(lastSent()).toBeUndefined();
    },
  );

  it('[IHM-08] [TRV-62] logs out this device only: its session ends, the cookie goes, the other device stays logged in', async () => {
    const { auth, phone } = await twoDevices();
    const before = await rows();
    clock.advance(DAY);

    await expect(logOutOf(auth, phone, 'this-device')).resolves.toStrictEqual(OK);

    expect(lastSent()).toStrictEqual(REMOVAL);
    expect(phone.kept.cookie).toBeUndefined();
    const after = await rows();
    expect(after.sessions).toStrictEqual([PASSWORD_CHANGED, OPEN, loggedOut(START + DAY)]);
    expect({ account: after.account, journal: after.journal }).toStrictEqual({
      account: before.account,
      journal: before.journal,
    });
  });

  it('[IHM-08] [TRV-62] leaves the other device of a logout of this device passing the session check', async () => {
    const { auth, computer, phone } = await twoDevices();

    await logOutOf(auth, phone, 'this-device');

    await expect(check(auth, computer)).resolves.toMatchObject({ ok: true });
  });

  it('[IHM-08] [TRV-62] logs out every device: every session ends at one instant, the account records it, one entry is journaled, the cookie goes', async () => {
    const { auth, computer, phone } = await twoDevices();
    const before = await rows();
    clock.advance(DAY);
    const at = START + DAY;

    await expect(logOutOf(auth, phone, 'all-devices')).resolves.toStrictEqual(OK);

    expect(lastSent()).toStrictEqual(REMOVAL);
    const after = await rows();
    expect(after).toStrictEqual({
      sessions: [PASSWORD_CHANGED, loggedOut(at), loggedOut(at)],
      account: [{ endedAt: new Date(at), reason: 'logged_out' }],
      journal: [...before.journal, 'logged_out_everywhere'],
    });
    await expect(check(auth, computer)).resolves.toMatchObject({
      ok: false,
      error: { kind: 'log-in', ended: 'logged_out' },
    });
  });

  it.each(SCOPES)(
    '[IHM-08] [CL-IHM-10] answers no-session for %s from a device whose session another device ended, removes its cookie and changes no row',
    async (scope) => {
      const { auth, computer, phone } = await twoDevices();
      await logOutOf(auth, computer, 'all-devices');
      const third = device('Tablet');
      await logIn(auth, third, CHOSEN);
      const before = await rows();
      clock.advance(DAY);

      await expect(logOutOf(auth, phone, scope)).resolves.toStrictEqual(NO_SESSION);

      expect(lastSent()).toStrictEqual(REMOVAL);
      expect(phone.kept.cookie).toBeUndefined();
      expect(await rows()).toStrictEqual(before);
      await expect(check(auth, third)).resolves.toMatchObject({ ok: true });
    },
  );

  it.each(SCOPES)(
    '[IHM-08] [CL-IHM-10] answers no-session for %s from a device whose session expired, removes its cookie and leaves the third device logged in',
    async (scope) => {
      const auth = await instance();
      const [computer, third] = [device('Computer'), device('Tablet')];
      await chosenOn(auth, computer);
      clock.advance(PAST_IDLE_EXPIRY);
      await logIn(auth, third, CHOSEN);
      const before = await rows();

      await expect(logOutOf(auth, computer, scope)).resolves.toStrictEqual(NO_SESSION);

      expect(lastSent()).toStrictEqual(REMOVAL);
      expect(await rows()).toStrictEqual(before);
      await expect(check(auth, third)).resolves.toMatchObject({ ok: true });
    },
  );

  it.each(SCOPES)(
    '[IHM-08] [CL-IHM-10] answers no-session for %s from a device whose cookie names no session, removes it and ends nothing',
    async (scope) => {
      const { auth, computer } = await twoDevices();
      // A well-formed value whose token no session row holds.
      const stranger = device('Stranger', `${'A'.repeat(43)}.${String(START)}`);
      const before = await rows();

      await expect(logOutOf(auth, stranger, scope)).resolves.toStrictEqual(NO_SESSION);

      expect(lastSent()).toStrictEqual(REMOVAL);
      expect(stranger.kept.cookie).toBeUndefined();
      expect(await rows()).toStrictEqual(before);
      await expect(check(auth, computer)).resolves.toMatchObject({ ok: true });
    },
  );

  it.each(SCOPES)(
    "locks the account's row before it reads a session, so that two endings take turns, for %s",
    async (scope) => {
      const { auth, phone } = await twoDevices();
      const statements: string[] = [];
      const transaction = db.transaction.bind(db);
      vi.spyOn(db, 'transaction').mockImplementationOnce(async (callback, config) =>
        transaction(async (tx) => {
          recordStatements(tx, statements);
          return callback(tx);
        }, config),
      );

      await expect(logOutOf(auth, phone, scope)).resolves.toStrictEqual(OK);

      expect(statements[0]).toMatch(/ from "accounts" for update$/u);
      expect(statements[1]).toMatch(/ from "sessions" where "sessions"\."token_hash" = \$1$/u);
    },
  );

  it.each(SCOPES)(
    '[IHM-08] [TRV-62] keeps the cookie and the open session of a device when the database is not ready, for %s',
    async (scope) => {
      const { phone } = await twoDevices();
      const before = await rows();
      harness.getDb.mockReset().mockResolvedValue({
        ok: false,
        error: { kind: 'database-not-configured' },
      });
      const fresh = await instance();

      await expect(logOutOf(fresh, phone, scope)).resolves.toStrictEqual(NOT_CONFIGURED);

      expect(lastSent()).toBeUndefined();
      expect(phone.kept.cookie).toBeDefined();
      expect(await rows()).toStrictEqual(before);
    },
  );

  it.each(SCOPES)(
    '[IHM-08] [TRV-62] keeps the cookie and every open session when the database throws for %s',
    async (scope) => {
      const { auth, phone } = await twoDevices();
      const before = await rows();
      const dropped = new Error('Connection terminated unexpectedly');
      vi.spyOn(db, 'transaction').mockRejectedValueOnce(dropped);

      await expect(logOutOf(auth, phone, scope)).rejects.toBe(dropped);

      expect(lastSent()).toBeUndefined();
      expect(phone.kept.cookie).toBeDefined();
      expect(await rows()).toStrictEqual(before);
    },
  );

  it.each(SCOPES)(
    '[IHM-08] [TRV-62] keeps the cookie and every open session when the commit fails for %s',
    async (scope) => {
      const { auth, phone } = await twoDevices();
      const before = await rows();
      const dropped = new Error('Connection terminated unexpectedly');
      const transaction = db.transaction.bind(db);
      // The statements run and the transaction then fails, as a failed commit would: it rolls back.
      vi.spyOn(db, 'transaction').mockImplementationOnce(async (callback, config) =>
        transaction(async (tx) => {
          await callback(tx);
          throw dropped;
        }, config),
      );

      await expect(logOutOf(auth, phone, scope)).rejects.toBe(dropped);

      expect(lastSent()).toBeUndefined();
      expect(phone.kept.cookie).toBeDefined();
      expect(await rows()).toStrictEqual(before);
    },
  );

  it.each(SCOPES)(
    '[IHM-08] [TRV-62] logs the owner out at the next try after a database failure for %s',
    async (scope) => {
      const { auth, phone } = await twoDevices();
      const before = await rows();
      const dropped = new Error('Connection terminated unexpectedly');
      vi.spyOn(db, 'transaction').mockRejectedValueOnce(dropped);
      await expect(logOutOf(auth, phone, scope)).rejects.toBe(dropped);
      clock.advance(DAY);
      const at = START + DAY;

      await expect(logOutOf(auth, phone, scope)).resolves.toStrictEqual(OK);

      expect(lastSent()).toStrictEqual(REMOVAL);
      expect(phone.kept.cookie).toBeUndefined();
      expect(await rows()).toStrictEqual(
        scope === 'all-devices'
          ? {
              sessions: [PASSWORD_CHANGED, loggedOut(at), loggedOut(at)],
              account: [{ endedAt: new Date(at), reason: 'logged_out' }],
              journal: [...before.journal, 'logged_out_everywhere'],
            }
          : { ...before, sessions: [PASSWORD_CHANGED, OPEN, loggedOut(at)] },
      );
    },
  );

  it.each(SCOPES)(
    '[IHM-08] [TRV-62] keeps the cookie and the open session when the database is unreachable at the first request, for %s',
    async (scope) => {
      const { phone } = await twoDevices();
      const before = await rows();
      const dropped = new Error('Connection terminated unexpectedly');
      vi.spyOn(db, 'transaction').mockRejectedValueOnce(dropped);
      const fresh = await instance();

      await expect(logOutOf(fresh, phone, scope)).rejects.toBe(dropped);

      expect(lastSent()).toBeUndefined();
      expect(phone.kept.cookie).toBeDefined();
      expect(await rows()).toStrictEqual(before);
    },
  );
});
