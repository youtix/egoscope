import { asc, desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { parseExchangeDate } from '@/lib/ai-exchange';
import { get } from '@/lib/backtests';
import {
  cases,
  createTestDatabase,
  drafts,
  fetchQueueItems,
  games,
  journalEntries,
  playerDirectoryEntries,
  playerTeamChanges,
  recalculationJobs,
  seasons,
  taskRuns,
} from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { withQuota } from '@/lib/quotas';
import { createFakeStatsSource, fakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';
import everyOutcome from '@data/fixtures/imports/save/every-outcome.json';

import type { ExchangeDate } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';
import type { DraftTarget } from '@/lib/device-drafts';
import type { RequestRow } from '@/lib/testing';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const HOUR_MS = 3_600_000;
const LATER = toEpochMs(AT + HOUR_MS);
const PLAN = { computedAt: AT, entries: [{ task: 'purge', dueAt: LATER }], probes: [] } as const;
const SOURCE = 'sportsdataverse_espn' as const;
const CAREER = ['2024-25', '2025-26', '2026-27'] as const;
const REQUESTS_PER_DAY = 5;
// The day of the storm that a whole save adds, and that of the first game after it: the storm,
// dated without a time, is public at the end of its day in Pacific time.
const STORM_DAY = '2025-10-28';
const STORM_SEASON = '2025-26';
const NEXT_GAME_DAY = '2025-10-30';
const BEFORE_SEASON = new Date(Date.UTC(2025, 8, 1));
// The keys of format 1.0 that object literals cannot spell.
const REQUEST_REFERENCE = 'request_reference';
const COVERED_PERIOD = 'covered_period';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';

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

/** The pasted result of `request`: one media storm of `STORM_DAY`, with one source of that day. */
function stormResult({ reference, playerId }: RequestRow): string {
  const events = everyOutcome.events.slice(0, 1).map((event) => ({
    ...event,
    [PUBLIC_DATE]: STORM_DAY,
    sources: event.sources.slice(0, 1).map((source) => ({
      ...source,
      [PUBLICATION_DATE]: STORM_DAY,
    })),
  }));
  return JSON.stringify({
    ...everyOutcome,
    [REQUEST_REFERENCE]: reference,
    player: { id: playerId },
    [COVERED_PERIOD]: { start: '2025-10-01', end: '2025-11-30' },
    events,
  });
}

/** The save, its follow-up and what they leave work to, over a fresh fake of the runtime cache. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_save_follow_up');
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return {
    followUp: await import('./save-follow-up'),
    preview: await import('./preview'),
    save: await import('./save'),
    sensitivity: await import('@/lib/sensitivity'),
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
  let otherRequest: RequestRow;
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

  /** Uses up the day's quota of the statistics source, through a fake of its own. */
  async function useUpQuota(): Promise<void> {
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
  }

  /** Saves, in a transaction of its own, the storm pasted for the request still to do, and gives its import. */
  async function saveStorm(): Promise<number> {
    const input = {
      requestId: otherRequestId,
      text: stormResult(otherRequest),
      decisions: { mode: undefined, splitChoices: [], answers: [], declined: [], verdicts: [] },
    };
    const checked = await loaded.preview.check(db, input);
    if (!checked.ok) {
      throw new Error(`The result is refused: ${checked.error.kind}`);
    }
    const confirmations = {
      canceledRequest: false,
      attachment: false,
      replacement: null,
      refusedEvents: null,
      flaggedEvents: null,
    };
    const { digest: shownDigest } = checked.value;
    const answer = await db.transaction(async (tx) =>
      loaded.save.save(tx, { ...input, shownDigest, confirmations }),
    );
    if (!answer.ok) {
      throw new Error(`The save is refused: ${answer.error.kind}`);
    }
    return answer.value.importId;
  }

  /** Runs the recorded recalculations, then gives the state of each case. */
  async function casesOnceCalculated() {
    await loaded.sensitivity.processRecalculationJobs({ db, budget: { endsAt: LATER } }, []);
    return db
      .select({
        status: cases.status,
        reason: cases.statusReason,
        measuredGameId: cases.measuredGameId,
      })
      .from(cases);
  }

  /**
   * Stores the schedule of the storm's season, as read but without its box scores, and puts
   * the player in the home team of a game of `NEXT_GAME_DAY`: gives that game.
   */
  async function storeSchedule(): Promise<number> {
    await insertLeagueSeason(db, STORM_SEASON);
    await db
      .update(seasons)
      .set({ coverageFetchedAt: new Date(AT) })
      .where(eq(seasons.season, STORM_SEASON));
    await db
      .update(games)
      .set({ homeLinesPublished: false, awayLinesPublished: false, consolidatedAt: null })
      .where(eq(games.season, STORM_SEASON));
    const [game] = await db
      .select({ id: games.id, newTeamId: games.homeTeamId })
      .from(games)
      .where(eq(games.gameDayOn, NEXT_GAME_DAY))
      .orderBy(asc(games.id));
    if (game === undefined) {
      throw new Error(`The league plays no game on ${NEXT_GAME_DAY}.`);
    }
    const { id, newTeamId } = game;
    await db
      .insert(playerTeamChanges)
      .values({ playerId, changedAt: BEFORE_SEASON, newTeamId, origin: 'observed' });
    return id;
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
    otherRequest = await insertRequest(db, { playerId });
    otherRequestId = otherRequest.id;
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
    await useUpQuota();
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

  it("[IMP-34] [CA-IMP-21] [IMP-03] saves a whole result with the day's quota used up: its request imported, its draft gone, what follows recorded, and no call to the statistics source", async () => {
    await useUpQuota();
    await loaded.wakePlan.writePlan(PLAN);
    const earlier = await journaled();
    const shared = fakeStatsSource();
    onTestFinished(shared.clearFaults);
    shared.inject({ kind: 'outage', times: 1 });

    const savedId = await saveStorm();

    await expect(get(db, otherRequestId, now())).resolves.toMatchObject({
      status: 'imported',
      importedAt: AT,
    });
    expect({
      drafts: await draftTargets(),
      journal: await journaled(),
      jobs: await jobs(),
      units: await units(),
    }).toStrictEqual({
      drafts: [
        { kind: 'research_result', requestId },
        { kind: 'exploration_response', requestId: null },
      ],
      journal: [
        ...earlier,
        {
          messageKey: 'import_saved',
          importId: savedId,
          backtestRequestId: null,
          messageParams: {},
        },
      ],
      jobs: [{ scope: 'import', playerIds: [playerId], eventTypeIds: null, cause: 'new_cases' }],
      units: [unit('2026-27', 5), unit('2025-26', 4), unit('2024-25', 4)],
    });
    await expect(loaded.wakePlan.readPlan(AT)).resolves.toMatchObject({
      plan: {
        entries: [
          { task: 'purge', dueAt: LATER },
          { task: 'link-check', dueAt: AT },
        ],
      },
    });
    // The outage still waits for its first call, which is this one.
    const call = { deadline: LATER, signal: new AbortController().signal };
    await expect(shared.getPublication(call, { knownVersion: null })).resolves.toMatchObject({
      ok: false,
      error: { kind: 'unavailable' },
    });
  });

  it('[IMP-34] [CA-IMP-21] [CL-SEN-05] leaves the new case waiting, its precedence to verify until the schedule of its season is stored, then for the statistics of its game', async () => {
    await useUpQuota();
    await saveStorm();

    await expect(casesOnceCalculated()).resolves.toStrictEqual([
      { status: 'awaiting_game', reason: 'precedence_to_verify', measuredGameId: null },
    ]);

    const nextGameId = await storeSchedule();
    await db.transaction(async (tx) =>
      loaded.sensitivity.requestRecalculation(
        tx,
        { kind: 'import', playerIds: [playerId] },
        'new_cases',
      ),
    );

    await expect(casesOnceCalculated()).resolves.toStrictEqual([
      { status: 'awaiting_game', reason: 'statistics_pending', measuredGameId: nextGameId },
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
