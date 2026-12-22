import { asc, eq, isNull, ne, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  DATABASE_TEST_TIMEOUT_MS,
  incidents,
  outboxFacts,
  pressSourceIncidents,
  pressSources,
} from '@/lib/db';
import { open } from '@/lib/incidents';
import { list } from '@/lib/journal';
import { insertDeactivation, insertPressSource, setOwnerParam } from '@/lib/testing';
import { installFakeClock, toEpochMs } from '@/lib/time';

import { finishRun, raiseFeedTooShort, recordReadSuccess } from './health';

import type { GapTest, SourceOutcome } from './health';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const PASS_ID = '00000000-0000-4000-8000-0000000000a1';
const PARIS = 'Europe/Paris';
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// Monday 23 November 2026: the runs of 16:30 and 23:00 in Paris, then Tuesday's of 16:30.
const MONDAY_AFTERNOON = toEpochMs(Date.UTC(2026, 10, 23, 15, 30));
const MONDAY_EVENING = toEpochMs(Date.UTC(2026, 10, 23, 22));
const TUESDAY_AFTERNOON = toEpochMs(Date.UTC(2026, 10, 24, 15, 30));
// How long a run reads before it ends.
const RUN_LENGTH_MS = 10 * MINUTE_MS;
const HEALTH_MESSAGES = new Set([
  'press_source_went_down',
  'press_source_went_silent',
  'press_source_read_again',
  'press_source_articles_again',
]);

/** How a journal entry leads to the source `id`. */
const subject = (id: number) => ({ kind: 'pressSource', id });
/** The instant `days` days of 24 hours before Monday's first run. */
const daysBefore = (days: number) => toEpochMs(MONDAY_AFTERNOON - days * DAY_MS);

describe('the health of the press sources', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let current: EpochMs;

  beforeEach(async () => {
    current = MONDAY_AFTERNOON;
    onTestFinished(installFakeClock({ now: () => current }));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /**
   * Runs `work` in a transaction, then fails when a fact of an incident left the pass of the
   * run, so that every opening and closing of a test proves its pass (TEL-19).
   */
  const inPass = async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    const result = await db.transaction(work);
    const strays = await db.$count(
      outboxFacts,
      or(isNull(outboxFacts.passId), ne(outboxFacts.passId, PASS_ID)),
    );
    if (strays > 0) {
      throw new Error('A fact of an incident left the pass of its run.');
    }
    return result;
  };
  const source = async (overrides: Partial<typeof pressSources.$inferInsert> = {}) => {
    const row = await insertPressSource(db, { overrides });
    return row.id;
  };
  const succeed = async (
    pressSourceId: number,
    hasNewArticle: boolean,
    gapTest: GapTest = 'not_run',
  ) =>
    inPass(async (tx) =>
      recordReadSuccess(tx, { pressSourceId, hasNewArticle, gapTest, passId: PASS_ID }),
    );
  /** The health of the source `pressSourceId` after a successful read. */
  const healthAfter = async (pressSourceId: number, hasNewArticle: boolean) => {
    const result = await succeed(pressSourceId, hasNewArticle);
    return result.health;
  };
  const failed = (pressSourceId: number): SourceOutcome => ({
    pressSourceId,
    outcome: 'failure',
    readAt: current,
  });
  /** Ends at `current` plus a run's length a run whose reads gave `outcomes`. */
  const finish = async (outcomes: readonly SourceOutcome[]) => {
    current = toEpochMs(current + RUN_LENGTH_MS);
    await inPass(async (tx) => finishRun(tx, { outcomes, passId: PASS_ID }));
  };
  /** A run at `at` in which every source of `ids` fails. */
  const failingRun = async (at: EpochMs, ...ids: readonly number[]) => {
    current = at;
    await finish(ids.map((id) => failed(id)));
  };

  const stateOf = async (id: number) => {
    const [row] = await db.select().from(pressSources).where(eq(pressSources.id, id));
    return row;
  };
  const incidentRows = async () =>
    db
      .select({
        kind: incidents.kind,
        causeKey: incidents.causeKey,
        status: incidents.status,
        openedAt: incidents.openedAt,
        closedAt: incidents.closedAt,
        linkedTo: pressSourceIncidents.pressSourceId,
      })
      .from(incidents)
      .leftJoin(pressSourceIncidents, eq(pressSourceIncidents.incidentId, incidents.id))
      .orderBy(asc(incidents.id));
  const healthEntries = async () => {
    const page = await list(db, { timeZone: PARIS, pageSize: 50 });
    return page.entries
      .filter((entry) => HEALTH_MESSAGES.has(entry.messageKey))
      .map(({ messageKey, level, text, objectRef }) => ({ messageKey, level, text, objectRef }))
      .toReversed();
  };
  const states = async () => {
    const rows = await incidentRows();
    return rows.map(({ kind, status, linkedTo }) => [kind, status, linkedTo]);
  };
  const messageKeys = async () => {
    const entries = await healthEntries();
    return entries.map(({ messageKey }) => messageKey);
  };
  /** A working source whose last new article and first read are at `lastNewArticle` and `firstRead`. */
  const working = async (
    lastNewArticle: number | null,
    firstRead: number,
    own: number | null = null,
  ) =>
    source({
      healthStatus: 'working',
      firstSuccessfulReadAt: new Date(firstRead),
      lastSuccessfulReadAt: new Date(firstRead),
      lastNewArticleAt: lastNewArticle === null ? null : new Date(lastNewArticle),
      healthStatusChangedAt: new Date(firstRead),
      silencePeriodDays: own,
    });

  describe('a source whose reads fail', () => {
    it('[COL-41] [CA-COL-17] [COL-40] [CL-COL-05] becomes down at its second failed run in a row, the one active source, stays active and is counted at each run', async () => {
      const id = await source();

      await failingRun(MONDAY_AFTERNOON, id);
      expect({ state: await stateOf(id), incidents: await incidentRows() }).toMatchObject({
        state: {
          healthStatus: 'never_read',
          consecutiveFailedRuns: 1,
          failureStreakStartedAt: new Date(MONDAY_AFTERNOON),
        },
        incidents: [],
      });

      await failingRun(MONDAY_EVENING, id);
      const wentDownAt = new Date(MONDAY_EVENING + RUN_LENGTH_MS);
      expect(await stateOf(id)).toMatchObject({
        healthStatus: 'down',
        healthStatusChangedAt: wentDownAt,
        consecutiveFailedRuns: 2,
        failureStreakStartedAt: new Date(MONDAY_AFTERNOON),
        activationStatus: 'active',
        rowVersion: 1,
      });
      const down = {
        kind: 'press_source_down',
        causeKey: String(id),
        status: 'open',
        openedAt: wentDownAt,
        closedAt: null,
        linkedTo: id,
      };
      expect(await incidentRows()).toStrictEqual([down]);

      await failingRun(TUESDAY_AFTERNOON, id);
      expect({ state: await stateOf(id), incidents: await incidentRows() }).toMatchObject({
        state: {
          healthStatus: 'down',
          healthStatusChangedAt: wentDownAt,
          consecutiveFailedRuns: 3,
        },
        incidents: [down],
      });
    });

    it('[CA-TRV-13] [COL-41] journals at level incident what happened, since when, the consequence and what to do', async () => {
      const id = await source();
      await failingRun(MONDAY_AFTERNOON, id);
      await failingRun(MONDAY_EVENING, id);

      expect(await healthEntries()).toStrictEqual([
        {
          messageKey: 'press_source_went_down',
          level: 'incident',
          text: 'The feed of a press source could not be read in 2 collection runs in a row. Its articles have not been collected since Mon 23 Nov 2026, 16:30, and it is still read at each collection. What to do: open the list of press sources and check its address; if the outlet changed it, replace it.',
          objectRef: subject(id),
        },
      ]);
    });

    it('[COL-41] [CA-TRV-13] counts the failed runs that `collection.failedRunsBeforeDown` sets, and journals the whole streak once the owner lowers it below the streak', async () => {
      await setOwnerParam(db, 'collection.failedRunsBeforeDown', 4);
      const id = await source();
      await failingRun(MONDAY_AFTERNOON, id);
      await failingRun(MONDAY_EVENING, id);
      await failingRun(TUESDAY_AFTERNOON, id);
      expect(await stateOf(id)).toMatchObject({ healthStatus: 'never_read' });

      await setOwnerParam(db, 'collection.failedRunsBeforeDown', 2);
      await failingRun(toEpochMs(MONDAY_EVENING + DAY_MS), id);
      expect(await stateOf(id)).toMatchObject({ healthStatus: 'down', consecutiveFailedRuns: 4 });
      expect(await healthEntries()).toMatchObject([
        {
          text: 'The feed of a press source could not be read in 4 collection runs in a row. Its articles have not been collected since Mon 23 Nov 2026, 16:30, and it is still read at each collection. What to do: open the list of press sources and check its address; if the outlet changed it, replace it.',
        },
      ]);
    });

    it('[COL-43] [CA-COL-17] works again at a read that brings articles, closes the incident and journals the interruption from the first failed run, changing no other source', async () => {
      // The first row of the table, so that a read of another source that lost its filter reads it.
      const decoy = await source();
      const untouched = await stateOf(decoy);
      const id = await source();
      await failingRun(MONDAY_AFTERNOON, id);
      await failingRun(MONDAY_EVENING, id);
      current = TUESDAY_AFTERNOON;

      expect(await succeed(id, true)).toStrictEqual({
        health: 'working',
        interruptionStartedAt: MONDAY_AFTERNOON,
      });
      expect(await stateOf(id)).toMatchObject({
        healthStatus: 'working',
        healthStatusChangedAt: new Date(TUESDAY_AFTERNOON),
        consecutiveFailedRuns: 0,
        failureStreakStartedAt: null,
        firstSuccessfulReadAt: new Date(TUESDAY_AFTERNOON),
        lastSuccessfulReadAt: new Date(TUESDAY_AFTERNOON),
        lastNewArticleAt: new Date(TUESDAY_AFTERNOON),
      });
      expect(await incidentRows()).toMatchObject([
        { kind: 'press_source_down', status: 'closed', closedAt: new Date(TUESDAY_AFTERNOON) },
      ]);
      expect(await healthEntries()).toMatchObject([
        { messageKey: 'press_source_went_down' },
        {
          messageKey: 'press_source_read_again',
          level: 'info',
          text: 'A read of a press source succeeded again after an interruption of 24 h. Its articles are collected again. What to do: nothing.',
          objectRef: subject(id),
        },
      ]);
      expect(await stateOf(decoy)).toStrictEqual(untouched);
    });

    it('[CL-COL-06] [COL-41] goes down from silent, which closes the silent-source warning', async () => {
      const id = await source({ healthStatus: 'silent' });
      await inPass(async (tx) =>
        open(tx, { kind: 'press_source_silent', pressSourceId: id }, PASS_ID),
      );
      await failingRun(MONDAY_AFTERNOON, id);
      expect(await incidentRows()).toMatchObject([{ kind: 'press_source_silent', status: 'open' }]);

      await failingRun(MONDAY_EVENING, id);
      expect(await states()).toStrictEqual([
        ['press_source_silent', 'closed', null],
        ['press_source_down', 'open', id],
      ]);
    });

    it('[COL-41] links no second incident when the cause of its down incident is already open', async () => {
      const id = await source();
      await inPass(async (tx) =>
        open(tx, { kind: 'press_source_down', pressSourceId: id }, PASS_ID),
      );
      await failingRun(MONDAY_AFTERNOON, id);
      await failingRun(MONDAY_EVENING, id);

      expect(await incidentRows()).toMatchObject([{ kind: 'press_source_down', linkedTo: null }]);
      expect(await stateOf(id)).toMatchObject({ healthStatus: 'down' });
    });

    it('[CL-COL-06] counts a down source whose streak is lost from when it went down', async () => {
      const wentDown = toEpochMs(MONDAY_AFTERNOON - DAY_MS);
      const id = await source({ healthStatus: 'down', healthStatusChangedAt: new Date(wentDown) });

      expect(await succeed(id, true)).toStrictEqual({
        health: 'working',
        interruptionStartedAt: wentDown,
      });
    });

    it('refuses as bugs the read and the failure of a source that does not exist', async () => {
      await expect(succeed(999, true)).rejects.toThrow('No press source has the id 999.');
      await expect(finish([failed(999)])).rejects.toThrow('No press source has the id 999.');
    });
  });

  describe('a run in which every active source fails', () => {
    it('[COL-44] [CA-COL-19] [CL-COL-05] opens one "collection impossible" for five failing sources, and counts no streak nor changes any health', async () => {
      const ids = [await source(), await source(), await source(), await source(), await source()];
      await failingRun(MONDAY_AFTERNOON, ...ids);
      await failingRun(MONDAY_EVENING, ...ids);

      expect(await incidentRows()).toStrictEqual([
        {
          kind: 'collection_impossible',
          causeKey: '',
          status: 'open',
          openedAt: new Date(MONDAY_AFTERNOON + RUN_LENGTH_MS),
          closedAt: null,
          linkedTo: null,
        },
      ]);
      for (const id of ids) {
        expect(await stateOf(id)).toMatchObject({
          healthStatus: 'never_read',
          consecutiveFailedRuns: 0,
          failureStreakStartedAt: null,
        });
      }
    });

    it('[COL-44] [CL-COL-05] closes at the end of the first later run with a successful read, which counts its failures', async () => {
      const [first, second] = [await source(), await source()];
      await failingRun(MONDAY_AFTERNOON, first, second);
      current = MONDAY_EVENING;
      await succeed(first, true);
      await finish([{ pressSourceId: first, outcome: 'success' }, failed(second)]);

      expect(await incidentRows()).toMatchObject([
        {
          kind: 'collection_impossible',
          status: 'closed',
          openedAt: new Date(MONDAY_AFTERNOON + RUN_LENGTH_MS),
          closedAt: new Date(MONDAY_EVENING + RUN_LENGTH_MS),
        },
      ]);
      expect(await stateOf(second)).toMatchObject({
        consecutiveFailedRuns: 1,
        failureStreakStartedAt: new Date(MONDAY_EVENING),
      });
    });

    it('[CL-COL-05] closes nothing at a run that read no source', async () => {
      const [first, second] = [await source(), await source()];
      await failingRun(MONDAY_AFTERNOON, first, second);
      await finish([]);

      expect(await incidentRows()).toMatchObject([{ status: 'open' }]);
    });
  });

  describe('a source that brings no new article', () => {
    it('[COL-42] [CA-COL-18] becomes silent at a read three days after its last new article, with the warning and its journal entry', async () => {
      const id = await working(daysBefore(3), daysBefore(10));

      expect(await succeed(id, false)).toStrictEqual({
        health: 'silent',
        interruptionStartedAt: null,
      });
      expect(await stateOf(id)).toMatchObject({
        healthStatus: 'silent',
        healthStatusChangedAt: new Date(MONDAY_AFTERNOON),
        lastNewArticleAt: new Date(daysBefore(3)),
      });
      expect(await incidentRows()).toStrictEqual([
        {
          kind: 'press_source_silent',
          causeKey: String(id),
          status: 'open',
          openedAt: new Date(MONDAY_AFTERNOON),
          closedAt: null,
          linkedTo: id,
        },
      ]);
      expect(await healthEntries()).toStrictEqual([
        {
          messageKey: 'press_source_went_silent',
          level: 'warning',
          text: 'The feed of a press source can be read but has brought no new article since Fri 20 Nov 2026, 16:30. The outlet may have moved its feed, and its new articles would then be missed. What to do: open the list of press sources and check that the address of its feed is still the right one.',
          objectRef: subject(id),
        },
      ]);
    });

    it('[COL-42] [COL-40] stays working one millisecond before its silence period ends, or when the read brings an article', async () => {
      const early = await working(toEpochMs(daysBefore(3) + 1), daysBefore(10));
      const fresh = await working(daysBefore(3), daysBefore(10));

      expect([await healthAfter(early, false), await healthAfter(fresh, true)]).toStrictEqual([
        'working',
        'working',
      ]);
      expect(await stateOf(early)).toMatchObject({
        healthStatus: 'working',
        healthStatusChangedAt: new Date(daysBefore(10)),
        firstSuccessfulReadAt: new Date(daysBefore(10)),
        lastSuccessfulReadAt: new Date(MONDAY_AFTERNOON),
      });
      expect(await incidentRows()).toStrictEqual([]);
    });

    it('[COL-42] counts its own silence period, else `collection.silencePeriodDays`, in days of 24 hours', async () => {
      await setOwnerParam(db, 'collection.silencePeriodDays', 2);
      const byDefault = await working(daysBefore(2), daysBefore(10));
      const ownShort = await working(daysBefore(1), daysBefore(10), 1);
      const ownLong = await working(daysBefore(4), daysBefore(10), 5);

      expect([
        await healthAfter(byDefault, false),
        await healthAfter(ownShort, false),
        await healthAfter(ownLong, false),
      ]).toStrictEqual(['silent', 'silent', 'working']);
    });

    it('[COL-42] [CL-COL-06] counts from the latest of its last new article, its first successful read and its last reactivation', async () => {
      const sinceFirstRead = await working(null, daysBefore(3));
      const firstReadLater = await working(daysBefore(9), daysBefore(2));
      const reactivated = await working(daysBefore(9), daysBefore(10));
      await insertDeactivation(db, {
        pressSourceId: reactivated,
        overrides: {
          deactivatedAt: new Date(daysBefore(8)),
          reactivatedAt: new Date(daysBefore(2)),
        },
      });
      const neverRead = await source();

      expect([
        await healthAfter(sinceFirstRead, false),
        await healthAfter(firstReadLater, false),
        await healthAfter(reactivated, false),
      ]).toStrictEqual(['silent', 'working', 'working']);
      expect(await succeed(neverRead, false)).toStrictEqual({
        health: 'working',
        interruptionStartedAt: null,
      });
      expect(await stateOf(neverRead)).toMatchObject({
        healthStatus: 'working',
        healthStatusChangedAt: new Date(MONDAY_AFTERNOON),
        firstSuccessfulReadAt: new Date(MONDAY_AFTERNOON),
        lastSuccessfulReadAt: new Date(MONDAY_AFTERNOON),
        lastNewArticleAt: null,
      });
      expect(await healthEntries()).toMatchObject([{ messageKey: 'press_source_went_silent' }]);
    });

    it('[COL-43] works again at a read that brings a new article, closes the warning and journals the time without one', async () => {
      const id = await working(daysBefore(5), daysBefore(10));
      await succeed(id, false);
      current = toEpochMs(MONDAY_AFTERNOON + HOUR_MS);
      await succeed(id, false);
      expect(await stateOf(id)).toMatchObject({
        healthStatus: 'silent',
        healthStatusChangedAt: new Date(MONDAY_AFTERNOON),
      });
      expect(await incidentRows()).toMatchObject([{ status: 'open' }]);
      current = toEpochMs(MONDAY_AFTERNOON + DAY_MS);

      expect(await succeed(id, true)).toStrictEqual({
        health: 'working',
        interruptionStartedAt: daysBefore(5),
      });
      expect(await states()).toStrictEqual([['press_source_silent', 'closed', id]]);
      expect(await healthEntries()).toMatchObject([
        { messageKey: 'press_source_went_silent' },
        {
          messageKey: 'press_source_articles_again',
          level: 'info',
          text: 'A read of a press source brought a new article again after 6 days without one. The source works again. What to do: nothing.',
        },
      ]);
    });

    it('[CL-COL-06] leaves silent without an article after a reactivation, closing the warning with no interruption journaled', async () => {
      const id = await working(daysBefore(5), daysBefore(10));
      await succeed(id, false);
      await insertDeactivation(db, {
        pressSourceId: id,
        overrides: {
          deactivatedAt: new Date(MONDAY_AFTERNOON),
          reactivatedAt: new Date(MONDAY_AFTERNOON + HOUR_MS),
        },
      });
      current = toEpochMs(MONDAY_AFTERNOON + DAY_MS);

      expect(await succeed(id, false)).toStrictEqual({
        health: 'working',
        interruptionStartedAt: null,
      });
      expect(await incidentRows()).toMatchObject([
        { kind: 'press_source_silent', status: 'closed' },
      ]);
      expect(await messageKeys()).toStrictEqual(['press_source_went_silent']);
    });

    it('[COL-40] [CL-COL-06] goes straight from down to silent at a read without a new article', async () => {
      const id = await working(daysBefore(5), daysBefore(10));
      await failingRun(MONDAY_AFTERNOON, id);
      await failingRun(MONDAY_EVENING, id);
      current = TUESDAY_AFTERNOON;

      expect(await succeed(id, false)).toStrictEqual({
        health: 'silent',
        interruptionStartedAt: MONDAY_AFTERNOON,
      });
      expect(await stateOf(id)).toMatchObject({
        healthStatus: 'silent',
        healthStatusChangedAt: new Date(TUESDAY_AFTERNOON),
      });
      expect(await states()).toStrictEqual([
        ['press_source_down', 'closed', id],
        ['press_source_silent', 'open', id],
      ]);
      expect(await messageKeys()).toStrictEqual([
        'press_source_went_down',
        'press_source_read_again',
        'press_source_went_silent',
      ]);
    });
  });

  describe('the "Add a collection time" warning', () => {
    it('[CL-COL-24] opens for its source, closes only at a read whose gap test records no gap, and opens again at a later gap', async () => {
      const id = await source({
        healthStatus: 'working',
        firstSuccessfulReadAt: new Date(MONDAY_AFTERNOON),
      });
      const raise = async () =>
        inPass(async (tx) => raiseFeedTooShort(tx, { pressSourceId: id, passId: PASS_ID }));

      await raise();
      await raise();
      await succeed(id, true, 'gap_recorded');
      await succeed(id, true, 'not_run');
      expect(await states()).toStrictEqual([['feed_too_short', 'open', id]]);

      await succeed(id, true, 'no_gap');
      expect(await states()).toStrictEqual([['feed_too_short', 'closed', id]]);

      await raise();
      expect(await states()).toStrictEqual([
        ['feed_too_short', 'closed', id],
        ['feed_too_short', 'open', id],
      ]);
    });
  });
});
