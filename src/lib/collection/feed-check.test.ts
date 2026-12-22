import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  DATABASE_TEST_TIMEOUT_MS,
  incidents,
  journalEntries,
  pressSources,
} from '@/lib/db';
import { fakePressFeeds } from '@/lib/press-feeds';
import { insertPressSource } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { FakePressFeeds } from '@/lib/press-feeds';

// The quota guard as the check meets it: the real guard, which keeps each request it is
// given, or a deferral that a test asks for, which the press feeds never get (C-10).
const guard = vi.hoisted(() => ({ requests: new Array<unknown>(), defers: false }));

vi.mock(import('@/lib/quotas'), async (importOriginal) => {
  const actual = await importOriginal();
  const withQuota: typeof actual.withQuota = async (db, request, call) => {
    guard.requests.push(request);
    return guard.defers
      ? { ok: false, error: { kind: 'deferred', availableAt: null } }
      : actual.withQuota(db, request, call);
  };
  return { ...actual, withQuota };
});

const PROCESS_FAKE = Symbol.for('egoscope.press-feeds.fake');
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const CHECK_DEADLINE = toEpochMs(AT + 20_000);
const PRESS_FEEDS_REQUEST = { service: 'pressFeeds', estimate: { requests: 1 }, priority: true };
const ITEM = { title: 'Rookie guard signs an extension', published: '2026-11-24T18:30:00-05:00' };
/** An address that only the test serves, under the invented host of `name`. */
const feedOf = (name: string): string => `https://check-${name}.example.test/feed.xml`;
const WORKING = feedOf('baseline');
const SILENT = feedOf('courtside');
const ERRING = feedOf('dunk');
const LOCKED = feedOf('fastbreak');
const NOT_A_FEED = feedOf('glass');
const UNREADABLE = feedOf('hardwood');

/** The check of the press feeds of a fresh process, over its fake press feeds. */
async function loadWithFakes() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'press-feeds');
  return import('./feed-check');
}

/** The check of a fresh process whose configuration is invalid, without fakes. */
async function loadMisconfigured() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', '');
  vi.stubEnv('LOG_LEVEL', 'INFO');
  return import('./feed-check');
}

describe('the press feeds in the installation check', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakePressFeeds;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    guard.requests = [];
    guard.defers = false;
    onTestFinished(installFakeClock(fixedClock(AT)));
    fake = fakePressFeeds();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A source of `outletName` whose feed is at `feedUrl`, active unless `overrides` says otherwise. */
  const source = async (
    outletName: string,
    feedUrl: string,
    overrides: Partial<typeof pressSources.$inferInsert> = {},
  ) => {
    const row = await insertPressSource(db, {
      overrides: { outletName, feedUrl, feedUrlKey: feedUrl, ...overrides },
    });
    return row.id;
  };
  const stored = async () => ({
    sources: await db.select().from(pressSources),
    journal: await db.$count(journalEntries),
    incidents: await db.$count(incidents),
  });

  it('[TRV-47] [COL-41] reads each active source once, by outlet name, and says for each what to do', async () => {
    const urls = [UNREADABLE, NOT_A_FEED, LOCKED, ERRING, SILENT, WORKING];
    fake.publish(WORKING, { items: [ITEM] });
    fake.failNext(ERRING, [{ kind: 'http_error', status: 503 }]);
    fake.failNext(LOCKED, [{ kind: 'requires_identification' }]);
    fake.failNext(NOT_A_FEED, [{ kind: 'not_a_feed' }]);
    fake.failNext(UNREADABLE, [{ kind: 'unreadable' }]);
    const ids = [
      await source('Hardwood Journal', UNREADABLE),
      await source('Glass Cleaners', NOT_A_FEED),
      await source('Fastbreak Notes', LOCKED),
      await source('Dunk Report', ERRING),
      await source('Courtside Daily', SILENT),
      await source('Baseline Wire', WORKING),
    ];
    await source('Arena Times', feedOf('arena'), { activationStatus: 'deactivated' });
    await source('Alley Oop', feedOf('alley'), {
      activationStatus: 'withdrawn',
      withdrawnAt: new Date(AT),
    });
    const before = await stored();
    const reads = vi.spyOn(fake, 'readFeed');
    const { checkFeeds } = await loadWithFakes();

    const check = await checkFeeds(db);

    expect(check.overall).toStrictEqual({
      status: 'failed',
      sentence:
        'At least one active press source could not be read: open the press sources and check the address of each one that failed.',
    });
    expect(check.sources).toStrictEqual([
      {
        pressSourceId: ids[5],
        outletName: 'Baseline Wire',
        outcome: { ok: true },
        sentence: 'The feed was read.',
      },
      {
        pressSourceId: ids[4],
        outletName: 'Courtside Daily',
        outcome: { ok: false, error: { kind: 'unreachable' } },
        sentence: 'The feed did not answer: open the press sources and check its address.',
      },
      {
        pressSourceId: ids[3],
        outletName: 'Dunk Report',
        outcome: { ok: false, error: { kind: 'http_error', status: 503 } },
        sentence: 'The feed answered with error 503: open the press sources and check its address.',
      },
      {
        pressSourceId: ids[2],
        outletName: 'Fastbreak Notes',
        outcome: { ok: false, error: { kind: 'requires_identification' } },
        sentence:
          'The feed now asks for identification: open the press sources and replace it with a public feed of the outlet.',
      },
      {
        pressSourceId: ids[1],
        outletName: 'Glass Cleaners',
        outcome: { ok: false, error: { kind: 'not_a_feed' } },
        sentence:
          'The address now leads to a page, not to a news feed: open the press sources and enter the address of the feed itself.',
      },
      {
        pressSourceId: ids[0],
        outletName: 'Hardwood Journal',
        outcome: { ok: false, error: { kind: 'unreadable' } },
        sentence:
          "The feed's content cannot be read: if the next collection fails too, open the press sources and check its address.",
      },
    ]);
    expect(reads.mock.calls.map(([, request]) => request)).toStrictEqual(
      expect.arrayContaining(urls.map((url) => ({ url, knownVersion: null }))),
    );
    expect(reads).toHaveBeenCalledTimes(urls.length);
    expect(await stored()).toStrictEqual(before);
  });

  it('[TRV-47] [TRV-03] reads every source inside the quota guard, counted and never deferred, within one shared deadline', async () => {
    for (const url of [WORKING, SILENT]) {
      fake.publish(url, { items: [ITEM] });
      await source('Baseline Wire', url);
    }
    const reads = vi.spyOn(fake, 'readFeed');
    const { checkFeeds } = await loadWithFakes();

    const check = await checkFeeds(db);

    expect(check.overall).toStrictEqual({
      status: 'succeeded',
      sentence: 'Every active press source was read.',
    });
    expect(guard.requests).toStrictEqual([PRESS_FEEDS_REQUEST, PRESS_FEEDS_REQUEST]);
    const contexts = reads.mock.calls.map(([context]) => context);
    expect(contexts.map(({ deadline }) => deadline)).toStrictEqual([
      CHECK_DEADLINE,
      CHECK_DEADLINE,
    ]);
    expect(new Set(contexts.map(({ signal }) => signal)).size).toBe(1);
  });

  it('[TRV-47] lists two sources of one outlet in the order of their registration', async () => {
    const first = await source('Courtside Daily', SILENT);
    const second = await source('Courtside Daily', WORKING);
    // A row that changes moves to the end of the table, after the second source.
    await db.update(pressSources).set({ silencePeriodDays: 4 }).where(eq(pressSources.id, first));
    const { checkFeeds } = await loadWithFakes();

    const check = await checkFeeds(db);

    expect(check.sources.map(({ pressSourceId }) => pressSourceId)).toStrictEqual([first, second]);
  });

  it('[TRV-47] says without failing that no source is active, and reads nothing', async () => {
    await source('Arena Times', feedOf('arena'), { activationStatus: 'deactivated' });
    const reads = vi.spyOn(fake, 'readFeed');
    const { checkFeeds } = await loadWithFakes();

    expect(await checkFeeds(db)).toStrictEqual({
      overall: {
        status: 'no_source',
        sentence:
          'No press source is active, so no feed was read: add a source in the press sources.',
      },
      sources: [],
    });
    expect(reads).not.toHaveBeenCalled();
  });

  it('[TRV-47] says that this installation reads no press feed, and reads nothing', async () => {
    await source('Baseline Wire', WORKING);
    const { checkFeeds } = await loadMisconfigured();

    expect(await checkFeeds(db)).toStrictEqual({
      overall: {
        status: 'not_configured',
        sentence:
          'Feeds cannot be read on this installation: correct its configuration, then run the check again.',
      },
      sources: [],
    });
    expect(guard.requests).toStrictEqual([]);
  });

  it('refuses as a bug a read of the press feeds that the quota guard deferred', async () => {
    await source('Baseline Wire', WORKING);
    guard.defers = true;
    const { checkFeeds } = await loadWithFakes();

    await expect(checkFeeds(db)).rejects.toThrow(
      'The quota guard deferred a read of the press feeds, which it never defers.',
    );
  });
});
