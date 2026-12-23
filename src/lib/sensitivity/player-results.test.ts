import { and, asc, eq, gt } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  cases,
  createTestDatabase,
  events,
  eventSources,
  games,
  seasons,
  sensitivityProfiles,
} from '@/lib/db';
import { firstCoveredSeason } from '@/lib/games';
import { evaluatePlayer } from '@/lib/stats-engine';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import {
  addDays,
  endOfDayPacific,
  fixedClock,
  installFakeClock,
  now,
  toEpochMs,
  toIsoDate,
} from '@/lib/time';

import { processRecalculationJobs, requestFullRecalculation } from './full-recalculation';
import { buildPlayerInput } from './inputs';
import { playerResultsOf } from './player-results';
import { requestRecalculation } from './recalculate';

import type { Database } from '@/lib/db';
import type { PlayerEvaluation } from '@/lib/stats-engine';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { FixedClock, IsoDate } from '@/lib/time';

// Every call to the statistics source goes to the shared fake.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// 1 July 2025 at noon UTC, after the season of the cases: the clock of every job.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
const HOUR_MS = 3_600_000;
// A time zone offset of US Eastern in winter, which a timed source keeps (CL-IMP-09).
const EASTERN_OFFSET_MINUTES = -300;
const SEASON = '2024-25';
const PERIOD = [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2025-06-02' }];

/** A game he played: its id, its scheduled start K and its US date U. */
type Played = Readonly<{ id: number; tipOff: Date; dayOn: IsoDate }>;

/** A source as the test places it: its publication date, and its instant when timed. */
type Placed = Readonly<{ publicationDateOn: IsoDate; publicationAt: Date | null }>;

/** What a test reads: its database and clock, the player, his first two games played and his import. */
type World = Readonly<{
  db: Database;
  clock: FixedClock;
  playerId: string;
  g: Played;
  next: Played;
  importId: number;
}>;

/** His games of the season that he played, minutes on the court, in order. */
async function playedOf(db: Database, playerId: string): Promise<readonly Played[]> {
  const rows = await db
    .select({ id: games.id, tipOff: games.scheduledStartAt, dayOn: games.gameDayOn })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(
      and(eq(boxScores.playerId, playerId), eq(games.season, SEASON), gt(boxScores.minutes, 0)),
    )
    .orderBy(asc(games.scheduledStartAt));
  return rows.map((row) => ({ ...row, dayOn: toIsoDate(row.dayOn) }));
}

/**
 * The media storm and the season stored in `db`, and the invented player p01 followed with
 * his lines of the season and an import of his storms.
 */
async function worldIn(db: Database, clock: FixedClock): Promise<World> {
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  const player = await insertPlayer(db, { source: 'p01' });
  await insertBoxScores(db, { playerId: player.id, source: 'p01', season: SEASON });
  const request = await insertRequest(db, { playerId: player.id, types: PERIOD });
  const imported = await insertImport(db, { request, covered: PERIOD });
  const [g, next] = await playedOf(db, player.id);
  if (g === undefined || next === undefined) {
    throw new Error('p01 plays two games of the season');
  }
  return { db, clock, playerId: player.id, g, next, importId: imported.id };
}

/** A database of its own at the clock T, its world stored. */
async function world(): Promise<World> {
  const clock = fixedClock(T);
  onTestFinished(installFakeClock(clock));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return worldIn(created.db, clock);
}

/** A date-only source dated `days` after U, and a source of day U timed `hours` after K. */
const datedFromU = ({ g }: World, days: number): Placed => ({
  publicationDateOn: addDays(g.dayOn, days),
  publicationAt: null,
});
const timedFromK = ({ g }: World, hours: number): Placed => ({
  publicationDateOn: g.dayOn,
  publicationAt: new Date(g.tipOff.getTime() + hours * HOUR_MS),
});

/**
 * A media storm of the import, saved to verify as an import saves it, public on U − 1 day,
 * date-only, so that G is the first game after its reference instant, with its `sources`.
 */
async function storm(setting: World, sources: readonly Placed[]): Promise<number> {
  const { db, playerId, importId, g } = setting;
  const event = await insertHistoricalEvent(db, {
    playerId,
    originImportId: importId,
    overrides: { referenceDateOn: addDays(g.dayOn, -1), precedence: 'to_verify' },
  });
  for (const [index, source] of sources.entries()) {
    const url = `https://news.example.com/media-storm-${String(index + 1)}`;
    const offset = source.publicationAt === null ? null : EASTERN_OFFSET_MINUTES;
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: {
        ...source,
        position: index + 1,
        url,
        cleanedUrl: url,
        publicationOffsetMinutes: offset,
      },
    });
  }
  return event.id;
}

const run = async (db: Database) =>
  processRecalculationJobs({ db, budget: { endsAt: toEpochMs(now() + HOUR_MS) } }, []);

/** Records a full recalculation, as the save of an import does, and runs it. */
async function recalculate(db: Database): Promise<void> {
  await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
  await run(db);
}

/** Records a recalculation of the player, as the correction of one of his events does, and runs it. */
async function recalculatePlayer({ db, playerId }: World): Promise<void> {
  const scope = { kind: 'event_or_case_change', playerIds: [playerId] } as const;
  await db.transaction(async (tx) => requestRecalculation(tx, scope, 'event_corrected_or_removed'));
  await run(db);
}

/** The event's stored precedence, and its case's status, reason, measured game and reference-instant origin. */
async function classOf(db: Database, eventId: number) {
  const [row] = await db
    .select({
      precedence: events.precedence,
      status: cases.status,
      statusReason: cases.statusReason,
      measuredGameId: cases.measuredGameId,
      referenceInstantOrigin: cases.referenceInstantOrigin,
    })
    .from(events)
    .innerJoin(cases, eq(cases.id, events.caseId))
    .where(eq(events.id, eventId));
  const { precedence, ...ofCase } = row ?? { precedence: undefined };
  return [{ precedence }, ofCase];
}

/** A case measured on `game` from a date-only reference instant. */
const measuredOn = (game: Played, referenceInstantOrigin = 'date_only') => ({
  status: 'measured',
  statusReason: null,
  measuredGameId: game.id,
  referenceInstantOrigin,
});

/** Every event's id, version and last change, in the order of their ids. */
const versionsOf = async (db: Database) =>
  db
    .select({ id: events.id, rowVersion: events.rowVersion, updatedAt: events.updatedAt })
    .from(events)
    .orderBy(asc(events.id));

/** Moves every source of the event to `placed`, as a correction does. */
async function moveSources(db: Database, eventId: number, placed: Placed): Promise<void> {
  await db.update(eventSources).set(placed).where(eq(eventSources.playerEventId, eventId));
}

describe(
  'the precedence that a recalculation writes',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[IMP-18] [CL-IMP-17] writes established for a date-only source the day before G, its case measured on G', async () => {
      const setting = await world();
      const eventId = await storm(setting, [datedFromU(setting, -1)]);

      await recalculate(setting.db);

      await expect(classOf(setting.db, eventId)).resolves.toStrictEqual([
        { precedence: 'established' },
        measuredOn(setting.g),
      ]);
    });

    it('[IMP-18] [CL-IMP-17] writes established for a source of day U an hour before the tip-off, its case measured on G', async () => {
      const setting = await world();
      const eventId = await storm(setting, [timedFromK(setting, -1)]);

      await recalculate(setting.db);

      await expect(classOf(setting.db, eventId)).resolves.toStrictEqual([
        { precedence: 'established' },
        measuredOn(setting.g),
      ]);
    });

    it('[IMP-18] [CL-IMP-17] [SEN-44] [CL-SEN-07] writes uncertain for a date-only source on U alone, its case shifted to the end of U in Pacific time and measured on his next game', async () => {
      const setting = await world();
      const eventId = await storm(setting, [datedFromU(setting, 0)]);

      await recalculate(setting.db);

      await expect(classOf(setting.db, eventId)).resolves.toStrictEqual([
        { precedence: 'uncertain' },
        measuredOn(setting.next, 'uncertain_precedence_shift'),
      ]);
      const [shifted] = await setting.db
        .select({ at: cases.referenceInstantAt })
        .from(cases)
        .where(eq(cases.playerId, setting.playerId));
      expect(shifted?.at?.getTime()).toBe(endOfDayPacific(setting.g.dayOn));
    });

    it('[CA-IMP-09] [IMP-18] [CL-IMP-17] writes not established when every source comes after the tip-off: the case not measurable, with no game, and valid in no profile', async () => {
      const setting = await world();
      const sources = [timedFromK(setting, 1), datedFromU(setting, 1)];
      const eventId = await storm(setting, sources);

      await recalculate(setting.db);

      await expect(classOf(setting.db, eventId)).resolves.toStrictEqual([
        { precedence: 'not_established' },
        {
          status: 'not_measurable',
          statusReason: 'precedence_not_established',
          measuredGameId: null,
          referenceInstantOrigin: 'date_only',
        },
      ]);
      const profiles = await setting.db
        .select({ validCount: sensitivityProfiles.validCount })
        .from(sensitivityProfiles)
        .where(eq(sensitivityProfiles.playerId, setting.playerId));
      expect([...new Set(profiles.map(({ validCount }) => validCount))]).toStrictEqual([0]);
    });

    it('[CA-IMP-10] [IMP-18] [CL-IMP-17] keeps to verify while the season of the event is not read, then classifies it once the season is read, before its case is measured', async () => {
      const setting = await world();
      const { db } = setting;
      const eventId = await storm(setting, [datedFromU(setting, -1)]);
      const ofSeason = eq(seasons.season, SEASON);
      await db.update(seasons).set({ coverageFetchedAt: null }).where(ofSeason);

      await recalculate(db);
      const unread = await classOf(db, eventId);
      await db
        .update(seasons)
        .set({ coverageFetchedAt: new Date(T) })
        .where(ofSeason);
      await recalculate(db);

      expect(unread).toStrictEqual([
        { precedence: 'to_verify' },
        {
          status: 'awaiting_game',
          statusReason: 'precedence_to_verify',
          measuredGameId: null,
          referenceInstantOrigin: 'date_only',
        },
      ]);
      await expect(classOf(db, eventId)).resolves.toStrictEqual([
        { precedence: 'established' },
        measuredOn(setting.g),
      ]);
    });

    it('[SEN-36] [IMP-18] [CL-IMP-17] moves a class back when its source moves after the game, and forth when it moves back', async () => {
      const setting = await world();
      const { db } = setting;
      const before = datedFromU(setting, -1);
      const eventId = await storm(setting, [before]);
      await recalculate(db);
      const classes = [await classOf(db, eventId)];

      await moveSources(db, eventId, datedFromU(setting, 1));
      await recalculatePlayer(setting);
      classes.push(await classOf(db, eventId));
      await moveSources(db, eventId, before);
      await recalculatePlayer(setting);
      classes.push(await classOf(db, eventId));

      expect(classes.map(([event]) => event)).toStrictEqual([
        { precedence: 'established' },
        { precedence: 'not_established' },
        { precedence: 'established' },
      ]);
    });

    it('[IMP-18] [CL-IMP-17] leaves the precedence of a detected event null, its version moved by its case link alone', async () => {
      const setting = await world();
      const { db, playerId } = setting;
      const historicalId = await storm(setting, [datedFromU(setting, -1)]);
      const detected = await insertDetectedEvent(db, { playerId });

      await recalculate(db);
      setting.clock.advance(HOUR_MS);
      await recalculate(db);

      const rows = await db
        .select({
          id: events.id,
          precedence: events.precedence,
          rowVersion: events.rowVersion,
          caseId: events.caseId,
        })
        .from(events)
        .orderBy(asc(events.id));
      expect(
        rows.map(({ caseId, ...row }) => ({ ...row, hasCase: caseId !== null })),
      ).toStrictEqual([
        { id: historicalId, precedence: 'established', rowVersion: 2, hasCase: true },
        { id: detected.id, precedence: null, rowVersion: 2, hasCase: true },
      ]);
    });

    it('[SEN-36] [IMP-18] changes no event at a second recalculation of the same data', async () => {
      const setting = await world();
      const { db, playerId } = setting;
      await storm(setting, [datedFromU(setting, -1)]);
      await storm(setting, [datedFromU(setting, 0)]);
      await insertDetectedEvent(db, { playerId });
      await recalculate(db);
      const once = await versionsOf(db);

      setting.clock.advance(HOUR_MS);
      await recalculate(db);

      await expect(versionsOf(db)).resolves.toStrictEqual(once);
      expect(once.map(({ rowVersion }) => rowVersion)).toStrictEqual([2, 2, 2]);
    });

    it('[SEN-36] [IMP-18] [CL-IMP-17] stores for every historical event the precedence of the evaluation, wherever its sources lie around K and U', async () => {
      // Before U, on U timed before K, on U untimed, on U timed after K, after U.
      const placements = [
        (setting: World) => datedFromU(setting, -1),
        (setting: World) => timedFromK(setting, -1),
        (setting: World) => datedFromU(setting, 0),
        (setting: World) => timedFromK(setting, 1),
        (setting: World) => datedFromU(setting, 1),
      ];
      const clock = fixedClock(T);
      onTestFinished(installFakeClock(clock));
      await fc.assert(
        fc.asyncProperty(
          fc.subarray(placements, { minLength: 1, maxLength: 3 }),
          async (placed) => {
            const created = await createTestDatabase();
            try {
              const setting = await worldIn(created.db, clock);
              const eventId = await storm(
                setting,
                placed.map((place) => place(setting)),
              );
              await recalculate(created.db);
              const season = firstCoveredSeason();
              const query = {
                playerId: setting.playerId,
                firstCoveredSeason: season.ok ? season.value : '',
              };
              const built = await buildPlayerInput(created.db, query);
              const expected = built.ok
                ? evaluatePlayer(built.value.input, built.value.params).precedences.get(eventId)
                : undefined;
              const [stored] = await classOf(created.db, eventId);

              expect([stored, built.ok]).toStrictEqual([{ precedence: expected }, true]);
            } finally {
              await created.close();
            }
          },
        ),
        { numRuns: 12 },
      );
    });
  },
);

describe('playerResultsOf', () => {
  it('[IMP-18] [CL-IMP-17] gives the evaluation’s own precedences with its cases and the job’s cause', () => {
    const evaluation: PlayerEvaluation = {
      cases: [],
      profiles: [],
      dismissedCases: [],
      precedences: new Map([
        [3, 'uncertain'],
        [1, 'to_verify'],
      ]),
    };

    const results = playerResultsOf('a-player', evaluation, 'new_cases');

    expect(results).toStrictEqual({
      playerId: 'a-player',
      cases: evaluation.cases,
      precedences: new Map([
        [3, 'uncertain'],
        [1, 'to_verify'],
      ]),
      cause: 'new_cases',
    });
    expect(results.precedences).toBe(evaluation.precedences);
  });
});
