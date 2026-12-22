import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { coverageWarning, plannedEnds } from './coverage-warnings';
import { requestsOfPlayer } from './queries';
import { get } from './request-detail';

import type { TypeCoverageEntry } from './coverage';
import type { PlayerRequest } from './queries';
import type { RequestDetail } from './request-detail';

vi.mock(import('./queries'), () => ({ requestsOfPlayer: vi.fn() }));
vi.mock(import('./request-detail'), () => ({ get: vi.fn() }));

// The connection that the reads go through, which no query reaches since they are mocked.
const { db: DB } = noQueryDatabase();
const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
// The instant of the read, Friday 20 November 2026 at 10:00 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 9));
const CREATED_AT = toEpochMs(Date.UTC(2024, 9, 1, 8));

/** A planned type of a request: the type, the last day of its period and whether its prompt still asks for it. */
type Planned = readonly [eventTypeId: string, periodEndOn: string, isRequested: boolean];

/** What a request is: its identifier, its status and its creation day. */
type RequestKey = Readonly<{ id: number; status: RequestDetail['status']; createdOn: string }>;

/** A request of the player with its planned types. */
function requestOf(
  { id, status, createdOn }: RequestKey,
  planned: readonly Planned[],
): RequestDetail {
  return {
    id,
    reference: `BT-${String(id)}`,
    player: { id: PLAYER_ID, displayName: 'Darnell Quayle' },
    kind: 'initial',
    trigger: 'manual_action',
    origin: 'manual',
    status,
    createdAt: CREATED_AT,
    rank: null,
    deadline: { kind: 'player_not_found' },
    nextGame: null,
    lastCopiedAt: null,
    isCopiedTextStale: false,
    triggerEventTypeId: null,
    triggerImportId: null,
    createdOn,
    importedAt: status === 'imported' ? AT : null,
    cancellation: null,
    types: planned.map(([eventTypeId, periodEndOn, isRequested]) => ({
      eventTypeId,
      name: eventTypeId,
      isRequested,
      sheetVersionNumber: 1,
      currentVersionNumber: 1,
      isSheetOutdated: false,
      periodStartOn: null,
      periodEndOn,
    })),
    period: null,
    prompt: { text: '', producedAt: CREATED_AT },
    rowVersion: 1,
  };
}

/** A request as the list of the player's requests gives it. */
const listedOf = (request: RequestDetail): PlayerRequest => ({
  id: request.id,
  reference: request.reference,
  kind: request.kind,
  trigger: request.trigger,
  origin: request.origin,
  status: request.status,
  createdAt: request.createdAt,
});

/**
 * The planned ends of the player whose requests are `requests`, newest first, read at `AT`,
 * `get` giving the detail of each; the requests of `vanished` are listed but no longer found.
 */
async function endsOf(requests: readonly RequestDetail[], vanished: readonly RequestDetail[] = []) {
  onTestFinished(installFakeClock(fixedClock(AT)));
  vi.mocked(requestsOfPlayer).mockResolvedValue(
    [...requests, ...vanished].map((one) => listedOf(one)),
  );
  const details = new Map(requests.map((request) => [request.id, Promise.resolve(request)]));
  const none = Promise.resolve(null);
  vi.mocked(get).mockImplementation(async (_db, id) => details.get(id) ?? none);
  return [...(await plannedEnds(DB, PLAYER_ID))];
}

// The import that covered the types, Wednesday 18 November 2026.
const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 23, 30));

/** A covered period of an import, both days included. */
function periodOf(startOn: string, endOn: string) {
  return {
    startOn: toIsoDate(startOn),
    endOn: toIsoDate(endOn),
    sheetVersionNumber: 1,
    origin: 'import',
    importId: 1,
    recordedAt: IMPORTED_AT,
  } satisfies TypeCoverageEntry['coveredPeriods'][number];
}

/** The player's coverage of a research type, complete up to 18 November 2026 unless told otherwise. */
function coveredOf(more: Partial<TypeCoverageEntry> = {}): TypeCoverageEntry {
  return {
    eventTypeId: 'trade-rumor',
    name: 'Trade rumor',
    coveredPeriods: [periodOf('2019-10-23', '2022-06-30'), periodOf('2022-07-01', '2026-11-18')],
    isIncluded: true,
    isCoveredUnderEarlierVersion: false,
    firstUncoveredOn: toIsoDate('2026-11-19'),
    ...more,
  };
}

const NOT_COVERED = coveredOf({ coveredPeriods: [], isIncluded: false, firstUncoveredOn: null });

describe('coverageWarning', () => {
  it('[SEN-46] [TAX-24] warns of a type not covered by the backtest and of an incomplete coverage, never of a complete one', () => {
    const hole = [periodOf('2019-10-23', '2021-06-30'), periodOf('2022-07-01', '2026-11-18')];
    // Its last day was researched under a sheet version older than the broadening.
    const late = [periodOf('2019-10-23', '2026-11-17'), periodOf('2026-11-18', '2026-11-18')];
    const entries = [
      coveredOf(),
      coveredOf({ coveredPeriods: hole, firstUncoveredOn: toIsoDate('2021-07-01') }),
      coveredOf({ isCoveredUnderEarlierVersion: true, firstUncoveredOn: null }),
      coveredOf({ coveredPeriods: late, firstUncoveredOn: toIsoDate('2026-11-18') }),
      coveredOf({ firstUncoveredOn: null }),
      NOT_COVERED,
    ];

    expect(entries.map((entry) => coverageWarning(entry, undefined))).toStrictEqual([
      null,
      'incomplete_profile',
      'incomplete_profile',
      'incomplete_profile',
      null,
      'type_not_covered',
    ]);
  });

  it('[SEN-46] [BKT-06] warns of an incomplete profile when the coverage stops before the last day that an import planned: a cut answer, a type left out', () => {
    // The answer to the request of 11 November 2026 stopped at the end of the 2024-25 season (H-BKT-12).
    const cut = coveredOf({
      coveredPeriods: [periodOf('2019-10-23', '2025-06-30')],
      firstUncoveredOn: toIsoDate('2025-07-01'),
    });
    // A supplement planned the type from 2022-07-01 to 11 November 2026, and its import left it out.
    const leftOut = coveredOf({
      coveredPeriods: [periodOf('2019-10-23', '2022-06-30')],
      firstUncoveredOn: toIsoDate('2022-07-01'),
    });

    expect([
      coverageWarning(cut, '2026-11-11'),
      coverageWarning(leftOut, '2026-11-11'),
      coverageWarning(cut, '2025-07-01'),
      // Planned up to the last day it covers, or planned by no import: complete.
      coverageWarning(cut, '2025-06-30'),
      coverageWarning(cut, undefined),
      // Complete up to the planned end: the days gone by since are no gap (BKT-09).
      coverageWarning(coveredOf(), '2026-11-18'),
      // A type that no import covered is not covered, whatever was planned.
      coverageWarning(NOT_COVERED, '2026-11-11'),
    ]).toStrictEqual([
      'incomplete_profile',
      'incomplete_profile',
      'incomplete_profile',
      null,
      null,
      null,
      'type_not_covered',
    ]);
  });

  it('[CL-JOU-23] [CL-SEN-03] never warns of a type that the coverage never lists, a calendar-derived one, whatever was planned', () => {
    expect([
      coverageWarning(undefined, undefined),
      coverageWarning(undefined, '2026-11-11'),
    ]).toStrictEqual([null, null]);
  });
});

describe('plannedEnds', () => {
  it('[BKT-06] [CL-BKT-07] gives each type of the imported requests the last day they planned it to, the latest of several, a reduced type too', async () => {
    const ends = await endsOf([
      // A reduction took the contract year out of its prompt (CL-BKT-07).
      requestOf({ id: 12, status: 'imported', createdOn: '2026-11-11' }, [
        ['trade-rumor', '2026-11-11', true],
        ['contract-year', '2026-11-11', false],
      ]),
      // An earlier request, updated on 1 June 2026.
      requestOf({ id: 11, status: 'imported', createdOn: '2024-10-01' }, [
        ['trade-rumor', '2024-10-01', true],
        ['fan-vote', '2026-06-01', true],
      ]),
    ]);

    expect(ends).toStrictEqual([
      ['trade-rumor', '2026-11-11'],
      ['contract-year', '2026-11-11'],
      ['fan-vote', '2026-06-01'],
    ]);
    expect(vi.mocked(get).mock.calls).toStrictEqual([
      [DB, 12, AT],
      [DB, 11, AT],
    ]);
  });

  it('[BKT-06] [BKT-15] counts a period that a reduction brought back to a season end up to the creation day of its request', async () => {
    const ends = await endsOf([
      requestOf({ id: 12, status: 'imported', createdOn: '2026-11-11' }, [
        ['trade-rumor', '2025-06-30', true],
      ]),
      requestOf({ id: 11, status: 'imported', createdOn: '2024-10-01' }, [
        ['trade-rumor', '2024-10-01', true],
      ]),
    ]);

    expect(ends).toStrictEqual([['trade-rumor', '2026-11-11']]);
  });

  it('[BKT-06] takes nothing from a request to do, a request canceled without an import, or one no longer found', async () => {
    const ends = await endsOf(
      [
        requestOf({ id: 14, status: 'to_do', createdOn: '2026-11-20' }, [
          ['trade-rumor', '2026-11-20', true],
        ]),
        requestOf({ id: 13, status: 'canceled', createdOn: '2026-11-19' }, [
          ['fan-vote', '2026-11-19', true],
        ]),
        requestOf({ id: 12, status: 'imported', createdOn: '2026-11-18' }, [
          ['trade-rumor', '2026-11-18', true],
        ]),
      ],
      [requestOf({ id: 15, status: 'imported', createdOn: '2026-11-19' }, [])],
    );

    expect(ends).toStrictEqual([['trade-rumor', '2026-11-18']]);
  });
});
