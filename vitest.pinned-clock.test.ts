// Proves that the pinned clock, which vitest.config.ts loads first in both projects, starts
// each test file at PINNED_EPOCH and runs from there, through `Date`, `now()`, fake
// timers and PGlite's SQL `now()`, without ever going back; that it leaves the rest of
// `Date` native, and its subclasses working; that the zone of the suite is pinned; and that a second load of the
// file changes nothing. The file runs well within an hour, so that every instant it
// reads lies in the epoch's hour.
import { setTimeout as sleep } from 'node:timers/promises';

import { sql } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import {
  deviceTimeZone,
  fixedClock,
  installFakeClock,
  now,
  systemClock,
  toEpochMs,
} from '@/lib/time';

import config from './vitest.config';
import { PINNED_EPOCH } from './vitest.pinned-clock';

// The epoch's hour, as `toISOString` writes it up to the hour.
const EPOCH_HOUR = '2027-01-11T14';
const ISO_HOUR_LENGTH = EPOCH_HOUR.length;
// The epoch's day in Pacific/Kiritimati (UTC+14), as `Date()` starts to write it.
const EPOCH_DAY_IN_ZONE = 'Tue Jan 12 2027';
const DAY_IN_ZONE_LENGTH = EPOCH_DAY_IN_ZONE.length;
// The offset of Pacific/Kiritimati, as `getTimezoneOffset` gives it: 14 hours ahead of UTC.
const KIRITIMATI_OFFSET_MINUTES = -840;
// 20 November 2026, 00:00 UTC, the day of a draft that a test of the suite saves.
const DRAFT_DAY = 1_795_132_800_000;
const DAY_MS = 86_400_000;
// Long enough for the clock to move on, at real speed.
const PAUSE_MS = 20;

const instantRow = z.object({ at: z.number() });
const instantRows = z.object({ rows: z.tuple([instantRow]) });

/** The hour of `date`, in UTC, as `toISOString` writes it. */
const hourOfDate = (date: Date): string => date.toISOString().slice(0, ISO_HOUR_LENGTH);

/** The hour of the instant `at`, in UTC, as `toISOString` writes it. */
const hourOf = (at: number): string => hourOfDate(new Date(at));

// Every instant that a test of this file read, in order.
const reads: number[] = [];

/** Reads `Date.now()`, checking that the clock did not go back since the last read of the file. */
function read(): number {
  const at = Date.now();
  expect(at).toBeGreaterThanOrEqual(reads.at(-1) ?? PINNED_EPOCH);
  reads.push(at);
  return at;
}

describe('the pinned clock', () => {
  it('starts the test file at the epoch, 11 January 2027 at 14:00 UTC', () => {
    const first = read();

    expect(new Date(PINNED_EPOCH).toISOString()).toBe('2027-01-11T14:00:00.000Z');
    expect(first).toBeGreaterThanOrEqual(PINNED_EPOCH);
    expect(hourOf(first)).toBe(EPOCH_HOUR);
    expect(hourOfDate(new Date())).toBe(EPOCH_HOUR);
    // eslint-disable-next-line unicorn/new-for-builtins -- the test proves that Date() called without new reads the pinned clock
    expect(Date().slice(0, DAY_IN_ZONE_LENGTH)).toBe(EPOCH_DAY_IN_ZONE);
  });

  it('counts from the start of the test file, which came after the start of the process', () => {
    const processUptimeMs = performance.now();
    const at = read();

    expect(at - PINNED_EPOCH).toBeLessThan(Math.floor(processUptimeMs));
  });

  it('runs at real speed from the epoch, for Date.now() and new Date() alike', async () => {
    const first = read();
    await sleep(PAUSE_MS);
    const made = new Date();

    expect(read()).toBeGreaterThan(first);
    expect(made.getTime()).toBeGreaterThan(first);
    expect(made.getTime() - first).toBeGreaterThanOrEqual(PAUSE_MS - 1);
  });

  it('is the clock that now() reads, through systemClock', () => {
    const before = read();
    const fromNow = now();
    const fromSystemClock = systemClock.now();
    const after = read();

    expect(fromNow).toBeGreaterThanOrEqual(before);
    expect(fromSystemClock).toBeGreaterThanOrEqual(fromNow);
    expect(after).toBeGreaterThanOrEqual(fromSystemClock);
    expect(hourOf(fromNow)).toBe(EPOCH_HOUR);
  });

  it('gives way to the clock a test installs, and installFakeClock(systemClock) gives the pinned clock', () => {
    const restore = installFakeClock(fixedClock(toEpochMs(DRAFT_DAY)));
    const fromFixedClock = now();
    restore();
    onTestFinished(installFakeClock(systemClock));
    const before = read();
    const fromSystemClock = now();

    expect(fromFixedClock).toBe(DRAFT_DAY);
    expect(fromSystemClock).toBeGreaterThanOrEqual(before);
    expect(hourOf(fromSystemClock)).toBe(EPOCH_HOUR);
  });

  it('leaves Date.UTC, Date.parse and new Date(value) native', () => {
    expect(Date.UTC(2026, 10, 20)).toBe(DRAFT_DAY);
    expect(Date.parse('2026-11-20T00:00:00Z')).toBe(DRAFT_DAY);
    expect(new Date(DRAFT_DAY).toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(new Date('2026-11-20T00:00:00Z').getTime()).toBe(DRAFT_DAY);
  });

  it('leaves the prototype native, and a date made by either constructor is a date of both', () => {
    const native = Date.prototype.constructor;
    const nativeMade: unknown = Reflect.construct(native, [DRAFT_DAY]);

    expect(Object.getPrototypeOf(new Date())).toBe(Date.prototype);
    expect(new Date()).toBeInstanceOf(native);
    expect(nativeMade).toBeInstanceOf(Date);
    expect(nativeMade).toStrictEqual(new Date(DRAFT_DAY));
  });

  it('makes a subclass of Date build its own instances, on the pinned clock', () => {
    class LaterDate extends Date {}
    const made = new LaterDate();

    expect(made).toBeInstanceOf(LaterDate);
    expect(hourOfDate(made)).toBe(EPOCH_HOUR);
  });

  it('keeps the pinned clock running at real speed beneath fake timers, which fake performance.now too', () => {
    const before = read();
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const atStart = vi.getRealSystemTime();
    vi.advanceTimersByTime(DAY_MS);
    const afterDay = vi.getRealSystemTime();
    vi.useRealTimers();

    expect(atStart).toBeGreaterThanOrEqual(before);
    expect(afterDay).toBeGreaterThanOrEqual(atStart);
    expect(hourOf(afterDay)).toBe(EPOCH_HOUR);
    expect(read()).toBeGreaterThanOrEqual(afterDay);
  });

  it('starts fake timers from the pinned clock, and runs on it again once they end', () => {
    const before = read();
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const faked = Date.now();
    vi.advanceTimersByTime(DAY_MS);
    const advanced = Date.now();
    vi.useRealTimers();

    expect(faked).toBeGreaterThanOrEqual(before);
    expect(advanced).toBe(faked + DAY_MS);
    expect(hourOf(read())).toBe(EPOCH_HOUR);
    expect(hourOfDate(new Date())).toBe(EPOCH_HOUR);
    expect(hourOf(vi.getRealSystemTime())).toBe(EPOCH_HOUR);
  });

  it('puts the pinned Date back at once when code puts the native one back', () => {
    const native = Date.prototype.constructor;
    Reflect.set(globalThis, 'Date', native);

    expect(Date).not.toBe(native);
    expect(hourOfDate(new Date())).toBe(EPOCH_HOUR);
    // eslint-disable-next-line unicorn/new-for-builtins -- the test proves that Date() called without new reads the pinned clock
    expect(Date().slice(0, DAY_IN_ZONE_LENGTH)).toBe(EPOCH_DAY_IN_ZONE);
  });

  it(
    "is the clock of a test database's SQL now()",
    async () => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      const before = read();
      const result = await database.db.execute(
        sql`select (extract(epoch from now()) * 1000)::float8 as at`,
      );
      const after = read();
      const [{ at }] = instantRows.parse(result).rows;

      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(after);
      expect(hourOf(at)).toBe(EPOCH_HOUR);
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  it('is the first setup file of both projects, whose tests run in the zone Pacific/Kiritimati', () => {
    expect(config.test?.projects).toMatchObject([
      {
        test: {
          name: 'node',
          setupFiles: [
            './vitest.pinned-clock.ts',
            './vitest.network-guard.ts',
            './vitest.database-guard.ts',
          ],
        },
      },
      {
        test: {
          name: 'dom',
          setupFiles: [
            './vitest.pinned-clock.ts',
            './vitest.network-guard.ts',
            './vitest.database-guard.ts',
            './vitest.dom-setup.ts',
          ],
        },
      },
    ]);
    expect(config.test?.env).toHaveProperty('TZ', 'Pacific/Kiritimati');
  });

  it('runs in the zone Pacific/Kiritimati, 14 hours ahead of UTC', () => {
    expect(deviceTimeZone()).toBe('Pacific/Kiritimati');
    expect(new Date(PINNED_EPOCH).getTimezoneOffset()).toBe(KIRITIMATI_OFFSET_MINUTES);
  });

  it('changes nothing when the file loads a second time', async () => {
    const pinnedDate = Date;
    const pinnedNow = Date.now;
    const before = read();
    vi.resetModules();

    const again = await import('./vitest.pinned-clock');

    expect(again.PINNED_EPOCH).toBe(PINNED_EPOCH);
    expect(Date).toBe(pinnedDate);
    expect(Date.now).toBe(pinnedNow);
    expect(read()).toBeGreaterThanOrEqual(before);
    expect(hourOfDate(new Date())).toBe(EPOCH_HOUR);
  });
});
