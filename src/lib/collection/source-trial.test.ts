import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { createTestDatabase, DATABASE_TEST_TIMEOUT_MS } from '@/lib/db';
import { fakePressFeeds } from '@/lib/press-feeds';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { previewTrial, sourceRefusalMessage } from './source-trial';

import type { Trial } from './source-trial';
import type { Database } from '@/lib/db';
import type { FakeItem, PressFeedsError } from '@/lib/press-feeds';
import type { Result } from '@/lib/result';

// The quota guard as the trial read meets it: the real guard, which keeps each request it
// is given and says whether a call of the press feeds runs inside it (TRV-03, C-10).
const guard = vi.hoisted(() => ({ requests: new Array<unknown>(), isOpen: false }));

vi.mock(import('@/lib/quotas'), async (importOriginal) => {
  const actual = await importOriginal();
  const withQuota: typeof actual.withQuota = async (db, request, call) => {
    guard.requests.push(request);
    return actual.withQuota(db, request, async () => {
      guard.isOpen = true;
      try {
        return await call();
      } finally {
        guard.isOpen = false;
      }
    });
  };
  return { ...actual, withQuota };
});

const tableName = z.object({ name: z.string() });
const tableCount = z.object({ name: z.string(), count: z.number() });
const tableNames = z.object({ rows: z.array(tableName) });
const tableCounts = z.object({ rows: z.array(tableCount) });
// The tables a read of a source would write to, were it stored: the source and its
// periods, its articles and their traces, its reads, counts, gaps and incidents, the journal.
const COLLECTION_TABLES = [
  'press_sources',
  'press_source_deactivations',
  'articles',
  'article_sightings',
  'dedup_traces',
  'collection_source_reads',
  'press_source_daily_counts',
  'collection_gaps',
  'press_source_incidents',
  'journal_entries',
];
const PROCESS_FAKE = Symbol.for('egoscope.press-feeds.fake');
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const FEED = 'https://hoops.example.test/feed.xml';
const NEW_YORK = 'America/New_York';
const TIMED = { title: 'Rookie guard signs an extension', published: '2026-11-24T18:30:00-05:00' };
const UNZONED = { title: 'Coach previews the road trip', published: '2026-11-23T20:00:00' };
const DAY_ONLY = { title: 'Injury report', updated: '2026-11-22' };
const UNDATED = { title: 'Season notes' };
const TRIAL: Trial = {
  feedUrl: FEED,
  readAt: AT,
  declaredLanguage: 'en-US',
  items: [
    { title: TIMED.title, date: '2026-11-24T23:30:00.000Z' },
    { title: UNZONED.title, date: '2026-11-23T20:00:00' },
    { title: DAY_ONLY.title, date: '2026-11-22' },
    { title: UNDATED.title, date: null },
  ],
};

// The instants a run retains for the items above, without an outlet zone (UTC−12 for a
// wall time or a day) and in New York (UTC−5 in November).
const TIMED_AT = toEpochMs(Date.UTC(2026, 10, 24, 23, 30));
const UNZONED_AT = toEpochMs(Date.UTC(2026, 10, 24, 8));
const UNZONED_IN_NEW_YORK = toEpochMs(Date.UTC(2026, 10, 24, 1));
const DAY_ONLY_AT = toEpochMs(Date.UTC(2026, 10, 23, 11, 59, 59, 999));
const DAY_ONLY_IN_NEW_YORK = toEpochMs(Date.UTC(2026, 10, 23, 4, 59, 59, 999));
const LATE_AT = toEpochMs(Date.UTC(2026, 10, 25, 8));

/** The trial-read module over the fake press feeds of a fresh process. */
async function loadWithFakes() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'press-feeds');
  return import('./source-trial');
}

/** The trial-read module of a fresh process whose configuration is invalid, without fakes. */
async function loadMisconfigured() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', '');
  vi.stubEnv('LOG_LEVEL', 'INFO');
  return import('./source-trial');
}

/** Publishes `items` at `FEED` and returns the spy on the reads of the fake. */
function publish(items: readonly FakeItem[], language?: string) {
  const fake = fakePressFeeds();
  fake.publish(FEED, language === undefined ? { items } : { language, items });
  return vi.spyOn(fake, 'readFeed');
}

/** The value of a result that must be a success. */
function valueOf<T>(result: Result<T, unknown>): T {
  if (!result.ok) {
    throw new Error('The step failed.');
  }
  return result.value;
}

/** `TRIAL` with its items replaced. */
const withItems = (items: Trial['items']): Trial => ({ ...TRIAL, items });

describe('the trial read of a press source', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let loaded: Awaited<ReturnType<typeof loadWithFakes>>;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    guard.requests = [];
    onTestFinished(installFakeClock(fixedClock(AT)));
    loaded = await loadWithFakes();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The number of rows of every table of the application, by table. */
  async function rowCounts(): Promise<ReadonlyMap<string, number>> {
    const listed = await db.execute(
      sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    const counted = await db.execute(
      sql.join(
        tableNames
          .parse(listed)
          .rows.map(
            ({ name }) =>
              sql`select ${name}::text as name, count(*)::int as count from ${sql.identifier(name)}`,
          ),
        sql` union all `,
      ),
    );
    return new Map(tableCounts.parse(counted).rows.map(({ name, count }) => [name, count]));
  }

  it('[COL-02] [COL-04] [CL-COL-10] reads the feed once and previews each item as a run would retain it, without an outlet zone', async () => {
    const reads = publish([TIMED, UNZONED, DAY_ONLY, UNDATED], ' en-US ');

    const result = await loaded.trialRead(db, `  ${FEED} `);

    expect(result).toStrictEqual({
      ok: true,
      value: {
        trial: TRIAL,
        preview: {
          itemCount: 4,
          declaredLanguage: 'en-US',
          items: [
            { title: TIMED.title, retainedAt: TIMED_AT, precision: 'exact' },
            {
              title: UNZONED.title,
              retainedAt: UNZONED_AT,
              precision: 'approximate',
            },
            {
              title: DAY_ONLY.title,
              retainedAt: DAY_ONLY_AT,
              precision: 'approximate',
            },
            { title: UNDATED.title, retainedAt: AT, precision: 'none' },
          ],
          exactlyDatedCount: 1,
          impreciseDating: true,
        },
      },
    });
    expect(reads).toHaveBeenCalledOnce();
    const [context, request] = reads.mock.calls[0] ?? [];
    expect([context?.deadline, request]).toStrictEqual([
      AT + 20_000,
      { url: FEED, knownVersion: null },
    ]);
  });

  it('[TRV-03] [COL-02] reads the feed inside the quota guard of the press feeds, counted and never deferred', async () => {
    const fake = fakePressFeeds();
    fake.publish(FEED, { items: [TIMED] });
    const read = fake.readFeed;
    const guarded: boolean[] = [];
    vi.spyOn(fake, 'readFeed').mockImplementation(async (context, request) => {
      guarded.push(guard.isOpen);
      return read(context, request);
    });

    valueOf(await loaded.trialRead(db, FEED));

    expect(guard.requests).toStrictEqual([
      { service: 'pressFeeds', estimate: { requests: 1 }, priority: true },
    ]);
    expect(guarded).toStrictEqual([true]);
  });

  it('[CL-COL-10] [COL-02] stores nothing in any table, after a read or after a refused one', async () => {
    const before = await rowCounts();
    expect(COLLECTION_TABLES.filter((table) => !before.has(table))).toStrictEqual([]);
    publish([TIMED, UNZONED, DAY_ONLY, UNDATED]);

    const read = await loaded.trialRead(db, FEED);
    const afterRead = await rowCounts();
    fakePressFeeds().failNext(FEED, [{ kind: 'unreachable' }]);
    const failed = await loaded.trialRead(db, FEED);
    const afterFailure = await rowCounts();
    publish([UNDATED]);
    const undated = await loaded.trialRead(db, FEED);
    const afterUndated = await rowCounts();

    expect([read.ok, failed, undated]).toStrictEqual([
      true,
      { ok: false, error: { kind: 'unreachable' } },
      { ok: false, error: { kind: 'undated' } },
    ]);
    expect([afterRead, afterFailure, afterUndated]).toStrictEqual([before, before, before]);
  });

  it('[COL-02] reads an address whose scheme is written in capitals, at its scheme in lower case', async () => {
    const reads = publish([TIMED]);

    const { trial } = valueOf(await loaded.trialRead(db, 'HTTPS://hoops.example.test/feed.xml'));

    expect(trial.feedUrl).toBe(FEED);
    expect(reads.mock.calls[0]?.[1]).toStrictEqual({ url: FEED, knownVersion: null });
  });

  it('[COL-04] [COL-19] gives no warning for a feed whose items all carry an offset, dates an item by its publication rather than its update, and keeps a feed without language or an item without title', async () => {
    publish([TIMED, { published: '2026-11-25T08:00:00Z', updated: '2026-11-25T09:00:00Z' }]);

    const { trial, preview } = valueOf(await loaded.trialRead(db, FEED));

    expect(preview).toStrictEqual({
      itemCount: 2,
      declaredLanguage: null,
      items: [
        { title: TIMED.title, retainedAt: TIMED_AT, precision: 'exact' },
        { title: null, retainedAt: LATE_AT, precision: 'exact' },
      ],
      exactlyDatedCount: 2,
      impreciseDating: false,
    });
    expect(previewTrial(trial, null)).toStrictEqual({ ok: true, value: preview });
  });

  it('[COL-04] keeps the first 200 items, lists the first ten and cuts long titles and language tags', async () => {
    const many = Array.from({ length: 201 }, (_, index) => ({
      title: `Item ${String(index)}`,
      published: '2026-11-24T10:00:00Z',
    }));
    const long = { title: `${'a'.repeat(499)}😀 and more`, published: '2026-11-24T10:00:00Z' };
    publish([long, ...many], `en-${'x'.repeat(40)}`);

    const result = await loaded.trialRead(db, FEED);

    const { trial, preview } = valueOf(result);
    expect([trial.items.length, trial.items[199]?.title, trial.declaredLanguage]).toStrictEqual([
      200,
      'Item 198',
      `en-${'x'.repeat(32)}`,
    ]);
    expect(trial.items[0]?.title).toBe(`${'a'.repeat(499)}\u{FFFD}`);
    expect(preview.itemCount).toBe(200);
    expect(preview.items.map((item) => item.title)).toStrictEqual([
      `${'a'.repeat(499)}\u{FFFD}`,
      ...many.slice(0, 9).map((item) => item.title),
    ]);
    expect(previewTrial(trial, null)).toStrictEqual({ ok: true, value: preview });
  });

  it('[COL-04] [CA-COL-02] refuses a feed whose items carry no publication or update date, or no item at all', async () => {
    publish([UNDATED, { title: 'Another undated item' }]);
    expect(await loaded.trialRead(db, FEED)).toStrictEqual({
      ok: false,
      error: { kind: 'undated' },
    });

    publish([]);
    expect(await loaded.trialRead(db, FEED)).toStrictEqual({
      ok: false,
      error: { kind: 'undated' },
    });
    expect(sourceRefusalMessage({ kind: 'undated' })).toBe(
      'No item of this feed gives a publication or update date, so it cannot be added as a source.',
    );
  });

  it.each<[PressFeedsError, string]>([
    [
      { kind: 'requires_identification' },
      'Only public sources that can be read without identification are accepted.',
    ],
    [{ kind: 'unreachable' }, 'The feed could not be reached: check the address and try again.'],
    [
      { kind: 'http_error', status: 503 },
      'The feed answered with error 503: check the address and try again.',
    ],
    [
      { kind: 'not_a_feed' },
      'This address leads to a page, not to a news feed: enter the address of the feed itself.',
    ],
    [
      { kind: 'unreadable' },
      "The feed's content cannot be read: try again later, or try another feed of this outlet.",
    ],
  ])(
    '[COL-02] [CA-COL-01] refuses a failed read with its plain reason: %o',
    async (error, message) => {
      publish([TIMED]);
      fakePressFeeds().failNext(FEED, [error]);

      const result = await loaded.trialRead(db, FEED);

      expect(result).toStrictEqual({ ok: false, error });
      expect(sourceRefusalMessage(error)).toBe(message);
    },
  );

  it.each([
    'https://reader:secret@hoops.example.test/feed.xml',
    'https://reader@hoops.example.test/feed.xml',
    'https://:secret@hoops.example.test/feed.xml',
  ])(
    '[DSN-02] [COL-02] [CA-COL-01] refuses an address that carries a credential before any read: %s',
    async (address) => {
      const reads = publish([TIMED]);

      expect(await loaded.trialRead(db, address)).toStrictEqual({
        ok: false,
        error: { kind: 'requires_identification' },
      });
      expect(reads).not.toHaveBeenCalled();
      expect(guard.requests).toStrictEqual([]);
    },
  );

  it.each([
    'ftp://hoops.example.test/feed.xml',
    'hoops.example.test/feed.xml',
    'https://',
    'https:hoops.example.test/feed.xml',
    'ftp://hoops.example.test/?next=https://hoops.example.test/feed.xml',
    `https://hoops.example.test/${'a'.repeat(2049 - 'https://hoops.example.test/'.length)}`,
  ])('[COL-02] refuses an address that is no web address before any read: %s', async (address) => {
    const reads = publish([TIMED]);

    expect(await loaded.trialRead(db, address)).toStrictEqual({
      ok: false,
      error: { kind: 'not_a_web_address' },
    });
    expect(reads).not.toHaveBeenCalled();
    expect(sourceRefusalMessage({ kind: 'not_a_web_address' })).toBe(
      'Enter a feed address that starts with http:// or https://.',
    );
  });

  it('[COL-02] refuses an address that holds a null character before any read', async () => {
    const reads = publish([TIMED]);

    expect(await loaded.trialRead(db, 'https://hoops.example.test/fe\u{0}ed.xml')).toStrictEqual({
      ok: false,
      error: { kind: 'not_a_web_address' },
    });
    expect(reads).not.toHaveBeenCalled();
  });

  it('[COL-02] reads an address of the longest length a trial keeps', async () => {
    const longest = `${FEED}?${'a'.repeat(2048 - FEED.length - 1)}`;
    fakePressFeeds().publish(longest, { items: [TIMED] });

    const result = await loaded.trialRead(db, longest);

    expect(valueOf(result).trial.feedUrl).toBe(longest);
  });

  it('[COL-02] refuses every trial while this installation reads no press feed, its configuration invalid', async () => {
    const reads = publish([TIMED]);
    const misconfigured = await loadMisconfigured();

    expect(await misconfigured.trialRead(db, FEED)).toStrictEqual({
      ok: false,
      error: { kind: 'not_configured' },
    });
    expect([reads.mock.calls, guard.requests]).toStrictEqual([[], []]);
    expect(sourceRefusalMessage({ kind: 'not_configured' })).toBe(
      'Feeds cannot be read on this installation, so no source can be tried.',
    );
  });

  it('[COL-07] [CA-COL-04] names the source that already holds an address', () => {
    const refusal = {
      kind: 'already_registered',
      source: { id: 4, outletName: 'Courtside Daily' },
    } as const;

    expect(sourceRefusalMessage(refusal)).toBe(
      'This address is already registered for the source Courtside Daily.',
    );
  });
});

describe('the preview of a trial passed back', () => {
  it('[CL-COL-10] [COL-04] recomputes instants, precisions, the exact share and the warning for the outlet zone entered', () => {
    expect(previewTrial(TRIAL, 'america/new_york')).toStrictEqual({
      ok: true,
      value: {
        itemCount: 4,
        declaredLanguage: 'en-US',
        items: [
          { title: TIMED.title, retainedAt: TIMED_AT, precision: 'exact' },
          { title: UNZONED.title, retainedAt: UNZONED_IN_NEW_YORK, precision: 'exact' },
          {
            title: DAY_ONLY.title,
            retainedAt: DAY_ONLY_IN_NEW_YORK,
            precision: 'approximate',
          },
          { title: UNDATED.title, retainedAt: AT, precision: 'none' },
        ],
        exactlyDatedCount: 2,
        impreciseDating: true,
      },
    });
  });

  it('[CL-COL-10] [COL-04] lifts the warning of timed items without offset once the outlet zone is entered', () => {
    const unzoned = withItems([
      { title: TIMED.title, date: '2026-11-24T23:30:00.000Z' },
      { title: UNZONED.title, date: '2026-11-23T20:00:00' },
      { title: UNDATED.title, date: null },
    ]);

    expect(previewTrial(unzoned, null)).toMatchObject({
      ok: true,
      value: { exactlyDatedCount: 1, impreciseDating: true },
    });
    expect(previewTrial(unzoned, NEW_YORK)).toMatchObject({
      ok: true,
      value: { exactlyDatedCount: 2, impreciseDating: false },
    });
  });

  it('[COL-04] keeps the warning of items dated without a time whatever the outlet zone', () => {
    const dayOnly = withItems([{ title: DAY_ONLY.title, date: '2026-11-22' }]);

    expect(previewTrial(dayOnly, 'Europe/Paris')).toMatchObject({
      ok: true,
      value: { exactlyDatedCount: 0, impreciseDating: true },
    });
  });

  it('[COL-20] refuses an outlet zone that the time-zone database does not know', () => {
    expect(previewTrial(TRIAL, 'Mars/Olympus')).toStrictEqual({
      ok: false,
      error: { kind: 'invalid_fields', fields: ['outletTimeZone'] },
    });
  });

  it.each<[string, unknown]>([
    ['no object', 'trial'],
    ['an address that is no web address', { ...TRIAL, feedUrl: 'ftp://hoops.example.test/feed' }],
    ['an address with a credential', { ...TRIAL, feedUrl: 'https://reader@hoops.example.test/f' }],
    ['an address with a null character', { ...TRIAL, feedUrl: `${FEED}\u{0}` }],
    ['an address too long', { ...TRIAL, feedUrl: `${FEED}?${'a'.repeat(2048 - FEED.length)}` }],
    ['a negative instant', { ...TRIAL, readAt: -1 }],
    ['an instant between two milliseconds', { ...TRIAL, readAt: AT + 0.5 }],
    ['an instant past the last a date holds', { ...TRIAL, readAt: 8.64e15 + 1 }],
    ['a language tag too long', { ...TRIAL, declaredLanguage: 'x'.repeat(36) }],
    [
      '201 items',
      withItems(Array.from({ length: 201 }, () => ({ title: 'Item', date: '2026-11-22' }))),
    ],
    ['a title too long', withItems([{ title: 'a'.repeat(501), date: '2026-11-22' }])],
    ['a date that is none', withItems([{ title: 'Item', date: 'yesterday' }])],
    ['a date too long', withItems([{ title: 'Item', date: '2026-11-22'.padEnd(41) }])],
    ['no dated item', withItems([{ title: 'Item', date: null }])],
  ])('[COL-04] refuses a trial with %s, which no trial read gives', (_, trial) => {
    expect(previewTrial(trial, null)).toStrictEqual({
      ok: false,
      error: { kind: 'invalid_trial' },
    });
  });

  it('[COL-04] accepts a trial at each of its bounds', () => {
    const bounded = {
      feedUrl: `${FEED}?${'a'.repeat(2048 - FEED.length - 1)}`,
      readAt: AT,
      declaredLanguage: 'x'.repeat(35),
      items: Array.from({ length: 200 }, () => ({
        title: 'a'.repeat(500),
        date: '2026-11-22'.padEnd(40),
      })),
    };

    expect(previewTrial(bounded, null)).toMatchObject({ ok: true, value: { itemCount: 200 } });
    const instants = [0, 8.64e15].map((readAt) => previewTrial({ ...bounded, readAt }, null).ok);
    expect(instants).toStrictEqual([true, true]);
  });
});
