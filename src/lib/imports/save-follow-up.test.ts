import { asc, desc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { parseExchangeDate } from '@/lib/ai-exchange';
import {
  createTestDatabase,
  drafts,
  fetchQueueItems,
  journalEntries,
  playerDirectoryEntries,
  recalculationJobs,
  seasons,
  taskRuns,
} from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { withQuota } from '@/lib/quotas';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import type { ExchangeDate } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';
import type { DraftTarget } from '@/lib/device-drafts';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const HOUR_MS = 3_600_000;
const LATER = toEpochMs(AT + HOUR_MS);
const PLAN = { computedAt: AT, entries: [{ task: 'purge', dueAt: LATER }], probes: [] } as const;
const SOURCE = 'sportsdataverse_espn' as const;
const CAREER = ['2024-25', '2025-26', '2026-27'] as const;
const REQUESTS_PER_DAY = 5;

/** A date as a pasted result gives it. */
function exchangeDate(text: string): ExchangeDate {
  const read = parseExchangeDate(text);
  if (!read.ok) {
    throw new Error(`Not a date of the exchange format: ${text}`);
  }
  return read.date;
}

/** A queued unit of the box scores of `season` at the level `priority`. */
function unit(season: string, priority: number) {
  return { kind: 'season_box_scores', season, priority };
}

/** The follow-up of a save and the wake plan, over a fresh fake of the runtime cache. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_save_follow_up');
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return {
    followUp: await import('./save-follow-up'),
    wakePlan: await import('@/lib/wake-plan'),
  };
}

describe('what follows a saved import', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Saved = Parameters<Awaited<ReturnType<typeof load>>['followUp']['followSave']>[1];
  type Changes = Partial<Pick<Saved, 'newEventDates' | 'sourcesWritten'>>;

  let db: Database;
  let loaded: Awaited<ReturnType<typeof load>>;
  let playerId: string;
  let requestId: number;
  let otherRequestId: number;
  let importId: number;

  /** The save's values: by default one event added, with one source. */
  function savedImport(changes: Changes = {}): Saved {
    return {
      requestId,
      playerId,
      importId,
      newEventDates: [exchangeDate('2025-12-01')],
      sourcesWritten: 1,
      ...changes,
    };
  }

  /** Follows a save in a transaction of its own. */
  async function follow(changes: Changes = {}): Promise<void> {
    await db.transaction(async (tx) => {
      await loaded.followUp.followSave(tx, savedImport(changes));
    });
  }

  async function draft(target: DraftTarget) {
    await saveDraft(db, {
      target,
      text: 'EVENT 1: the guard misses practice; sources: two invented outlets.',
      updatedAt: now(),
      knownWithdrawnEventCount: null,
      originDevice: 'Phone',
    });
  }

  async function draftTargets() {
    return db
      .select({ kind: drafts.kind, requestId: drafts.backtestRequestId })
      .from(drafts)
      .orderBy(asc(drafts.id));
  }

  async function journaled() {
    return db
      .select({
        messageKey: journalEntries.messageKey,
        importId: journalEntries.importId,
        backtestRequestId: journalEntries.backtestRequestId,
        messageParams: journalEntries.messageParams,
      })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
  }

  async function jobs() {
    return db
      .select({
        scope: recalculationJobs.scope,
        playerIds: recalculationJobs.playerIds,
        eventTypeIds: recalculationJobs.eventTypeIds,
        cause: recalculationJobs.cause,
      })
      .from(recalculationJobs);
  }

  /** The queued units, newest season first. */
  async function units() {
    return db
      .select({
        kind: fetchQueueItems.kind,
        season: fetchQueueItems.season,
        priority: fetchQueueItems.priority,
      })
      .from(fetchQueueItems)
      .orderBy(desc(fetchQueueItems.season));
  }

  /**
   * The draft of the import is gone, the others stay, and the save is journaled, after the
   * `earlier` entries, and recalculated.
   */
  async function expectFollowed(earlier: Awaited<ReturnType<typeof journaled>> = []) {
    await expect(draftTargets()).resolves.toStrictEqual([
      { kind: 'research_result', requestId: otherRequestId },
      { kind: 'exploration_response', requestId: null },
    ]);
    await expect(journaled()).resolves.toStrictEqual([
      ...earlier,
      { messageKey: 'import_saved', importId, backtestRequestId: null, messageParams: {} },
    ]);
    await expect(jobs()).resolves.toStrictEqual([
      { scope: 'import', playerIds: [playerId], eventTypeIds: null, cause: 'new_cases' },
    ]);
  }

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(AT)));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await loaded.wakePlan.writePlan(PLAN);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db, { source: 'p01' }));
    for (const season of CAREER) {
      await db.insert(seasons).values({ season, statsSource: SOURCE });
      await db.insert(playerDirectoryEntries).values({
        statsSource: SOURCE,
        season,
        sourcePlayerRef: 'p01',
        displayName: 'Ansel Varga',
        searchNames: ['ansel varga'],
        fetchedAt: new Date(AT),
      });
    }
    const request = await insertRequest(db, { playerId });
    requestId = request.id;
    ({ id: importId } = await insertImport(db, { request }));
    ({ id: otherRequestId } = await insertRequest(db, { playerId }));
    await draft({ kind: 'research_result', requestId });
    await draft({ kind: 'research_result', requestId: otherRequestId });
    await draft({ kind: 'exploration_response', eventTypeId: null });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IMP-34] [IMP-03] erases the draft of the request and no other, journals the import and records the recalculation of the player, with no run requested', async () => {
    await follow();

    await expectFollowed();
    await expect(db.select().from(taskRuns)).resolves.toStrictEqual([]);
  });

  it("[IMP-34] leaves no trace in the database when the save's transaction rolls back", async () => {
    const save = db.transaction(async (tx) => {
      await loaded.followUp.followSave(tx, savedImport());
      throw new Error('The save failed.');
    });

    await expect(save).rejects.toThrow('The save failed.');
    await expect(draftTargets()).resolves.toStrictEqual([
      { kind: 'research_result', requestId },
      { kind: 'research_result', requestId: otherRequestId },
      { kind: 'exploration_response', requestId: null },
    ]);
    await expect(journaled()).resolves.toStrictEqual([]);
    await expect(jobs()).resolves.toStrictEqual([]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it("[IMP-34] [STA-42] queues each season once, those of the new events' days at level 4 and the rest of the career at level 5", async () => {
    // Three days that each lie in 2024-25 or 2025-26, no schedule being stored.
    const newEventDates = ['2025-03-10', '2025-09-20', '2025-11-02'].map((text) =>
      exchangeDate(text),
    );

    await follow({ newEventDates, sourcesWritten: 3 });

    await expect(units()).resolves.toStrictEqual([
      unit('2026-27', 5),
      unit('2025-26', 4),
      unit('2024-25', 4),
    ]);
  });

  it("[IMP-34] [STA-42] queues at level 4 the seasons of every new event's day, when no one day holds them all", async () => {
    // No schedule being stored, the first day lies in 2024-25 or 2025-26, the second in
    // 2025-26 or 2026-27.
    const newEventDates = ['2025-03-10', '2026-03-10'].map((text) => exchangeDate(text));

    await follow({ newEventDates, sourcesWritten: 2 });

    await expect(units()).resolves.toStrictEqual(CAREER.toReversed().map((s) => unit(s, 4)));
  });

  it.each([
    {
      day: 'the US Eastern date of an instant',
      publicDate: '2026-01-01T00:30+01:00',
      queued: [unit('2026-27', 5), unit('2025-26', 4), unit('2024-25', 4)],
    },
    {
      day: 'the date as written of a value without a time',
      publicDate: '2026-01-01',
      queued: [unit('2026-27', 4), unit('2025-26', 4), unit('2024-25', 5)],
    },
  ])(
    '[IMP-34] [CL-STA-28] asks for the seasons of $day ($publicDate)',
    async ({ publicDate, queued }) => {
      await follow({ newEventDates: [exchangeDate(publicDate)] });

      await expect(units()).resolves.toStrictEqual(queued);
    },
  );

  it('[IMP-34] requests the career at level 5 and records the recalculation when the save adds no event', async () => {
    await follow({ newEventDates: [], sourcesWritten: 0 });

    await expectFollowed();
    await expect(units()).resolves.toStrictEqual(CAREER.toReversed().map((s) => unit(s, 5)));
  });

  it('[IMP-34] follows the save without an error when no statistics source is configured', async () => {
    loaded = await load({ LOG_LEVEL: 'INFO' });

    await expect(follow()).resolves.toBeUndefined();

    await expectFollowed();
    await expect(units()).resolves.toStrictEqual([]);
  });

  it("[IMP-34] [CA-IMP-21] queues the seasons and records the recalculation with the day's quota of the statistics source used up", async () => {
    await setOwnerParam(db, 'quotas.statsSource.requestsPerDay', REQUESTS_PER_DAY);
    const source = createFakeStatsSource();
    const call = { deadline: LATER, signal: new AbortController().signal };
    const ask = async () =>
      withQuota(
        db,
        { service: 'statsSource', estimate: { requests: 1 }, priority: true },
        async () => source.getPublication(call, { knownVersion: null }),
      );
    for (let used = 0; used < REQUESTS_PER_DAY; used += 1) {
      await ask();
    }
    await expect(ask()).resolves.toMatchObject({ ok: false });
    // The parameter's change and the quota's warnings.
    const earlier = await journaled();

    await follow();

    await expectFollowed(earlier);
    await expect(units()).resolves.toStrictEqual([
      unit('2026-27', 5),
      unit('2025-26', 4),
      unit('2024-25', 4),
    ]);
  });

  it.each([
    { check: 'on', sourcesWritten: 1, woken: 'link-check' },
    { check: 'on', sourcesWritten: 0, woken: 'recalculation' },
    { check: 'off', sourcesWritten: 1, woken: 'recalculation' },
  ])(
    '[IMP-34] [IMP-17] wakes $woken now with the link check $check and $sourcesWritten source written',
    async ({ check, sourcesWritten, woken }) => {
      await setOwnerParam(db, 'imports.linkCheckEnabled', check === 'on');
      await loaded.wakePlan.writePlan(PLAN);

      await follow({ sourcesWritten });

      await expect(loaded.wakePlan.readPlan(AT)).resolves.toMatchObject({
        plan: {
          entries: [
            { task: 'purge', dueAt: LATER },
            { task: woken, dueAt: AT },
          ],
        },
      });
    },
  );
});
