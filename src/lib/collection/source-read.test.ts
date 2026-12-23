import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { createFakePressFeeds } from '@/lib/press-feeds';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readFeed, readsDurationMs } from './source-read';

import type { Database } from '@/lib/db';
import type { FakePressFeeds, PressFeedsError } from '@/lib/press-feeds';

// The pauses between the reads, which resolve at once and are counted (CL-COL-09).
const pause = vi.hoisted(() => vi.fn());
vi.mock(import('node:timers/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  setTimeout: pause,
}));

// The quota guard as the reads meet it: the real guard, which keeps each request, or a
// deferral that it never gives the press feeds.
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

const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const FEED = 'https://ridgeway.example.test/feed.xml';
const MOVED = 'https://ridgeway.example.test/new-feed.xml';
const ITEM = { link: 'https://ridgeway.example.test/a/1', title: 'Ridgeway wins again' };
const UNREACHABLE: PressFeedsError = { kind: 'unreachable' };
const SERVER_ERROR: PressFeedsError = { kind: 'http_error', status: 503 };
const SECOND = 1000;
// An end of the run's budget that no read's deadline reaches.
const FAR = toEpochMs(AT + 3600 * SECOND);

describe('the reads of a source in a run', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let feeds: FakePressFeeds;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    guard.requests = [];
    guard.defers = false;
    onTestFinished(installFakeClock(fixedClock(AT)));
    feeds = createFakePressFeeds();
    feeds.publish(FEED, { items: [ITEM] });
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[COL-13] [CL-COL-09] reads the stored address once when the first read succeeds, through the quota guard, without a known version', async () => {
    const reads = vi.spyOn(feeds, 'readFeed');
    const read = await readFeed(db, feeds, { url: FEED, endsAt: FAR, signal, attempts: 3 });
    expect(read).toStrictEqual({
      ok: true,
      feed: { language: null, items: [expect.objectContaining(ITEM)] },
      movedTo: null,
      attempts: 1,
    });
    expect(reads.mock.calls).toStrictEqual([
      [
        { deadline: AT + 15 * SECOND, signal },
        { url: FEED, knownVersion: null },
      ],
    ]);
    // Two signals are equal to `toStrictEqual`, whatever aborts them: this is the caller's.
    expect(reads.mock.calls[0]?.[0].signal).toBe(signal);
    expect(guard.requests).toStrictEqual([
      { service: 'pressFeeds', estimate: { requests: 1 }, priority: false },
    ]);
    expect(pause).not.toHaveBeenCalled();
  });

  it('[COL-13] [CL-COL-09] retries a failed read after a pause of 3 seconds, then 6, and stops at the read that succeeds', async () => {
    feeds.failNext(FEED, [UNREACHABLE, SERVER_ERROR]);
    const read = await readFeed(db, feeds, { url: FEED, endsAt: FAR, signal, attempts: 3 });
    expect(read).toMatchObject({ ok: true, attempts: 3 });
    expect(pause.mock.calls).toStrictEqual([[3 * SECOND], [6 * SECOND]]);
    expect(guard.requests).toHaveLength(3);
  });

  it('[COL-13] [CL-COL-09] counts a source as failed only once every read failed, with the last error, and waits 30 seconds in all at five reads', async () => {
    const errors = [UNREACHABLE, UNREACHABLE, UNREACHABLE, UNREACHABLE, SERVER_ERROR];
    feeds.failNext(FEED, [...errors, UNREACHABLE]);
    const read = await readFeed(db, feeds, { url: FEED, endsAt: FAR, signal, attempts: 5 });
    expect(read).toStrictEqual({ ok: false, error: SERVER_ERROR, attempts: 5 });
    expect(pause.mock.calls).toStrictEqual([
      [3 * SECOND],
      [6 * SECOND],
      [9 * SECOND],
      [12 * SECOND],
    ]);
  });

  it('[CL-COL-09] makes one read in all when the parameter allows one', async () => {
    feeds.failNext(FEED, [UNREACHABLE]);
    const read = await readFeed(db, feeds, { url: FEED, endsAt: FAR, signal, attempts: 1 });
    expect(read).toStrictEqual({ ok: false, error: UNREACHABLE, attempts: 1 });
    expect(pause).not.toHaveBeenCalled();
  });

  it('[CL-COL-19] gives the address that a permanent redirect announced, the read having followed it', async () => {
    feeds.move(FEED, MOVED);
    feeds.publish(MOVED, { items: [ITEM] });
    const read = await readFeed(db, feeds, { url: FEED, endsAt: FAR, signal, attempts: 3 });
    expect(read).toMatchObject({ ok: true, movedTo: MOVED, attempts: 1 });
  });

  it('[TRV-30] gives each read a deadline that never passes the end of the run’s budget', async () => {
    const reads = vi.spyOn(feeds, 'readFeed');
    feeds.failNext(FEED, [UNREACHABLE]);
    const endsAt = toEpochMs(AT + 15 * SECOND - 1);
    await readFeed(db, feeds, { url: FEED, endsAt, signal, attempts: 2 });
    expect(reads.mock.calls.map(([context]) => context.deadline)).toStrictEqual([endsAt, endsAt]);
  });

  it('[COL-13] [TRV-30] keeps for one source each read with its 15-second timeout and the pauses between them', () => {
    expect(readsDurationMs(1)).toBe(15 * SECOND);
    expect(readsDurationMs(3)).toBe(45 * SECOND + 9 * SECOND);
    expect(readsDurationMs(5)).toBe(75 * SECOND + 30 * SECOND);
  });

  it('throws on a deferral of the quota guard, which never defers the press feeds', async () => {
    guard.defers = true;
    await expect(
      readFeed(db, feeds, { url: FEED, endsAt: FAR, signal, attempts: 3 }),
    ).rejects.toThrow('The quota guard deferred a read of the press feeds, which it never defers.');
  });

  it('throws on a not-modified answer, which a read without a known version never gets', async () => {
    const notModified = { kind: 'not_modified', movedTo: null } as const;
    vi.spyOn(feeds, 'readFeed').mockResolvedValue({
      ok: true,
      value: notModified,
      call: { httpRequests: 1, bytesReceived: 0 },
    });
    await expect(
      readFeed(db, feeds, { url: FEED, endsAt: FAR, signal, attempts: 3 }),
    ).rejects.toThrow('A read without a known version came back as not modified.');
  });
});
