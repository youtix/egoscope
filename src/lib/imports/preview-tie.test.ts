import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { get, requestsOfPlayer } from '@/lib/backtests';
import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  followedPlayers,
  playerNameVariants,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDeletedPlayerEntry,
  insertEventType,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readAndTie, tieResult } from './preview-tie';

import type { RequestDetail } from '@/lib/backtests';
import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const CANCELED_AT = new Date(Date.UTC(2026, 10, 20, 10));
// Player A, whose result is pasted into player B's request, as CA-IMP-03 says; C and D are
// the namesakes of the invented league, E a third player.
const A = leaguePlayerId('p01');
const B = leaguePlayerId('p04');
const NAMESAKE_C = leaguePlayerId('p02');
const NAMESAKE_D = leaguePlayerId('p03');
// The identifier that a deleted player had, which no stored player has any more (CA-JOU-17).
const FORMER_ID = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';
const DISPUTE = 'public-dispute';
// The default of `imports.maxPastedTextMegabytes`.
const MAX_MEGABYTES = 2;
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const UNVERIFIED_LEADS = 'unverified_leads';
const PUBLIC_DATE = 'public_date';
// The day of the event that a cut answer leaves incomplete.
const CUT_EVENT_DAY = '2020-11-09';

/** A research result of format 1.0 for the request `reference`, without any event; `events` comes last, where a cut falls. */
function resultOf(
  reference: string,
  playerId: string,
  coveredTypes: readonly string[],
): Readonly<Record<string, unknown>> {
  return {
    format: 'egoscope-backtest',
    [FORMAT_VERSION]: '1.0',
    [REQUEST_REFERENCE]: reference,
    player: { id: playerId },
    [COVERED_TYPES]: coveredTypes,
    [COVERED_PERIOD]: { start: '2020-10-01', end: '2021-06-30' },
    [UNVERIFIED_LEADS]: [],
    limitations: [],
    events: [],
  };
}

describe(
  'the tie of a result to its request and its player',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let nameOfA: string;
    let nameOfB: string;
    let requestOfA: RequestDetail;
    let requestOfB: RequestDetail;
    let olderOfB: number;

    /** The request `id` as its screen reads it. */
    async function detail(id: number): Promise<RequestDetail> {
      const read = await get(db, id, START);
      if (read === null) {
        throw new Error(`The request ${String(id)} was written.`);
      }
      return read;
    }

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(START));
      await insertEventType(db);
      ({ displayName: nameOfA } = await insertPlayer(db));
      ({ displayName: nameOfB } = await insertPlayer(db, { source: 'p04' }));
      await insertPlayer(db, { source: 'p02' });
      await insertPlayer(db, { source: 'p03' });
      const ofA = await insertRequest(db, { playerId: A });
      requestOfA = await detail(ofA.id);
      const older = await insertRequest(db, {
        playerId: B,
        overrides: { status: 'imported', importedAt: CANCELED_AT, createdOn: '2026-10-01' },
      });
      olderOfB = older.id;
      const ofB = await insertRequest(db, { playerId: B });
      requestOfB = await detail(ofB.id);
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[CA-IMP-03] [IMP-07] refuses a result whose reference and player designate the request of player A, and offers to open it', async () => {
      const tie = await tieResult(db, requestOfB, {
        reference: requestOfA.reference.toLowerCase(),
        player: { id: A, name: nameOfA },
      });

      expect(tie).toStrictEqual({
        ok: false,
        error: { kind: 'other_request', resultPlayer: nameOfA, requestPlayer: nameOfB },
        offer: { kind: 'open_request', requestId: requestOfA.id, reference: requestOfA.reference },
      });
    });

    it('[IMP-07] names by its reference another request of the same player that the result designates', async () => {
      const { reference: olderReference } = await detail(olderOfB);

      const tie = await tieResult(db, requestOfB, {
        reference: ` ${olderReference} `,
        player: { id: B, name: nameOfB },
      });

      expect(tie).toStrictEqual({
        ok: false,
        error: { kind: 'other_request', reference: olderReference },
        offer: { kind: 'open_request', requestId: olderOfB, reference: olderReference },
      });
    });

    it('[CL-IMP-32] [IMP-07] ties a result of the request and its player, a name that is none of his or of his spelling variants, a nickname included, only warning', async () => {
      await db.insert(playerNameVariants).values([
        { playerId: B, kind: 'spelling', text: 'Brann Okafor', normalizedText: 'brann okafor' },
        { playerId: B, kind: 'nickname', text: 'The Wall', normalizedText: 'the wall' },
      ]);
      const tie = async (name: string | undefined): ReturnType<typeof tieResult> =>
        tieResult(db, requestOfB, {
          reference: requestOfB.reference,
          player: { id: B.toUpperCase(), name },
        });

      expect(await tie(nameOfB.toUpperCase())).toStrictEqual({
        ok: true,
        warnings: [],
        attachment: null,
      });
      expect(await tie('BRANN OKAFOR')).toStrictEqual({ ok: true, warnings: [], attachment: null });
      expect(await tie('the wall')).toStrictEqual({
        ok: true,
        warnings: [{ kind: 'player_name_differs' }],
        attachment: null,
      });
      expect(await tie(undefined)).toStrictEqual({ ok: true, warnings: [], attachment: null });
      expect(await tie(nameOfA)).toStrictEqual({
        ok: true,
        warnings: [{ kind: 'player_name_differs' }],
        attachment: null,
      });
    });

    it('[CL-IMP-32] [IMP-07] finds the request player of a result without a known reference by his identifier, then by his name, and offers his other requests', async () => {
      const requests = await requestsOfPlayer(db, B);
      const otherRequests = requests.filter(({ id }) => id !== requestOfB.id);
      const attachment = { otherRequests, isFormerIdentifier: false };
      expect(otherRequests.map(({ id }) => id)).toStrictEqual([olderOfB]);

      expect(
        await tieResult(db, requestOfB, {
          reference: undefined,
          player: { id: B, name: undefined },
        }),
      ).toStrictEqual({
        ok: true,
        warnings: [],
        attachment,
      });
      expect(
        await tieResult(db, requestOfB, {
          reference: 'REQ-1999-0001',
          player: { id: undefined, name: nameOfB.toLowerCase() },
        }),
      ).toStrictEqual({ ok: true, warnings: [], attachment });
    });

    it('[CL-IMP-32] [IMP-07] finds a player by his name or a spelling variant without case or diacritics, never by a nickname', async () => {
      await db
        .update(followedPlayers)
        .set({ displayName: 'Zoé Marchetti-Lund', displayNameNormalized: 'zoé marchetti-lund' })
        .where(eq(followedPlayers.id, B));
      await db.insert(playerNameVariants).values([
        {
          playerId: B,
          kind: 'spelling',
          text: 'Zoé Marchetti Lünd',
          normalizedText: 'zoé marchetti lünd',
        },
        { playerId: B, kind: 'nickname', text: 'The Wall', normalizedText: 'the wall' },
      ]);
      const requests = await requestsOfPlayer(db, B);
      const otherRequests = requests.filter(({ id }) => id !== requestOfB.id);
      const byName = async (name: string): ReturnType<typeof tieResult> =>
        tieResult(db, requestOfB, { reference: undefined, player: { id: undefined, name } });
      const tied = {
        ok: true,
        warnings: [],
        attachment: { otherRequests, isFormerIdentifier: false },
      };

      expect(await byName('zoe marchetti-lund')).toStrictEqual(tied);
      expect(await byName(' ZOE MARCHETTI LUND ')).toStrictEqual(tied);
      expect(await byName('The Wall')).toStrictEqual({
        ok: false,
        error: { kind: 'player_not_found' },
        offer: null,
      });
    });

    it('[CA-JOU-17] [CL-IMP-32] [IMP-07] offers the attachment of a result of the request whose identifier is not his player, found by his name', async () => {
      await insertDeletedPlayerEntry(db, FORMER_ID);
      const requests = await requestsOfPlayer(db, B);
      const otherRequests = requests.filter(({ id }) => id !== requestOfB.id);
      const ofRequest = async (id: string | undefined): ReturnType<typeof tieResult> =>
        tieResult(db, requestOfB, {
          reference: requestOfB.reference,
          player: { id, name: nameOfB },
        });

      expect(await ofRequest(FORMER_ID)).toStrictEqual({
        ok: true,
        warnings: [],
        attachment: { otherRequests, isFormerIdentifier: true },
      });
      expect(await ofRequest('unknown-player')).toStrictEqual({
        ok: true,
        warnings: [],
        attachment: { otherRequests, isFormerIdentifier: false },
      });
      expect(await ofRequest(undefined)).toStrictEqual({
        ok: true,
        warnings: [],
        attachment: null,
      });
    });

    it('[CL-IMP-32] [IMP-07] refuses a result of another stored player, whatever his status, and offers to open his requests', async () => {
      await db
        .update(followedPlayers)
        .set({ status: 'withdrawn' })
        .where(eq(followedPlayers.id, A));

      const tie = await tieResult(db, requestOfB, {
        reference: undefined,
        player: { id: A, name: undefined },
      });

      expect(tie).toMatchObject({
        ok: false,
        error: { kind: 'other_request', resultPlayer: nameOfA, requestPlayer: nameOfB },
        offer: { kind: 'open_player_requests', playerId: A, requests: [{ id: requestOfA.id }] },
      });
    });

    it("[IMP-07] [CL-IMP-32] refuses a result that carries the request's own reference when its player is another, by his identifier or his name, or nobody", async () => {
      const ofRequest = async (
        player: Parameters<typeof tieResult>[2]['player'],
      ): ReturnType<typeof tieResult> =>
        tieResult(db, requestOfB, { reference: requestOfB.reference, player });
      const ofPlayerA = {
        ok: false,
        error: { kind: 'other_request', resultPlayer: nameOfA, requestPlayer: nameOfB },
        offer: {
          kind: 'open_player_requests',
          playerId: A,
          requests: await requestsOfPlayer(db, A),
        },
      };
      expect(ofPlayerA.offer.requests.map(({ id }) => id)).toStrictEqual([requestOfA.id]);

      expect(await ofRequest({ id: A, name: nameOfA })).toStrictEqual(ofPlayerA);
      expect(await ofRequest({ id: undefined, name: nameOfA })).toStrictEqual(ofPlayerA);
      expect(await ofRequest({ id: FORMER_ID, name: 'Nobody Known' })).toStrictEqual({
        ok: false,
        error: { kind: 'player_not_found' },
        offer: null,
      });
    });

    it('[CL-IMP-32] [IMP-07] refuses a result whose player is nobody, or whose name two players bear', async () => {
      const [namesake] = await db
        .select({ name: followedPlayers.displayName })
        .from(followedPlayers)
        .where(eq(followedPlayers.id, NAMESAKE_C));
      const refused = { ok: false, error: { kind: 'player_not_found' }, offer: null };

      expect(
        await tieResult(db, requestOfB, {
          reference: undefined,
          player: { id: FORMER_ID, name: 'Nobody Known' },
        }),
      ).toStrictEqual(refused);
      expect(
        await tieResult(db, requestOfB, {
          reference: undefined,
          player: { id: undefined, name: namesake?.name },
        }),
      ).toStrictEqual(refused);

      await db
        .update(followedPlayers)
        .set({ displayName: 'Another Name' })
        .where(eq(followedPlayers.id, NAMESAKE_D));

      expect(
        await tieResult(db, requestOfB, {
          reference: undefined,
          player: { id: undefined, name: namesake?.name },
        }),
      ).toMatchObject({
        ok: false,
        error: { kind: 'other_request' },
        offer: { playerId: NAMESAKE_C },
      });
    });

    it('[CA-JOU-17] [CL-IMP-32] never ties a result of the former identifier of a deleted player by itself, his name only offering the attachment', async () => {
      await insertDeletedPlayerEntry(db, FORMER_ID);

      const tie = await tieResult(db, requestOfB, {
        reference: undefined,
        player: { id: FORMER_ID, name: nameOfB },
      });

      expect(tie).toMatchObject({
        ok: true,
        warnings: [],
        attachment: { isFormerIdentifier: true },
      });
      expect(
        await tieResult(db, requestOfB, {
          reference: undefined,
          player: { id: FORMER_ID, name: undefined },
        }),
      ).toStrictEqual({
        ok: false,
        error: { kind: 'player_not_found' },
        offer: null,
      });
    });

    it('[IMP-09] [IMP-10] reads a result against the types that the request still asks, a reduction having taken one out', async () => {
      await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
      // The namesake has no request yet: a player has one request to do at most.
      const reduced = await insertRequest(db, {
        playerId: NAMESAKE_C,
        types: [
          { eventTypeId: MEDIA_STORM, startOn: '2020-10-01', endOn: '2021-06-30' },
          { eventTypeId: DISPUTE, startOn: '2020-10-01', endOn: '2021-06-30' },
        ],
      });
      await db
        .update(backtestRequestTypes)
        .set({ isRequested: false })
        .where(
          and(
            eq(backtestRequestTypes.backtestRequestId, reduced.id),
            eq(backtestRequestTypes.eventTypeId, MEDIA_STORM),
          ),
        );
      const request = await detail(reduced.id);
      const read = async (coveredTypes: readonly string[]): ReturnType<typeof readAndTie> =>
        readAndTie(db, request, {
          text: JSON.stringify(resultOf(request.reference, NAMESAKE_C, coveredTypes)),
          maxMegabytes: MAX_MEGABYTES,
        });

      expect(await read([MEDIA_STORM])).toMatchObject({
        ok: false,
        error: { errors: [{ kind: 'covered_types_invalid' }] },
      });
      expect(await read([DISPUTE])).toMatchObject({
        ok: true,
        value: { requestedIds: [DISPUTE], result: { coveredTypes: [DISPUTE] } },
      });
    });

    it.each([
      { refusal: 'covered_types_invalid', coveredTypes: [DISPUTE], isOfRequest: true },
      { refusal: 'other_request', coveredTypes: [MEDIA_STORM], isOfRequest: false },
    ])(
      '[IMP-04] [IMP-05] [IMP-07] gives with the refusal $refusal the warnings found on the way and what a recovered cut says',
      async ({ refusal, coveredTypes, isOfRequest }) => {
        const { reference, player } = isOfRequest ? requestOfB : requestOfA;
        const whole = JSON.stringify({
          notes: 'Not a key of the format.',
          ...resultOf(reference, player.id, coveredTypes),
          events: ['2020-11-02', CUT_EVENT_DAY].map((on) => ({ [PUBLIC_DATE]: on })),
        });

        const refused = await readAndTie(db, requestOfB, {
          text: whole.slice(0, whole.indexOf(CUT_EVENT_DAY)),
          maxMegabytes: MAX_MEGABYTES,
        });

        expect(refused).toMatchObject({
          ok: false,
          error: {
            errors: [{ kind: refusal }],
            resultWarnings: [{ kind: 'unknown_fields', detail: 1 }],
            recovery: { truncationRecovered: true, recoveredEventCount: 1 },
          },
        });
      },
    );

    it('[CL-BKT-20] [IMP-08] warns that another request of the player stays to do when a canceled request receives its result', async () => {
      await db
        .update(backtestRequests)
        .set({
          status: 'canceled',
          canceledAt: CANCELED_AT,
          cancellationReasonCode: 'player_withdrawn',
          importedAt: null,
        })
        .where(eq(backtestRequests.id, olderOfB));
      const canceled = await detail(olderOfB);

      const tie = await tieResult(db, canceled, {
        reference: canceled.reference,
        player: { id: B, name: nameOfB },
      });

      expect(tie).toStrictEqual({
        ok: true,
        warnings: [{ kind: 'other_request_to_do', reference: requestOfB.reference }],
        attachment: null,
      });
    });
  },
);
