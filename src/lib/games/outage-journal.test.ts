import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  fetchQueueItems,
  journalEntries,
  journalTechnicalDetails,
} from '@/lib/db';
import { list } from '@/lib/journal';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { classifyAnswer, recordRecovery, settleUnit } from './outage';
import { journalFailedCall } from './outage-journal';

import type { FileFacts, Unit } from './outage';
import type { Database } from '@/lib/db';
import type { Deferred } from '@/lib/quotas';
import type { Result } from '@/lib/result';
import type { StatsSourceError, StatsSourceOutcome } from '@/lib/stats-source';
import type { FixedClock } from '@/lib/time';

const TIMEOUT = DATABASE_TEST_TIMEOUT_MS;
const HOUR = 3_600_000;
// Tuesday 24 November 2026, 14:00 UTC, in the season in progress of the invented league.
const START = toEpochMs(Date.UTC(2026, 10, 24, 14));
const NO_CALL = { httpRequests: 0, bytesReceived: 0, fileRequests: 0 };
const SEASON = '2026-27';
const COMING_SEASON = '2027-28';
const FILE: FileFacts = {
  resource: 'season_games',
  season: SEASON,
  currentSeason: SEASON,
  wasPublished: true,
  firstGameDay: toIsoDate('2026-10-20'),
  cutoff: '20:00',
  timeZone: 'Europe/Paris',
};
const OFF_SEASON: Partial<FileFacts> = {
  season: COMING_SEASON,
  currentSeason: COMING_SEASON,
  wasPublished: false,
};
const PAGE_SIZE = 20;
// The SQL state of a refused CHECK constraint.
const CHECK_VIOLATION = '23514';
const NO_REFERENCE = { incidentId: null, taskRunId: null };
const FAILED_CALL = {
  messageKey: 'service_call_failed',
  category: 'service_failure',
  level: 'warning',
  messageParams: { service: 'stats_source' },
  ...NO_REFERENCE,
};
const FAILED_CALL_SENTENCE =
  'A call to the stats source failed. The work that needs it is kept and tried again later; nothing is lost. What to do: nothing if it happens once; if it lasts, an incident opens and says what to do.';

type Reading = Result<StatsSourceOutcome<unknown>, Deferred>;

const failed = (error: StatsSourceError): Reading => ({
  ok: true,
  value: { ok: false, error, call: NO_CALL },
});

describe('the journal of the failed calls of the stats source', { timeout: TIMEOUT }, () => {
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    clock = fixedClock(START);
    onTestFinished(installFakeClock(clock));
    return database.close;
  }, TIMEOUT);

  /** Every entry of the journal, oldest first, with its technical details. */
  const stored = async () =>
    db
      .select({
        messageKey: journalEntries.messageKey,
        category: journalEntries.category,
        level: journalEntries.level,
        messageParams: journalEntries.messageParams,
        incidentId: journalEntries.incidentId,
        taskRunId: journalEntries.taskRunId,
        details: journalTechnicalDetails.details,
      })
      .from(journalEntries)
      .leftJoin(
        journalTechnicalDetails,
        eq(journalTechnicalDetails.journalEntryId, journalEntries.id),
      )
      .orderBy(asc(journalEntries.id));
  const keys = async () => {
    const entries = await stored();
    return entries.map((entry) => entry.messageKey);
  };
  const addUnit = async () => {
    const [row] = await db
      .insert(fetchQueueItems)
      .values({
        statsSource: 'sportsdataverse_espn',
        kind: 'season_games',
        season: SEASON,
        priority: 2,
      })
      .returning();
    if (row === undefined) {
      throw new RangeError('The unit was not inserted.');
    }
    return row;
  };
  const unitOf = async (id: number): Promise<Unit> => {
    const [row] = await db.select().from(fetchQueueItems).where(eq(fetchQueueItems.id, id));
    if (row === undefined) {
      throw new RangeError('The unit is gone.');
    }
    return row;
  };
  // What the queue does with a reading: a normal answer is recorded, any other one settled.
  const handle = async (reading: Reading, file: Partial<FileFacts> = {}) => {
    const { id } = await addUnit();
    const unit = await unitOf(id);
    const answer = classifyAnswer(reading);
    if (answer.kind === 'normal') {
      await db.transaction(async (tx) => recordRecovery(tx, unit));
      return;
    }
    await settleUnit(db, { unit, answer, file: { ...FILE, ...file } });
  };

  it.each(['season_games', 'season_box_scores', 'season_players', 'player_records'] as const)(
    '[TRV-41] [TRV-44] writes the entry of a failed call on %s with exactly the service and the operation',
    async (operation) => {
      await db.transaction(async (tx) => journalFailedCall(tx, operation));
      expect(await stored()).toStrictEqual([
        { ...FAILED_CALL, details: { service: 'stats_source', operation } },
      ]);
    },
  );

  it.each<{ what: string; error: StatsSourceError }>([
    { what: 'a network error, a timeout or a server error', error: { kind: 'unavailable' } },
    { what: 'credentials that the source refuses', error: { kind: 'unauthorized' } },
  ])(
    '[TRV-41] [TRV-44] journals one failed call for $what, for the file of the unit',
    async ({ error }) => {
      await handle(failed(error), { resource: 'season_box_scores' });
      expect(await stored()).toStrictEqual([
        { ...FAILED_CALL, details: { service: 'stats_source', operation: 'season_box_scores' } },
      ]);
    },
  );

  it('[TRV-41] writes the entry of each failed attempt, and the failure before the incident that the twelfth hour opens', async () => {
    const { id } = await addUnit();
    // Failures at 0, 1, 5, 9 and 13 hours: the incident opens at the fifth.
    for (const elapsedHours of [0, 1, 5, 9, 13]) {
      clock.advance(START + elapsedHours * HOUR - clock.now());
      await settleUnit(db, { unit: await unitOf(id), answer: { kind: 'outage' }, file: FILE });
    }
    expect(await keys()).toStrictEqual([
      'service_call_failed',
      'service_call_failed',
      'service_call_failed',
      'service_call_failed',
      'service_call_failed',
      'incident_opened',
    ]);
  });

  it('[TRV-41] writes the entry in the transaction of the settlement: a settlement that rolls back leaves none', async () => {
    const { id } = await addUnit();
    // A second outage in a row that lost its start: the check on `failing_since` refuses the wait.
    const lostStart: Unit = {
      ...(await unitOf(id)),
      waitReason: 'outage',
      attempts: 1,
      failingSince: null,
    };

    await expect(
      settleUnit(db, { unit: lostStart, answer: { kind: 'outage' }, file: FILE }),
    ).rejects.toMatchObject({
      cause: { code: CHECK_VIOLATION, constraint: 'fetch_queue_items_failing_since_check' },
    });
    expect(await stored()).toStrictEqual([]);
  });

  it('[TRV-41] [CL-TRV-10] shows the entry in the journal as the sentence of the catalog, naming the stats source', async () => {
    await handle(failed({ kind: 'unavailable' }));
    const page = await list(db, { timeZone: 'Europe/Paris', pageSize: PAGE_SIZE });
    expect(page.entries.map(({ messageKey, text }) => ({ messageKey, text }))).toStrictEqual([
      { messageKey: 'service_call_failed', text: FAILED_CALL_SENTENCE },
    ]);
  });

  it.each<{ what: string; reading: Reading; file?: Partial<FileFacts> }>([
    { what: 'a refusal for quota', reading: failed({ kind: 'rate_limited', retryAfterMs: 5 }) },
    {
      what: 'a call that the quota guard deferred',
      reading: { ok: false, error: { kind: 'deferred', availableAt: toEpochMs(START + HOUR) } },
    },
    { what: 'a call that its own signal stopped', reading: failed({ kind: 'aborted' }) },
    { what: 'a changed layout', reading: failed({ kind: 'schema_changed' }) },
    {
      what: 'a file that is missing when it should be there',
      reading: failed({ kind: 'not_published' }),
    },
    {
      what: 'a file that is not published in the off-season',
      reading: failed({ kind: 'not_published' }),
      file: OFF_SEASON,
    },
    {
      what: 'players that no file lists',
      reading: failed({ kind: 'not_found', players: ['p1'] }),
    },
    {
      what: 'a normal answer',
      reading: { ok: true, value: { ok: true, value: null, call: NO_CALL } },
    },
  ])('[TRV-41] writes no entry for $what', async ({ reading, file }) => {
    await handle(reading, file);
    expect(await keys()).not.toContain(FAILED_CALL.messageKey);
  });
});
