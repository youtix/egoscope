import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  alertSheets,
  boxScores,
  cases,
  createTestDatabase,
  events,
  games,
  trackedCases,
} from '@/lib/db';
import { paramsInForce } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertBoxScores,
  insertCalendarCase,
  insertCategoryChange,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertSheetEvent,
  insertSheetSection,
  insertTrackedCase,
  insertTrackedGameResult,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { dueCases } from './result-states';
import { required } from './stored-values';

import type { Database } from '@/lib/db';

// 1 July 2025 at noon UTC, after the season of the cases: the clock of the tests.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
const SEASON = '2024-25';
// The type of the later section of a sheet, another than that of its initial section.
const LATER_TYPE = 'press-conference';
const HOUR_MS = 3_600_000;
// A measured case: a final gap of 0.5, above the category threshold of 0.25.
const MEASURED = {
  status: 'measured',
  statusReason: null,
  measuredMinutes: 31.5,
  performanceIndex: 14,
  baselineSeason: SEASON,
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 3.1,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: 0.5,
  gapStatus: 'final',
} as const;
// A forecast of an increase, frozen at the clock.
const FROZEN = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 7,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: new Date(T),
} as const;
const AT_BASELINE_BUILDING = {
  status: 'awaiting_game',
  statusReason: 'baseline_building',
  baselineStatus: 'building',
} as const;
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: new Date(T),
} as const;

type CaseColumns = Partial<typeof cases.$inferInsert>;
type TrackedColumns = Partial<typeof trackedCases.$inferInsert>;
type Status = (typeof alertSheets.$inferSelect)['status'];

/**
 * A database of the test's own at the clock, with the media storm, the season, the first
 * invented player and his lines, and an untracked case written first, so that no case's
 * identifier is its tracked case's, of the second invented player; a writer of tracked cases
 * of the first, each measured at his next game, with its detected event and a frozen
 * forecast unless said otherwise.
 */
async function world() {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  await insertEventType(db, { id: LATER_TYPE, name: LATER_TYPE });
  await insertLeagueSeason(db, SEASON);
  const { id: playerId } = await insertPlayer(db, { source: 'p01' });
  await insertBoxScores(db, { playerId, source: 'p01', season: SEASON });
  const other = await insertPlayer(db, { source: 'p02' });
  await insertAwaitingCase(db, { playerId: other.id, overrides: { origin: 'historical' } });
  const played = await db
    .select({ id: games.id })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(eq(boxScores.playerId, playerId))
    .orderBy(asc(games.scheduledStartAt));
  let used = 0;
  const tracked = async (row: CaseColumns = {}, forecast: TrackedColumns = FROZEN) => {
    const game = required(played[used]);
    used += 1;
    const overrides = { ...MEASURED, measuredGameId: game.id, ...row };
    const { id: caseId } = await insertAwaitingCase(db, { playerId, overrides });
    await insertDetectedEvent(db, { playerId, overrides: { caseId } });
    const trackedCase = await insertTrackedCase(db, { caseId, overrides: forecast });
    return trackedCase.id;
  };
  return { db, playerId, tracked };
}

/** The identifier of the tracked case's core case. */
async function caseOf(db: Database, id: number): Promise<number> {
  const [row] = await db.select().from(trackedCases).where(eq(trackedCases.id, id));
  return required(row).caseId;
}

/**
 * Puts the events of the tracked case `id` in the initial section of a sheet of its own,
 * open unless said otherwise, followed by the section of a later event of another type when
 * `later` is set.
 */
async function onSheet(
  db: Database,
  {
    playerId,
    id,
    status = 'open',
    later = false,
  }: Readonly<{ playerId: string; id: number; status?: Status; later?: boolean }>,
) {
  const caseId = await caseOf(db, id);
  const caseEvents = await db
    .select({ id: events.id })
    .from(events)
    .where(eq(events.caseId, caseId));
  const sheet = await insertAlertSheet(db, { playerId, overrides: { producedAt: new Date(T) } });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  for (const event of caseEvents) {
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
  }
  if (later) {
    const overrides = { kind: 'later_event', eventTypeId: LATER_TYPE } as const;
    await insertSheetSection(db, { alertSheetId: sheet.id, overrides });
  }
  await db.update(alertSheets).set({ status }).where(eq(alertSheets.id, sheet.id));
}

/** What the step has to do, case by case, in the order of the tracked cases. */
async function dueOf(db: Database) {
  const due = await dueCases(db, await paramsInForce(db));
  return due
    .map(({ tracked, isCalendarType, hasResult, category, hasCategoryChange, ...work }) => ({
      id: tracked.id,
      isCalendarType,
      hasResult,
      category,
      hasCategoryChange,
      result: work.result,
      hasSheetsToClose: work.hasSheetsToClose,
    }))
    .toSorted((left, right) => left.id - right.id);
}

/** A case due its first category and its final result, as `dueOf` gives it. */
const firstFinal = (id: number) => ({
  id,
  isCalendarType: false,
  hasResult: false,
  category: 'confirmed',
  hasCategoryChange: true,
  result: 'final',
  hasSheetsToClose: false,
});

/** A case with a result, due only an entry of its category history, as `dueOf` gives it. */
const change = (id: number, category: string | null) => ({
  ...firstFinal(id),
  hasResult: true,
  category,
  result: null,
});

describe(
  'what the step after a statistics run has to do',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[SUI-19] [CL-SUI-03] [CL-SUI-22] leaves a case with a measured game to a later run until its forecast is frozen', async () => {
      const { db, tracked } = await world();
      const measured = await tracked({}, {});
      await tracked({ ...AT_BASELINE_BUILDING, normalizedGap: null, gapStatus: null }, {});
      const gameless = { status: 'not_measurable', statusReason: 'no_game_within_window' } as const;
      const nulls = { measuredGameId: null, performanceIndex: null, normalizedGap: null };
      // A game without its line: the case has no index, yet its forecast freezes at that game.
      const unavailable = {
        status: 'not_measurable',
        statusReason: 'box_score_unavailable',
      } as const;
      const indexless = { performanceIndex: null, normalizedGap: null, gapStatus: null };
      await tracked({ ...unavailable, ...indexless, baselineStatus: null }, {});
      const withoutGame = await tracked({ ...gameless, ...nulls, baselineStatus: null }, {});
      const final = { ...firstFinal(withoutGame), category: null, hasCategoryChange: false };

      const before = await dueOf(db);
      await db.update(trackedCases).set(FROZEN).where(eq(trackedCases.id, measured));

      expect(before).toStrictEqual([final]);
      await expect(dueOf(db)).resolves.toStrictEqual([firstFinal(measured), final]);
    });

    it('[SUI-15] [SUI-21] [CA-SUI-20] [CL-SUI-04] calls for an entry when the category, the gap or its status changed since the latest entry', async () => {
      const { db, tracked } = await world();
      const stored = { ...FROZEN, category: 'confirmed' } as const;
      const recorded = async (row: CaseColumns, forecast: TrackedColumns = stored) => {
        const id = await tracked(row, forecast);
        await insertTrackedGameResult(db, { trackedCaseId: id });
        return id;
      };
      const entry = async (id: number, hours: number, overrides: CaseColumns = {}) => {
        const values = { ...MEASURED, ...overrides };
        const { normalizedGap, gapStatus } = values;
        const changedAt = new Date(T + hours * HOUR_MS);
        const at = { changedAt, category: 'confirmed', normalizedGap, gapStatus } as const;
        await insertCategoryChange(db, { trackedCaseId: id, overrides: at });
      };
      const first = await recorded({}, FROZEN);
      const unchanged = await recorded({});
      await entry(unchanged, 0);
      const gap = await recorded({ normalizedGap: 0.6 });
      await entry(gap, 0);
      const status = await recorded({});
      await entry(status, 0, { gapStatus: 'provisional' });
      const neutral = await recorded({ normalizedGap: 0.2, gapStatus: 'provisional' });
      await entry(neutral, 0, { normalizedGap: 0.3, gapStatus: 'provisional' });
      // Its latest entry is the latest by instant, written before or after an earlier one.
      const latestFirst = await recorded({});
      await entry(latestFirst, 2);
      await entry(latestFirst, 1, { normalizedGap: 0.9 });
      const latestLast = await recorded({});
      await entry(latestLast, 1, { normalizedGap: 0.9 });
      await entry(latestLast, 2);
      const excluded = await recorded({ status: 'excluded', normalizedGap: 0.7 }, FROZEN);
      await entry(excluded, 0);
      const leaving = await recorded({ status: 'excluded' });
      await entry(leaving, 0);

      const due = await dueOf(db);

      expect(due).toStrictEqual([
        change(first, 'confirmed'),
        change(gap, 'confirmed'),
        change(status, 'confirmed'),
        change(neutral, 'neutral'),
        change(leaving, null),
      ]);
    });

    it('[SUI-19] [SUI-20] [CL-SUI-09] [CL-DET-15] [CL-VUE-03] says which result each case is due', async () => {
      const { db, playerId, tracked } = await world();
      const results = async (id: number, kinds: readonly ('final' | 'indicative')[]) => {
        for (const kind of kinds) {
          await insertTrackedGameResult(db, { trackedCaseId: id, overrides: { kind } });
        }
      };
      const settled = { ...FROZEN, category: 'confirmed' } as const;
      const fresh = await tracked();
      const finalDone = await tracked({}, settled);
      await insertCategoryChange(db, {
        trackedCaseId: finalDone,
        overrides: { category: 'confirmed', normalizedGap: 0.5, gapStatus: 'final' },
      });
      await results(finalDone, ['indicative', 'final']);
      const afterIndicative = await tracked();
      await results(afterIndicative, ['indicative']);
      const building = { ...AT_BASELINE_BUILDING, normalizedGap: null, gapStatus: null };
      const indicative = await tracked(building);
      const indicativeDone = await tracked(building);
      await results(indicativeDone, ['indicative']);
      const pending = { status: 'awaiting_game', statusReason: 'statistics_pending' } as const;
      await tracked({ ...building, ...pending });
      const allDismissed = await tracked();
      const keptOne = await tracked();
      await db
        .update(events)
        .set(DISMISSED)
        .where(eq(events.caseId, await caseOf(db, allDismissed)));
      const keptCase = await caseOf(db, keptOne);
      await insertDetectedEvent(db, { playerId, overrides: { caseId: keptCase, ...DISMISSED } });
      const awaiting = { category: null, hasCategoryChange: false };

      const due = await dueOf(db);

      expect(due).toStrictEqual([
        firstFinal(fresh),
        { ...firstFinal(afterIndicative), hasResult: true },
        { ...firstFinal(indicative), ...awaiting, result: 'indicative' },
        { ...firstFinal(allDismissed), result: null },
        firstFinal(keptOne),
      ]);
    });

    it('[CA-SUI-10] [SUI-22] gives each case its category in the direction of its frozen forecast', async () => {
      const { db, tracked } = await world();
      const decrease = { ...FROZEN, forecastDirection: 'decrease' } as const;
      const provisional = { baselineStatus: 'provisional', gapStatus: 'provisional' } as const;
      const downwardConfirmed = await tracked({ normalizedGap: -0.4 }, decrease);
      const downwardNeutral = await tracked({ normalizedGap: 0.1 }, decrease);
      const upwardRefuted = await tracked({ normalizedGap: -0.3 });
      const upwardProvisional = await tracked({ ...provisional, normalizedGap: 0.3 });

      const due = await dueOf(db);

      expect(due.map(({ id, category }) => [id, category])).toStrictEqual([
        [downwardConfirmed, 'confirmed'],
        [downwardNeutral, 'neutral'],
        [upwardRefuted, 'refuted'],
        [upwardProvisional, 'confirmed'],
      ]);
    });

    it('[ALE-26] [CL-SUI-22] closes the open sheets of the cases that left awaiting their game, their events dismissed or not', async () => {
      const { db, playerId, tracked } = await world();
      // Each case below has its category and its final result already.
      const settled = { ...FROZEN, category: 'confirmed' } as const;
      const done = async () => {
        const id = await tracked({}, settled);
        await insertTrackedGameResult(db, { trackedCaseId: id });
        await insertCategoryChange(db, {
          trackedCaseId: id,
          overrides: { category: 'confirmed', normalizedGap: 0.5, gapStatus: 'final' },
        });
        return id;
      };
      const open = await done();
      // A later section on the first sheet, so that no section written after it has the
      // identifier of its own sheet: a section's sheet is never read as the section.
      await onSheet(db, { playerId, id: open, later: true });
      const dismissed = await done();
      await db
        .update(events)
        .set(DISMISSED)
        .where(eq(events.caseId, await caseOf(db, dismissed)));
      await onSheet(db, { playerId, id: dismissed });
      await onSheet(db, { playerId, id: await done(), status: 'closed' });
      await done();
      const pending = {
        statusReason: 'statistics_pending',
        normalizedGap: null,
        gapStatus: null,
      } as const;
      const awaiting = await tracked({ ...AT_BASELINE_BUILDING, ...pending });
      await onSheet(db, { playerId, id: awaiting });
      const sheetsOnly = { ...change(open, 'confirmed'), hasCategoryChange: false };

      const due = await dueOf(db);

      expect(due).toStrictEqual([
        { ...sheetsOnly, hasSheetsToClose: true },
        { ...sheetsOnly, id: dismissed, hasSheetsToClose: true },
      ]);
    });

    it('[SUI-19] [CL-TEL-21] marks the case of a calendar-derived type', async () => {
      const { db, playerId, tracked } = await world();
      const detected = await tracked();
      const [game] = await db.select({ id: games.id }).from(games).limit(1);
      const derivedGameId = required(game).id;
      const calendar = await insertCalendarCase(db, { playerId, derivedGameId, createdAt: T });
      const measured = { ...MEASURED, measuredGameId: derivedGameId };
      await db.update(cases).set(measured).where(eq(cases.id, calendar.case.id));
      const { id } = await insertTrackedCase(db, { caseId: calendar.case.id, overrides: FROZEN });

      const due = await dueOf(db);

      expect(due).toStrictEqual([
        firstFinal(detected),
        { ...firstFinal(id), isCalendarType: true },
      ]);
    });
  },
);
