import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, eventCorrections, events, parameterOverrides } from '@/lib/db';
import { createCalendarDerived, withdrawnEventCount } from '@/lib/events';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  ledgerEntryCounts,
  MEDIA_STORM,
} from '@/lib/testing';
import {
  addDays,
  fixedClock,
  gameDayStart,
  installFakeClock,
  toEpochMs,
  toIsoDate,
} from '@/lib/time';

import { findDuplicates, replacementScope } from './duplicates';

import type { DuplicateSearch, ResultEvent, ResultMatch } from './duplicates';
import type { AcceptedEvent, ExchangeDate } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';
import type { FingerprintSubject } from '@/lib/events';
import type { IsoDate } from '@/lib/time';

const START = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const PLAYER = leaguePlayerId('p01');
const OTHER_PLAYER = leaguePlayerId('p02');
// Invented research types beside the media storm, for the possible duplicates (CL-IMP-13).
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
// The days of CA-IMP-13: a saved event of 14 January 2021, the result's of the 15th.
const SAVED_DAY = '2021-01-14';
const RESULT_DAY = '2021-01-15';
const LINK = 'https://news.example.com/locker-room';
const OTHER_LINK = 'https://daily.example.org/practice';
const THIRD_LINK = 'https://daily.example.org/gym';
const FOURTH_LINK = 'https://radio.example.net/show';
// A day far from every other, where a saved event's date is written and then put back.
const FAR_DAY = '1999-01-01';
// A result long enough to show that the correspondences send no statement per event.
const LONG_RESULT = 30;
// 03:30 UTC on 15 January 2021: still the 14th in New York (UTC−5), the 15th in Paris (UTC+1).
const NIGHT_OF_THE_14TH = toEpochMs(Date.UTC(2021, 0, 15, 3, 30));
const NEW_YORK_OFFSET_MINUTES = -300;
const PARIS_OFFSET_MINUTES = 60;
// The number of events and of corrected ones of CA-IMP-16.
const IMPORTED = 20;
const CORRECTED = 2;
// The first of a run of days, each far from the saved days of the tests around it.
const RUN_START = toIsoDate('2021-02-01');

/** A public date with a time, written on `on` in the offset `offsetMinutes`. */
function atInstant(on: string, at: number, offsetMinutes: number): ExchangeDate {
  return { kind: 'instant', on, at, offsetMinutes };
}

/** An accepted event of the result, of `typeId` as read, dated `publicDate`, citing `links`. */
function accepted(
  publicDate: ExchangeDate,
  links: readonly string[],
  typeId: string,
): AcceptedEvent {
  return {
    type: { kind: 'type', typeId, sheetVersion: 1, toRequalify: false },
    publicDate,
    description: 'The press covered the player for two days.',
    sources: links.map((url, at) => ({
      position: at + 1,
      url: `${url}?utm_source=feed`,
      cleanedUrl: url,
      outlet: undefined,
      title: undefined,
      publicationDate: publicDate,
      dateWarning: undefined,
    })),
    context: { injuryReturn: 'unknown', gameStakes: 'unknown', detail: undefined },
    researchConfidence: 'high',
    unverifiedNote: undefined,
  };
}

/** A result event dated `date`, a day without a time when written so, of a media storm by default. */
function result(
  date: string | ExchangeDate,
  { links = [], eventTypeId = MEDIA_STORM }: { links?: string[]; eventTypeId?: string | null } = {},
): ResultEvent {
  const publicDate: ExchangeDate = typeof date === 'string' ? { kind: 'date', on: date } : date;
  return { event: accepted(publicDate, links, eventTypeId ?? 'split-type'), eventTypeId };
}

/** An event added, with its possible duplicates, its flag and the saved event it was kept distinct from. */
function added({
  possible = [],
  isFlagged = false,
  keptFrom = null,
}: { possible?: number[]; isFlagged?: boolean; keptFrom?: number | null } = {}): ResultMatch {
  return {
    kind: 'added',
    keptDistinctFrom: keptFrom,
    possibleDuplicates: possible,
    flagged: isFlagged,
  };
}

/** The duplicate of the saved event `playerEventId`. */
function savedDuplicate(playerEventId: number): ResultMatch {
  return { kind: 'saved_duplicate', playerEventId };
}

/** The duplicate of the earlier result event `index`. */
function resultDuplicate(index: number): ResultMatch {
  return { kind: 'result_duplicate', index };
}

/** Notes in `statements` every statement that `db` sends from now on. */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

/** A fingerprint subject of the player, a media storm by default. */
function subject(
  reference: string,
  { eventTypeId = MEDIA_STORM, playerId = PLAYER } = {},
): FingerprintSubject {
  return { playerId, eventTypeId, reference: toIsoDate(reference) };
}

describe('the correspondences of a research result', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let importId: number;
  let otherImportId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    const request = await insertRequest(db, { playerId: PLAYER });
    ({ id: importId } = await insertImport(db, { request }));
    const otherRequest = await insertRequest(db, { playerId: OTHER_PLAYER });
    ({ id: otherImportId } = await insertImport(db, { request: otherRequest }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves the owner's value of a parameter that the correspondences read. */
  async function setParameter(
    parameterKey: 'display.timeZone' | 'imports.duplicateMaxDateGapDays',
    value: string | number,
  ): Promise<void> {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey, value })
      .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value } });
  }

  /** Marks the event `playerEventId` corrected by hand, `times` times. */
  async function correct(playerEventId: number, times = 1): Promise<void> {
    const rows = Array.from({ length: times }, () => ({
      playerEventId,
      field: 'description' as const,
    }));
    await db.insert(eventCorrections).values(rows);
  }

  /**
   * Saves a historical event of the player, written on `on`, at the instant `at` in UTC−5
   * when given, citing `links`, and gives its identifier.
   */
  async function saved(
    on: string,
    {
      links = [],
      eventTypeId = MEDIA_STORM,
      playerId = PLAYER,
      at,
    }: { links?: string[]; eventTypeId?: string; playerId?: string; at?: number } = {},
  ): Promise<number> {
    const timed =
      at === undefined
        ? {}
        : {
            referenceAt: new Date(at),
            referenceOffsetMinutes: NEW_YORK_OFFSET_MINUTES,
            referenceDatePrecision: 'exact' as const,
          };
    const { id } = await insertHistoricalEvent(db, {
      playerId,
      originImportId: playerId === PLAYER ? importId : otherImportId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on, ...timed },
    });
    await Promise.all(
      links.map(async (cleanedUrl, index) =>
        insertEventSource(db, {
          playerEventId: id,
          overrides: { position: index + 1, url: `${cleanedUrl}?utm_source=feed`, cleanedUrl },
        }),
      ),
    );
    return id;
  }

  /**
   * Writes the date of the saved event `playerEventId` away and back to `on`, which moves
   * its row after the others in its table and its indexes: read without an order, it
   * would come last.
   */
  async function moveLast(playerEventId: number, on: string): Promise<void> {
    await db.update(events).set({ referenceDateOn: FAR_DAY }).where(eq(events.id, playerEventId));
    await db.update(events).set({ referenceDateOn: on }).where(eq(events.id, playerEventId));
  }

  /** Records a calendar-derived birthday event of the player and gives its day (CL-IMP-29). */
  async function calendarDay(): Promise<IsoDate> {
    await insertCalendarType(db);
    const season = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = season.values();
    const derived = await db.transaction(async (tx) =>
      createCalendarDerived(tx, {
        playerId: PLAYER,
        eventTypeId: BIRTHDAY,
        sheetVersionNumber: 1,
        derivedGameId: gameId,
        description: { template: 'birthday', player: 'The player' },
      }),
    );
    return derived.ok ? derived.value.playerEvent.referenceDate : toIsoDate(SAVED_DAY);
  }

  /** What the correspondences find for `results` of the player. */
  async function find(
    results: readonly ResultEvent[],
    options: Partial<Omit<DuplicateSearch, 'results'>> = {},
  ): Promise<readonly ResultMatch[]> {
    return findDuplicates(db, {
      playerId: PLAYER,
      results,
      keptAsDistinct: new Set(),
      replacement: null,
      ...options,
    });
  }

  describe('duplicates and possible duplicates', () => {
    it('[CA-IMP-13] [IMP-26] [CL-IMP-34] makes a result event of 15 January the duplicate of the saved one of the 14th, and adds it at a window of 0 days', async () => {
      const original = await saved(SAVED_DAY, { links: [LINK] });
      const results = [result(RESULT_DAY, { links: [OTHER_LINK] })];

      expect(await find(results)).toStrictEqual([savedDuplicate(original)]);
      await setParameter('imports.duplicateMaxDateGapDays', 0);
      expect(await find(results)).toStrictEqual([added()]);
    });

    it('[IMP-25] makes an event of the same type a duplicate by a common cleaned link, whatever its date', async () => {
      const original = await saved('2020-03-01', { links: [OTHER_LINK, LINK] });
      const results = [
        result('2021-06-30', { links: [LINK] }),
        result('2021-09-30', { links: [THIRD_LINK] }),
      ];

      expect(await find(results)).toStrictEqual([savedDuplicate(original), added()]);
    });

    it('[IMP-25] [IMP-26] [CL-IMP-34] sets every correspondence by the window, at 2, 0 then 7 days', async () => {
      const original = await saved(SAVED_DAY);
      const dispute = await saved('2021-06-01', { eventTypeId: DISPUTE });
      const farDispute = await saved('2021-05-28', { eventTypeId: DISPUTE });
      // 3 days after the saved storm; 2 and 6 days after the disputes; 6 days after the second.
      const results = [result('2021-01-17'), result('2021-06-03'), result('2021-06-09')];

      expect(await find(results)).toStrictEqual([added(), added({ possible: [dispute] }), added()]);
      await setParameter('imports.duplicateMaxDateGapDays', 0);
      expect(await find(results)).toStrictEqual([added(), added(), added()]);
      await setParameter('imports.duplicateMaxDateGapDays', 7);
      expect(await find(results)).toStrictEqual([
        savedDuplicate(original),
        added({ possible: [dispute, farDispute] }),
        resultDuplicate(1),
      ]);
    });

    it('[IMP-25] [CL-IMP-13] makes an event of another type close in date or link a possible duplicate, in the order recorded, a row moved last', async () => {
      const byLink = await saved('2020-03-01', { links: [LINK], eventTypeId: DISPUTE });
      const byDate = await saved(SAVED_DAY, { eventTypeId: DISPUTE });
      await saved('2021-01-10', { eventTypeId: DISPUTE });
      await moveLast(byLink, '2020-03-01');

      expect(await find([result(RESULT_DAY, { links: [LINK] })])).toStrictEqual([
        added({ possible: [byLink, byDate] }),
      ]);
    });

    it('[IMP-26] makes a result event the duplicate of the first recorded saved event it corresponds to, its row moved last', async () => {
      await saved('2020-03-01');
      const first = await saved('2021-01-16');
      await saved(RESULT_DAY);
      await moveLast(first, '2021-01-16');

      expect(await find([result(RESULT_DAY)])).toStrictEqual([savedDuplicate(first)]);
    });

    it('[IMP-25] [CL-IMP-12] compares the instant of a timed value, never the date it is written with', async () => {
      // 23:00 UTC on 14 January, written on the 14th at UTC−5: its days run to the 15th.
      const original = await saved(SAVED_DAY, { at: Date.UTC(2021, 0, 14, 23) });
      // 04:00 UTC on 18 January, written on the 17th at UTC−5: 3 days and 5 hours later.
      const late = atInstant('2021-01-17', Date.UTC(2021, 0, 18, 4), NEW_YORK_OFFSET_MINUTES);

      expect(await find([result('2021-01-17')])).toStrictEqual([savedDuplicate(original)]);
      expect(await find([result(late)])).toStrictEqual([added()]);
    });

    it('[IMP-26] [CL-IMP-13] keeps the first of two corresponding result events, and adds close events of other types', async () => {
      const results = [
        result(SAVED_DAY),
        result(RESULT_DAY, { eventTypeId: DISPUTE }),
        result(RESULT_DAY),
      ];

      expect(await find(results)).toStrictEqual([added(), added(), resultDuplicate(0)]);
    });

    it('[IMP-26] [IMP-25] [CL-IMP-13] compares the first of each chain with the saved events by the links of its whole chain', async () => {
      const storm = await saved('2020-05-01', { links: [OTHER_LINK] });
      const dispute = await saved('2020-05-01', { links: [FOURTH_LINK], eventTypeId: DISPUTE });
      const results = [
        // Its position among the typed events is then one less than its index in the result.
        result(SAVED_DAY, { eventTypeId: null }),
        // A chain by date whose second event cites the saved storm's link.
        result('2021-01-13', { links: [LINK] }),
        result(RESULT_DAY, { links: [OTHER_LINK] }),
        // A chain by date whose second event cites the saved dispute's link.
        result('2021-09-30', { links: [THIRD_LINK] }),
        result('2021-09-29', { links: [FOURTH_LINK] }),
      ];

      expect(await find(results)).toStrictEqual([
        { kind: 'awaiting_type' },
        savedDuplicate(storm),
        resultDuplicate(1),
        added({ possible: [dispute] }),
        resultDuplicate(3),
      ]);
    });

    it('[IMP-28] [CA-IMP-15] [IMP-26] adds nothing when the same result is pasted again in complement mode', async () => {
      const results = [
        result(SAVED_DAY, { links: [LINK, OTHER_LINK, THIRD_LINK] }),
        result(RESULT_DAY, { links: [FOURTH_LINK] }),
        result('2021-06-01', { links: [FOURTH_LINK] }),
      ];
      // The second by its date, the third by the link that it shares with the second.
      expect(await find(results)).toStrictEqual([added(), resultDuplicate(0), resultDuplicate(0)]);
      // The save keeps the first event's 3 sources, the maximum, and not the later link.
      const first = await saved(SAVED_DAY, { links: [LINK, OTHER_LINK, THIRD_LINK] });

      expect(await find(results)).toStrictEqual([
        savedDuplicate(first),
        resultDuplicate(0),
        resultDuplicate(0),
      ]);
    });

    it('[IMP-26] adds a duplicate kept as distinct events, with its possible duplicates, and compares it within the result', async () => {
      const original = await saved('2021-01-10');
      const other = await saved('2021-01-12', { eventTypeId: DISPUTE });
      const keptAsDistinct = new Set([0]);

      expect(
        await find([result('2021-01-12'), result(SAVED_DAY)], { keptAsDistinct }),
      ).toStrictEqual([added({ possible: [other], keptFrom: original }), resultDuplicate(0)]);
    });

    it("[CL-IMP-29] never takes another player's event, a detected event or a calendar-derived event as a candidate", async () => {
      const day = await calendarDay();
      await saved(day, { playerId: OTHER_PLAYER, links: [LINK] });
      const referenceAt = new Date(gameDayStart(day));
      await insertDetectedEvent(db, { playerId: PLAYER, overrides: { referenceAt } });
      const results = [result(day, { links: [LINK] }), result(day, { eventTypeId: BIRTHDAY })];

      expect(await find(results)).toStrictEqual([added(), added()]);
    });

    it('[IMP-11] [IMP-25] leaves an event that awaits the split choice uncompared and unchecked', async () => {
      const storm = await saved(SAVED_DAY);
      await insertWithdrawalFingerprint(db, subject(SAVED_DAY, { eventTypeId: DISPUTE }));
      const results = [
        result(SAVED_DAY, { eventTypeId: null }),
        result(SAVED_DAY, { eventTypeId: DISPUTE }),
        result(RESULT_DAY, { eventTypeId: DISPUTE }),
      ];

      expect(await find(results)).toStrictEqual([
        { kind: 'awaiting_type' },
        added({ possible: [storm], isFlagged: true }),
        resultDuplicate(1),
      ]);
    });

    it('[IMP-25] sends as many statements for thirty result events as for one', async () => {
      await saved(SAVED_DAY, { links: [LINK] });
      const days = Array.from({ length: LONG_RESULT }, (_, at) => addDays(RUN_START, at * 10));
      const one: string[] = [];
      recordStatements(db, one);
      await find([result(SAVED_DAY, { eventTypeId: DISPUTE })]);
      const thirty: string[] = [];
      recordStatements(db, thirty);

      expect(await find(days.map((day) => result(day)))).toStrictEqual(days.map(() => added()));
      expect(one.length).toBeGreaterThan(0);
      expect(thirty).toHaveLength(one.length);
    });
  });

  describe('withdrawal fingerprints', () => {
    it('[CL-IMP-28] [CL-DSN-06] flags an event whose player, type and day within the window match a live fingerprint', async () => {
      const day = toIsoDate(RESULT_DAY);
      await insertWithdrawalFingerprint(db, subject(addDays(day, 2)));
      await insertWithdrawalFingerprint(
        db,
        subject(addDays(day, -10), { playerId: OTHER_PLAYER, eventTypeId: DISPUTE }),
      );
      await insertWithdrawalFingerprint(db, subject(addDays(day, -10), { eventTypeId: RUMOR }));
      const before = await ledgerEntryCounts(db);
      const results = [
        result(RESULT_DAY),
        result(addDays(day, -10), { eventTypeId: DISPUTE }),
        result(addDays(day, -20)),
      ];

      expect(await find(results)).toStrictEqual([added({ isFlagged: true }), added(), added()]);
      expect(await ledgerEntryCounts(db)).toStrictEqual(before);
      expect(await withdrawnEventCount(db)).toBe(0);
    });

    it('[CL-IMP-28] [CL-IMP-34] follows the correspondence window, at 0 then at 7 days', async () => {
      await insertWithdrawalFingerprint(db, subject(SAVED_DAY, { eventTypeId: DISPUTE }));
      const results = [result('2021-01-21', { eventTypeId: DISPUTE })];

      await setParameter('imports.duplicateMaxDateGapDays', 0);
      expect(await find(results)).toStrictEqual([added()]);
      await setParameter('imports.duplicateMaxDateGapDays', 7);
      expect(await find(results)).toStrictEqual([added({ isFlagged: true })]);
    });

    it("[CL-DSN-06] [CL-IMP-28] takes the day of an instant in the owner's zone", async () => {
      await setParameter('imports.duplicateMaxDateGapDays', 0);
      await insertWithdrawalFingerprint(db, subject(SAVED_DAY));
      const results = [result(atInstant(RESULT_DAY, NIGHT_OF_THE_14TH, PARIS_OFFSET_MINUTES))];

      await setParameter('display.timeZone', 'America/New_York');
      expect(await find(results)).toStrictEqual([added({ isFlagged: true })]);
      await setParameter('display.timeZone', 'Europe/Paris');
      expect(await find(results)).toStrictEqual([added()]);
    });

    it('[CL-IMP-28] checks the type after a merge, a duplicate kept as distinct, and never a duplicate left out', async () => {
      const original = await saved(SAVED_DAY);
      // An event of the dispute, a type merged into the storm since, keeps its sheet (CL-IMP-21).
      await db.update(events).set({ sheetEventTypeId: DISPUTE }).where(eq(events.id, original));
      await insertWithdrawalFingerprint(db, subject(SAVED_DAY));
      const merged: ResultEvent = {
        event: accepted({ kind: 'date', on: SAVED_DAY }, [], 'absorbed-type'),
        eventTypeId: MEDIA_STORM,
      };
      const keptAsDistinct = new Set([0]);

      expect(await find([merged, result(SAVED_DAY)], { keptAsDistinct })).toStrictEqual([
        added({ isFlagged: true, keptFrom: original }),
        resultDuplicate(0),
      ]);
      expect(await find([merged])).toStrictEqual([savedDuplicate(original)]);
      // A duplicate left out, on a withdrawn day, then an event far from every fingerprint.
      expect(await find([result(RESULT_DAY), result('2021-06-01')])).toStrictEqual([
        savedDuplicate(original),
        added(),
      ]);
    });
  });

  describe('the scope of a replacement', () => {
    it('[CA-IMP-16] [IMP-29] counts 20 deletions, 2 of them corrected by hand, and no detected event', async () => {
      const days = Array.from({ length: IMPORTED }, (_, at) => addDays(RUN_START, at));
      const ids = await Promise.all(days.map(async (day) => saved(day)));
      await correct(ids[3] ?? 0, 2);
      await correct(ids[17] ?? 0);
      const referenceAt = new Date(Date.UTC(2021, 1, 5));
      await insertDetectedEvent(db, { playerId: PLAYER, overrides: { referenceAt } });
      const periods = [{ eventTypeId: MEDIA_STORM, startOn: '2021-01-01', endOn: '2021-12-31' }];

      expect(await replacementScope(db, PLAYER, periods)).toStrictEqual({
        types: [
          {
            eventTypeId: MEDIA_STORM,
            playerEventIds: ids.toSorted((one, other) => one - other),
            correctedCount: CORRECTED,
          },
        ],
        deletedCount: IMPORTED,
        correctedCount: CORRECTED,
      });
    });

    it('[IMP-29] [CL-IMP-20] [CL-IMP-09] keeps each type to its own period, bounds included, by the date as written', async () => {
      const otherRequest = await insertRequest(db, { playerId: PLAYER });
      const later = await insertImport(db, { request: otherRequest, mode: 'addition' });
      const first = await saved('2021-01-01');
      await saved('2020-12-31');
      // 02:00 UTC on 1 February, written on 31 January at UTC−5.
      const timed = await saved('2021-01-31', { at: Date.UTC(2021, 1, 1, 2) });
      await saved('2021-02-01');
      const { id: fromLater } = await insertHistoricalEvent(db, {
        playerId: PLAYER,
        originImportId: later.id,
        overrides: { referenceDateOn: '2021-01-15' },
      });
      await saved('2021-01-15', { playerId: OTHER_PLAYER });
      await saved('2021-01-15', { eventTypeId: DISPUTE });
      const dispute = await saved('2021-06-01', { eventTypeId: DISPUTE });
      await correct(dispute);
      // A row updated is read last without an order: the scope still lists by identifier.
      await db.update(events).set({ description: 'Corrected.' }).where(eq(events.id, first));
      const periods = [
        { eventTypeId: RUMOR, startOn: '2021-01-01', endOn: '2021-12-31' },
        { eventTypeId: MEDIA_STORM, startOn: '2021-01-01', endOn: '2021-01-31' },
        { eventTypeId: DISPUTE, startOn: '2021-06-01', endOn: '2021-06-30' },
      ];

      expect(await replacementScope(db, PLAYER, periods)).toStrictEqual({
        types: [
          { eventTypeId: RUMOR, playerEventIds: [], correctedCount: 0 },
          {
            eventTypeId: MEDIA_STORM,
            playerEventIds: [first, timed, fromLater],
            correctedCount: 0,
          },
          { eventTypeId: DISPUTE, playerEventIds: [dispute], correctedCount: 1 },
        ],
        deletedCount: 4,
        correctedCount: 1,
      });
    });

    it('[IMP-29] [CL-IMP-29] never deletes a calendar-derived event, whatever the periods', async () => {
      const day = await calendarDay();
      const periods = [{ eventTypeId: BIRTHDAY, startOn: day, endOn: day }];

      expect(await replacementScope(db, PLAYER, periods)).toStrictEqual({
        types: [{ eventTypeId: BIRTHDAY, playerEventIds: [], correctedCount: 0 }],
        deletedCount: 0,
        correctedCount: 0,
      });
    });

    it('[IMP-29] deletes nothing without a retained period', async () => {
      await saved(SAVED_DAY);

      expect(await replacementScope(db, PLAYER, [])).toStrictEqual({
        types: [],
        deletedCount: 0,
        correctedCount: 0,
      });
    });

    it('[IMP-29] [IMP-28] leaves out of the candidates the saved events that the replacement deletes', async () => {
      const deleted = await saved(SAVED_DAY);
      const outside = await saved(SAVED_DAY, { eventTypeId: DISPUTE });
      const periods = [{ eventTypeId: MEDIA_STORM, startOn: '2021-01-01', endOn: '2021-01-31' }];
      const replacement = await replacementScope(db, PLAYER, periods);

      expect(await find([result(RESULT_DAY)], { replacement })).toStrictEqual([
        added({ possible: [outside] }),
      ]);
      expect(await find([result(RESULT_DAY)])).toStrictEqual([savedDuplicate(deleted)]);
    });
  });
});
