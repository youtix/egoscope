import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, sensitivityProfiles, verdictHistoryEntries } from '@/lib/db';
import { getProfile } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertProfile,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { required } from './stored-values';
import { hasVerdictChanged } from './verdict-changed';

// 1 July 2025 at noon UTC: the clock of the tests, after the start of the measured game.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// The scheduled start of the measured game, 15 March 2025 at 23:30 UTC.
const START = toEpochMs(Date.UTC(2025, 2, 15, 23, 30));
const HOUR_MS = 3_600_000;

type Verdict = Readonly<{
  level: 'inconclusive' | 'possible' | 'probable';
  direction: 'increase' | 'decrease' | null;
  confidence: 'low' | 'medium' | 'high';
}>;

// The verdict the profile shows: a possible increase, of medium confidence.
const SHOWN: Verdict = { level: 'possible', direction: 'increase', confidence: 'medium' };
const INCONCLUSIVE: Verdict = { level: 'inconclusive', direction: null, confidence: 'low' };
const POSSIBLE_DECREASE: Verdict = { ...SHOWN, direction: 'decrease' };
const LOWER_CONFIDENCE: Verdict = { ...SHOWN, confidence: 'low' };

type Change = Readonly<{ hours: number; from: Verdict; to?: Verdict }>;

/**
 * Whether the verdict changed since `startAt`, for a profile that shows `SHOWN` and was
 * computed `rewrittenHours` after `START`, its history holding the changes given, each
 * `hours` after `START` and to `SHOWN` unless it says otherwise.
 */
async function hasChangedSince(
  changes: readonly Change[],
  options: Readonly<{ startAt?: number | null; rewrittenHours?: number }> = {},
): Promise<boolean> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  const { id: playerId } = await insertPlayer(db, { source: 'p01' });
  const computedAt = toEpochMs(START + (options.rewrittenHours ?? 0) * HOUR_MS);
  const { id: profileId } = await insertProfile(db, { playerId, computedAt });
  await db
    .update(sensitivityProfiles)
    .set({
      verdictLevel: SHOWN.level,
      verdictDirection: SHOWN.direction,
      profileConfidence: SHOWN.confidence,
    })
    .where(eq(sensitivityProfiles.id, profileId));
  for (const { hours, from, to = SHOWN } of changes) {
    await db.insert(verdictHistoryEntries).values({
      sensitivityProfileId: profileId,
      changedAt: new Date(START + hours * HOUR_MS),
      oldVerdictLevel: from.level,
      oldVerdictDirection: from.direction,
      oldProfileConfidence: from.confidence,
      newVerdictLevel: to.level,
      newVerdictDirection: to.direction,
      newProfileConfidence: to.confidence,
      cause: 'new_cases',
    });
  }
  const profile = required(await getProfile(db, { playerId, eventTypeId: MEDIA_STORM }));
  const startAt = options.startAt === undefined ? START : options.startAt;
  return hasVerdictChanged(db, profile, startAt === null ? null : toEpochMs(startAt));
}

describe('whether a result says the verdict changed', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SUI-19] [TEL-13] says so for a change of level after the start of the measured game', async () => {
    await expect(hasChangedSince([{ hours: 1, from: INCONCLUSIVE }])).resolves.toBe(true);
  });

  it('[SUI-19] [TEL-13] says so for a change of direction alone after the start', async () => {
    await expect(hasChangedSince([{ hours: 1, from: POSSIBLE_DECREASE }])).resolves.toBe(true);
  });

  it('[SUI-19] [TEL-13] counts no change of confidence alone after the start', async () => {
    await expect(hasChangedSince([{ hours: 1, from: LOWER_CONFIDENCE }])).resolves.toBe(false);
  });

  it('[SUI-19] [TEL-13] counts no change made before the start, or at it', async () => {
    const changes = [
      { hours: -1, from: INCONCLUSIVE },
      { hours: 0, from: POSSIBLE_DECREASE },
    ];
    await expect(hasChangedSince(changes)).resolves.toBe(false);
  });

  it('[SUI-19] [TEL-13] reads the verdict before from the earliest change after the start', async () => {
    const changes = [
      { hours: 2, from: INCONCLUSIVE },
      { hours: 1, from: SHOWN, to: INCONCLUSIVE },
    ];
    await expect(hasChangedSince(changes)).resolves.toBe(false);
  });

  it('[SUI-19] [TEL-13] keeps the change that counted the case when the profile was rewritten later without one', async () => {
    const changes = [{ hours: 1, from: INCONCLUSIVE }];
    await expect(hasChangedSince(changes, { rewrittenHours: 5 })).resolves.toBe(true);
  });

  it('[SUI-19] [TEL-13] says no change for a case without a measured game', async () => {
    const changes = [{ hours: 1, from: INCONCLUSIVE }];
    await expect(hasChangedSince(changes, { startAt: null })).resolves.toBe(false);
  });
});
