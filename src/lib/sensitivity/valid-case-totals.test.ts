import assert from 'node:assert/strict';

import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertHistoricalEvent,
  insertPlayer,
  insertProfile,
  insertValidCase,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { withValidCaseTotal } from './valid-case-totals';

import type { Database } from '@/lib/db';
import type { ProfiledPlayer } from '@/lib/testing';

const NOW = toEpochMs(Date.UTC(2026, 10, 24, 9, 30));
// The birthdays that the profiled player's first two measured games also follow.
const BIRTHDAY_CASES = 2;
const UNKNOWN_PLAYER = '00000000-0000-4000-8000-000000000000';

/** A database of its own, closed when the test ends, at a fixed instant. */
async function database(): Promise<Database> {
  const restoreClock = installFakeClock(fixedClock(NOW));
  onTestFinished(restoreClock);
  const opened = await createTestDatabase();
  onTestFinished(opened.close);
  return opened.db;
}

/** Valid cases of the calendar-derived birthday type and their events, measured at his first measured games. */
async function birthdayCases(db: Database, profiled: ProfiledPlayer): Promise<void> {
  await insertCalendarType(db);
  for (const measured of profiled.cases.slice(0, BIRTHDAY_CASES)) {
    const event = profiled.events.find(({ caseId }) => caseId === measured.id);
    const referenceDateOn = event?.referenceDateOn;
    assert.ok(typeof referenceDateOn === 'string');
    const eventOn = toIsoDate(referenceDateOn);
    const birthday = await insertValidCase(db, {
      playerId: profiled.player.id,
      measuredGameId: measured.measuredGameId ?? 0,
      eventOn,
      overrides: { eventTypeId: BIRTHDAY },
    });
    await insertHistoricalEvent(db, {
      playerId: profiled.player.id,
      originImportId: profiled.imported.id,
      overrides: { eventTypeId: BIRTHDAY, referenceDateOn: eventOn, caseId: birthday.id },
    });
  }
}

describe('the total of valid cases of many players', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-28] [CL-JOU-23] totals the valid cases of each player’s default-view profiles, calendar-derived types included', async () => {
    const db = await database();
    const profiled = await profiledPlayer(db);
    await birthdayCases(db, profiled);
    const playerId = profiled.player.id;
    await insertProfile(db, { playerId, view: 'all_cases' });
    await insertProfile(db, { playerId, eventTypeId: BIRTHDAY, view: 'all_cases' });
    await insertProfile(db, { playerId, view: 'historical_only' });
    const unprofiled = await insertPlayer(db, { source: 'p04' });

    const read = await withValidCaseTotal(db, [
      { id: unprofiled.id },
      { id: playerId, displayName: 'Ansel Varga' },
      { id: UNKNOWN_PLAYER },
    ]);

    expect(read).toStrictEqual([
      { id: unprofiled.id, validCaseCount: 0 },
      { id: playerId, displayName: 'Ansel Varga', validCaseCount: 9 },
      { id: UNKNOWN_PLAYER, validCaseCount: 0 },
    ]);
  });

  it('[JOU-28] reads only the players given', async () => {
    const db = await database();
    const profiled = await profiledPlayer(db);
    await insertProfile(db, { playerId: profiled.player.id, view: 'all_cases' });
    const asked = await insertPlayer(db, { source: 'p04' });

    const read = await withValidCaseTotal(db, [{ id: asked.id }]);

    expect(read).toStrictEqual([{ id: asked.id, validCaseCount: 0 }]);
  });
});
