import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { get } from '@/lib/backtests';
import {
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  playerIndicators,
  typeSheetVersions,
} from '@/lib/db';
import { getParams } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { replacementScope } from './duplicates';
import { scopedChecks } from './preview-scope';
import { readAndTie } from './preview-tie';

import type { Scoped } from './preview-scope';
import type { SplitChoice } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const MERGED_AT = Date.UTC(2026, 10, 10, 9);
const B = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
// The two types that the dispute type is split into, in the order of the taxonomy.
const AT_PRACTICE = 'dispute-at-practice';
const ON_COURT = 'dispute-on-court';
// The period that the request asks and the results declare covered.
const PERIOD_START = '2020-10-01';
const PERIOD_END = '2021-06-30';
const SAVED_DAY = '2020-12-01';
// His first NBA game, after the days of the result's events, and a day after it.
const FIRST_NBA_GAME_ON = '2020-12-15';
const AFTER_FIRST_GAME = '2021-01-05';
// A declared period inside the requested one, after that day, and a day after its end.
const NARROW_DECLARED = { start: '2021-02-01', end: '2021-03-31' };
const AFTER_DECLARED_END = '2021-05-03';
// A day after the end of the requested period.
const AFTER_REQUESTED_END = '2021-07-05';
// The periods of a request whose types have periods of their own, both after his first NBA
// game: the dispute type's starts and ends first, and together they cover the overall one.
const STORM_PERIOD = { start: '2021-02-01', end: '2021-06-30' };
const DISPUTE_PERIOD = { start: '2021-01-10', end: '2021-04-30' };
const OVERALL_PERIOD = { start: DISPUTE_PERIOD.start, end: STORM_PERIOD.end };
// The days of the result's events, a week apart.
const DAYS = ['2020-11-02', '2020-11-09', '2020-11-16', '2020-11-23', '2020-11-30', '2020-12-07'];
// The default of `imports.maxPastedTextMegabytes`.
const MAX_MEGABYTES = 2;
// The parameters set by the owner, each other than its default, and a domain he disallows.
const MAX_DESCRIPTION = 80;
const MAX_SOURCES = 2;
const LEAD_DAYS = 3;
const BLOCKED = 'blocked.example.org';
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const INJURY_RETURN = 'injury_return';
const GAME_STAKES = 'game_stakes';
const UNVERIFIED_LEADS = 'unverified_leads';

type Source = Readonly<{ on: string; host?: string }>;
type Fact = Readonly<{
  on: string;
  typeId?: string;
  description?: string;
  sources?: readonly Source[];
}>;

// The description of an event that the test does not set.
const STORY = 'The press covers the player for two days.';

/** What a result declares covered: both requested types over the requested period by default. */
type Covered = Readonly<{
  types?: readonly string[];
  period?: Readonly<{ start: string; end: string }>;
}>;

/** A research result of format 1.0 for the request `reference` of B, a source published on each fact's day by default. */
function resultText(reference: string, facts: readonly Fact[], covered: Covered = {}): string {
  const { types = [MEDIA_STORM, DISPUTE], period = { start: PERIOD_START, end: PERIOD_END } } =
    covered;
  return JSON.stringify({
    format: 'egoscope-backtest',
    [FORMAT_VERSION]: '1.0',
    [REQUEST_REFERENCE]: reference,
    player: { id: B, name: undefined },
    [COVERED_TYPES]: types,
    [COVERED_PERIOD]: period,
    events: facts.map(({ on, typeId = MEDIA_STORM, description = STORY, sources }, at) => ({
      [EVENT_TYPE]: typeId,
      [PUBLIC_DATE]: on,
      description,
      sources: (sources ?? [{ on }]).map((source, index) => ({
        url: `https://${source.host ?? 'news.example.com'}/${String(at)}/${String(index)}`,
        outlet: 'Courtside Daily',
        title: 'A day of wide coverage',
        [PUBLICATION_DATE]: source.on,
      })),
      context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
      confidence: 'high',
    })),
    [UNVERIFIED_LEADS]: [],
    limitations: [],
  });
}

const day = (index: number): string => DAYS[index] ?? '';

describe('the scope of a pasted research result', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let requestId: number;
  let reference: string;
  let importId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    await insertPlayer(db, { source: 'p04' });
    const earlier = await insertRequest(db, { playerId: B });
    ({ id: importId } = await insertImport(db, { request: earlier }));
    const request = await insertRequest(db, {
      playerId: B,
      types: [
        { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END },
        { eventTypeId: DISPUTE, startOn: PERIOD_START, endOn: PERIOD_END },
      ],
    });
    ({ id: requestId, reference } = request);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The checks and the coverage of a text pasted from the request, read and tied first. */
  async function scoped(text: string, splitChoices: readonly SplitChoice[] = []): Promise<Scoped> {
    const request = await get(db, requestId, START);
    if (request === null) {
      throw new Error('The request is stored.');
    }
    const tied = await readAndTie(db, request, { text, maxMegabytes: MAX_MEGABYTES });
    if (!tied.ok) {
      throw new Error(`The result is refused: ${JSON.stringify(tied.error)}`);
    }
    const params = await getParams(db);
    return scopedChecks({ db, request, at: START, params }, tied.value.result, splitChoices);
  }

  /** Stores his first NBA game, on FIRST_NBA_GAME_ON. */
  async function storeFirstNbaGame(): Promise<void> {
    const leagueGames = await insertLeagueSeason(db, '2024-25');
    const [gameId] = leagueGames.values();
    await db.insert(playerIndicators).values({
      playerId: B,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: FIRST_NBA_GAME_ON,
      computedAt: new Date(START),
    });
  }

  /** Withdraws the dispute type at MERGED_AT with its dated status change, merged into `survivor` when given. */
  async function withdrawDispute(survivor?: string): Promise<void> {
    await db
      .update(eventTypes)
      .set(
        survivor === undefined
          ? {
              status: 'withdrawn',
              withdrawalReasonKind: 'entered',
              withdrawalReason: 'No longer followed.',
            }
          : {
              status: 'withdrawn',
              withdrawalReasonKind: 'merged_into',
              mergedIntoTypeId: survivor,
            },
      )
      .where(eq(eventTypes.id, DISPUTE));
    await db.insert(eventTypeStatusChanges).values({
      eventTypeId: DISPUTE,
      changedAt: new Date(MERGED_AT),
      fromStatus: 'validated',
      toStatus: 'withdrawn',
    });
  }

  it('[CA-TAX-15] [CL-IMP-21] attaches an event of a type merged since the request to the surviving type, and flags it', async () => {
    await withdrawDispute(MEDIA_STORM);
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      createdAt: new Date(MERGED_AT),
      kind: 'merge',
      mergeCoversUnion: true,
      content: {},
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: 2 })
      .where(eq(eventTypes.id, MEDIA_STORM));

    const { checks, coverage } = await scoped(
      resultText(reference, [{ on: day(0), typeId: DISPUTE }]),
    );

    expect(checks).toMatchObject([
      {
        position: 1,
        outcome: 'added_with_warning',
        warnings: [{ kind: 'attached_to_surviving_type', typeId: MEDIA_STORM }],
        event: { type: { kind: 'type', typeId: MEDIA_STORM, sheetVersion: 2, toRequalify: false } },
      },
    ]);
    // Only a type withdrawn outside any merge leaves the coverage (CA-TAX-16).
    expect(coverage.retainedPeriods.map(({ eventTypeId }) => eventTypeId)).toStrictEqual([
      MEDIA_STORM,
      DISPUTE,
    ]);
  });

  it('[CA-TAX-16] [IMP-11] ignores an event of a type withdrawn outside any merge, and leaves the type out of the coverage, without a warning, and its saved events out of a replacement', async () => {
    for (const eventTypeId of [MEDIA_STORM, DISPUTE]) {
      await insertHistoricalEvent(db, {
        playerId: B,
        originImportId: importId,
        overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: SAVED_DAY },
      });
    }
    await withdrawDispute();

    const { checks, coverage } = await scoped(
      resultText(reference, [{ on: day(0) }, { on: day(1), typeId: DISPUTE }]),
    );

    expect(checks[1]).toStrictEqual({
      position: 2,
      outcome: 'ignored',
      reason: 'type_not_validated',
    });
    expect(coverage.retainedPeriods.map(({ eventTypeId }) => eventTypeId)).toStrictEqual([
      MEDIA_STORM,
    ]);
    expect(coverage.resultWarnings).toStrictEqual([]);
    expect(coverage.coverageGaps).toStrictEqual([]);
    expect(await replacementScope(db, B, coverage.retainedPeriods)).toMatchObject({
      deletedCount: 1,
      correctedCount: 0,
    });
  });

  it('[IMP-11] [CL-IMP-21] ignores an event of a validated type that the request does not hold, judged against the whole taxonomy', async () => {
    const { checks } = await scoped(resultText(reference, [{ on: day(0), typeId: RUMOR }]));

    expect(checks).toStrictEqual([
      { position: 1, outcome: 'ignored', reason: 'type_not_requested' },
    ]);
  });

  it('[IMP-10] [IMP-11] neither checks nor retains a type that a reduction took out of the request', async () => {
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(eq(backtestRequestTypes.eventTypeId, DISPUTE));

    const { checks, coverage } = await scoped(
      resultText(reference, [{ on: day(0) }, { on: day(1), typeId: DISPUTE }]),
    );

    expect(checks.map(({ outcome }) => outcome)).toStrictEqual(['added', 'ignored']);
    expect(checks[1]).toStrictEqual({
      position: 2,
      outcome: 'ignored',
      reason: 'type_not_requested',
    });
    expect(coverage.retainedPeriods.map(({ eventTypeId }) => eventTypeId)).toStrictEqual([
      MEDIA_STORM,
    ]);
  });

  it('[IMP-10] warns of a declared type that a reduction took out of the request and that was withdrawn since', async () => {
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(eq(backtestRequestTypes.eventTypeId, DISPUTE));
    await withdrawDispute();

    const { coverage } = await scoped(resultText(reference, []));

    expect(coverage).toStrictEqual({
      retainedPeriods: [{ eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END }],
      coverageGaps: [],
      resultWarnings: [{ kind: 'declared_type_not_requested', detail: [DISPUTE] }],
    });
  });

  it("[CL-IMP-09] [IMP-12] [IMP-10] starts a period asked from his first NBA game on that game's date", async () => {
    await storeFirstNbaGame();
    await db
      .update(backtestRequestTypes)
      .set({ periodStartOn: null })
      .where(eq(backtestRequestTypes.backtestRequestId, requestId));

    const { checks, coverage } = await scoped(
      resultText(reference, [...DAYS.slice(0, 5).map((on) => ({ on })), { on: AFTER_FIRST_GAME }], {
        types: [MEDIA_STORM],
      }),
    );

    expect(checks.map((check) => ('reason' in check ? check.reason : check.outcome))).toStrictEqual(
      [...DAYS.slice(0, 5).map(() => 'outside_requested_period'), 'added'],
    );
    expect(coverage.retainedPeriods).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: FIRST_NBA_GAME_ON, endOn: PERIOD_END },
    ]);
  });

  it('[CL-IMP-09] [IMP-12] [IMP-10] starts a period asked from his first NBA game on the declared start while that game is unknown', async () => {
    await db
      .update(backtestRequestTypes)
      .set({ periodStartOn: null })
      .where(eq(backtestRequestTypes.backtestRequestId, requestId));

    const { checks, coverage } = await scoped(
      resultText(
        reference,
        DAYS.map((on) => ({ on })),
        { types: [MEDIA_STORM] },
      ),
    );

    expect(checks.map(({ outcome }) => outcome)).toStrictEqual(DAYS.map(() => 'added'));
    expect(coverage).toMatchObject({
      retainedPeriods: [{ eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END }],
      coverageGaps: [{ eventTypeId: DISPUTE, startOn: undefined, endOn: PERIOD_END }],
    });
  });

  it('[IMP-12] [CL-IMP-09] keeps an event of the requested period after his first NBA game and outside a narrower declared period, with its warning, refuses one of an unknown type there, and ignores one after the requested period', async () => {
    await storeFirstNbaGame();
    const facts = [
      { on: AFTER_FIRST_GAME },
      { on: AFTER_FIRST_GAME, typeId: 'unknown-type' },
      { on: AFTER_DECLARED_END },
      { on: AFTER_REQUESTED_END },
    ];

    const { checks, coverage } = await scoped(
      resultText(reference, facts, { period: NARROW_DECLARED }),
    );

    expect(checks).toMatchObject([
      {
        position: 1,
        outcome: 'added_with_warning',
        warnings: [{ kind: 'outside_declared_period' }],
      },
      { position: 2, outcome: 'refused', refusals: [{ reason: 'type_unknown' }] },
      {
        position: 3,
        outcome: 'added_with_warning',
        warnings: [{ kind: 'outside_declared_period' }],
      },
      { position: 4, outcome: 'ignored', reason: 'outside_requested_period' },
    ]);
    const narrow = { startOn: NARROW_DECLARED.start, endOn: NARROW_DECLARED.end };
    expect(coverage.retainedPeriods).toStrictEqual([
      { eventTypeId: MEDIA_STORM, ...narrow },
      { eventTypeId: DISPUTE, ...narrow },
    ]);
  });

  it('[IMP-12] [IMP-10] [CL-IMP-09] judges each event and retains each type over the period of its own type, after his first NBA game and inside the period of another type', async () => {
    await storeFirstNbaGame();
    for (const [typeId, { start, end }] of [
      [MEDIA_STORM, STORM_PERIOD],
      [DISPUTE, DISPUTE_PERIOD],
    ] as const) {
      await db
        .update(backtestRequestTypes)
        .set({ periodStartOn: start, periodEndOn: end })
        .where(
          and(
            eq(backtestRequestTypes.backtestRequestId, requestId),
            eq(backtestRequestTypes.eventTypeId, typeId),
          ),
        );
    }
    const facts = [
      { on: '2021-01-20' },
      { on: '2021-01-21', typeId: DISPUTE },
      { on: '2021-01-05', typeId: DISPUTE },
      { on: '2021-05-05' },
      { on: '2021-05-06', typeId: DISPUTE },
      { on: AFTER_REQUESTED_END },
    ];

    const { checks, coverage } = await scoped(
      resultText(reference, facts, { period: OVERALL_PERIOD }),
    );

    const outside = 'outside_requested_period';
    expect(checks.map((check) => ('reason' in check ? check.reason : check.outcome))).toStrictEqual(
      [outside, 'added', outside, 'added', outside, outside],
    );
    expect(coverage).toStrictEqual({
      retainedPeriods: [
        { eventTypeId: MEDIA_STORM, startOn: STORM_PERIOD.start, endOn: STORM_PERIOD.end },
        { eventTypeId: DISPUTE, startOn: DISPUTE_PERIOD.start, endOn: DISPUTE_PERIOD.end },
      ],
      coverageGaps: [],
      resultWarnings: [],
    });
  });

  it('[IMP-11] warns of an event of a requested type that the result does not declare covered', async () => {
    const { checks } = await scoped(
      resultText(reference, [{ on: day(0) }, { on: day(1), typeId: DISPUTE }], {
        types: [MEDIA_STORM],
      }),
    );

    expect(checks).toMatchObject([
      { position: 1, outcome: 'added', warnings: [] },
      {
        position: 2,
        outcome: 'added_with_warning',
        warnings: [{ kind: 'type_not_declared_covered' }],
      },
    ]);
  });

  it('[IMP-30] [CL-IMP-21] records an event under the sheet version of the request, a later version of its type being in force', async () => {
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      createdAt: new Date(START),
      kind: 'substantive_change',
      substantiveScope: 'broadens',
      content: {},
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: 2 })
      .where(eq(eventTypes.id, MEDIA_STORM));

    const { checks } = await scoped(resultText(reference, [{ on: day(0) }]));

    expect(checks).toMatchObject([
      {
        outcome: 'added',
        event: { type: { kind: 'type', typeId: MEDIA_STORM, sheetVersion: 1, toRequalify: false } },
      },
    ]);
  });

  it('[IMP-11] [TAX-30] gives an event of a split type the resulting type that the owner chose, with its version in force, and has another wait for its choice', async () => {
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, DISPUTE));
    await insertEventType(db, {
      id: AT_PRACTICE,
      name: 'Dispute at practice',
      splitFromTypeId: DISPUTE,
    });
    await insertEventType(db, {
      id: ON_COURT,
      name: 'Dispute on court',
      splitFromTypeId: DISPUTE,
      currentVersionNumber: 2,
    });
    const text = resultText(reference, [
      { on: day(0), typeId: DISPUTE },
      { on: day(1), typeId: DISPUTE },
    ]);

    const { checks } = await scoped(text, [{ position: 1, choice: { typeId: ON_COURT } }]);

    expect(checks).toMatchObject([
      {
        position: 1,
        outcome: 'added',
        event: { type: { kind: 'type', typeId: ON_COURT, sheetVersion: 2, toRequalify: false } },
      },
      {
        position: 2,
        outcome: 'added',
        event: {
          type: {
            kind: 'split_choice',
            splitTypeId: DISPUTE,
            resultingTypeIds: [AT_PRACTICE, ON_COURT],
          },
        },
      },
    ]);
  });

  it('[IMP-13] [IMP-14] [IMP-17] checks the events with the parameters in force, the disallowed domains and the instant of the check', async () => {
    await setOwnerParam(db, 'events.maxDescriptionLength', MAX_DESCRIPTION);
    await setOwnerParam(db, 'backtests.maxSourcesPerEvent', MAX_SOURCES);
    await setOwnerParam(db, 'imports.maxSourceLeadDays', LEAD_DAYS);
    await setOwnerParam(db, 'imports.disallowedSourceDomains', [BLOCKED]);
    const text = resultText(reference, [
      { on: day(0), description: 'x'.repeat(MAX_DESCRIPTION + 1) },
      { on: day(1), sources: [{ on: day(1) }, { on: day(1) }, { on: day(1) }] },
      { on: day(2), sources: [{ on: '2020-11-14' }] },
      { on: day(3), sources: [{ on: '2020-11-19' }] },
      { on: day(4), sources: [{ on: day(4), host: BLOCKED }, { on: day(4) }] },
      { on: day(5), sources: [{ on: day(5) }, { on: '2026-12-02' }] },
    ]);

    const { checks } = await scoped(text);

    expect(checks).toMatchObject([
      {
        outcome: 'refused',
        refusals: [
          {
            reason: 'description_too_long',
            length: MAX_DESCRIPTION + 1,
            maxLength: MAX_DESCRIPTION,
          },
        ],
      },
      { outcome: 'added', event: { sources: [{ position: 1 }, { position: 2 }] } },
      { outcome: 'added' },
      {
        outcome: 'refused',
        refusals: [{ reason: 'source_before_public_date', sourcePosition: 1 }],
      },
      {
        outcome: 'added_with_warning',
        warnings: [{ kind: 'source_dropped', position: 1, cause: 'disallowed_domain' }],
      },
      {
        outcome: 'added_with_warning',
        warnings: [{ kind: 'source_dropped', position: 2, cause: 'publication_date_in_future' }],
      },
    ]);
  });
});
