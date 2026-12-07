import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { get, requestsOfPlayer } from '@/lib/backtests';
import { noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { plannedEnds } from './planned-ends';

import type { PlayerRequest, RequestDetail } from '@/lib/backtests';

vi.mock(import('@/lib/backtests'), () => ({ get: vi.fn(), requestsOfPlayer: vi.fn() }));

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
