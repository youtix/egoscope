import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { backtestRequests, createTestDatabase, events } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { computePreview } from './preview-compute';
import { lockAndJudge } from './save-judgment';

import type { ComputedPreview } from './preview-compute';
import type { CheckDecisions } from './preview-content';
import type { SaveInput } from './save-judgment';
import type { SaveConfirmations, SaveRefusal } from './save-refusals';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { PlayerRow } from '@/lib/testing';

// What a test changes through the save's own transaction, once the save is judged and before
// the events are locked; nothing unless a test says so. The real function then runs.
const elsewhere = vi.hoisted(() => ({
  change: vi.fn<(tx: Transaction) => Promise<void>>(),
}));
vi.mock(import('./save-replacement'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isScopeSameOnceLocked: async (tx, scope) => {
      await elsewhere.change(tx);
      return actual.isScopeSameOnceLocked(tx, scope);
    },
  };
});

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DISPUTE = 'public-dispute';
const UNKNOWN = 'unknown-type';
const PERIOD = { startOn: '2020-10-01', endOn: '2021-06-30' };
// The day of the event to add, that of a refused one, and those of the saved events.
const ADDED_DAY = '2020-11-02';
const REFUSED_DAY = '2020-11-23';
const REPLACED_DAY = '2021-01-11';
const LAST_REPLACED_DAY = '2021-01-18';
const ENTERING_DAY = '2021-01-25';
const NEW_REFERENCE = 'REQ-2026-0900';
const OTHER_DIGEST = 'the digest of another preview';
// The largest identifier that an integer column holds.
const MAX_ID = 2_147_483_647;
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const UNVERIFIED_LEADS = 'unverified_leads';

const NOTHING_CONFIRMED: SaveConfirmations = {
  canceledRequest: false,
  attachment: false,
  replacement: null,
  refusedEvents: null,
  flaggedEvents: null,
};

type Fact = Readonly<{ on: string; typeId: string }>;

const ADDED: Fact = { on: ADDED_DAY, typeId: MEDIA_STORM };
const REFUSED: Fact = { on: REFUSED_DAY, typeId: UNKNOWN };

/** Notes in `statements`, in order, every statement that `tx` sends from now on, with its parameters. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

/** The statements that lock rows. */
const locksOf = (statements: readonly string[]): readonly string[] =>
  statements.filter((statement) =>
    / for (?:update|no key update|share|key share) /.test(statement),
  );

/** The statements that do more than read or lock. */
const writesOf = (statements: readonly string[]): readonly string[] =>
  statements.filter((statement) => !statement.startsWith('select '));

describe('the lock and the judgment of a save', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let player: PlayerRow;
  let earlierId: number;
  let importId: number;
  let requestId: number;
  let reference: string;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    player = await insertPlayer(db);
    const earlier = await insertRequest(db, { playerId: player.id });
    earlierId = earlier.id;
    ({ id: importId } = await insertImport(db, { request: earlier }));
    ({ id: requestId, reference } = await insertRequest(db, {
      playerId: player.id,
      types: [{ eventTypeId: MEDIA_STORM, ...PERIOD }],
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves a historical event of the player on `referenceDateOn`, through `through`, and gives its identifier. */
  async function saved(
    referenceDateOn: string,
    {
      through = db,
      eventTypeId = MEDIA_STORM,
    }: Readonly<{ through?: Database; eventTypeId?: string }> = {},
  ): Promise<number> {
    const { id } = await insertHistoricalEvent(through, {
      playerId: player.id,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn },
    });
    return id;
  }

  /** The save of a result with `facts`, whose preview the screen shows as it stands, nothing confirmed. */
  async function inputOf(
    facts: readonly Fact[],
    mode?: CheckDecisions['mode'],
  ): Promise<SaveInput> {
    const text = JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: reference,
      player: { id: player.id, name: player.displayName },
      [COVERED_TYPES]: [MEDIA_STORM],
      [COVERED_PERIOD]: { start: PERIOD.startOn, end: PERIOD.endOn },
      events: facts.map(({ on, typeId }) => ({
        [EVENT_TYPE]: typeId,
        [PUBLIC_DATE]: on,
        description: 'The press covers the player for two days.',
        sources: [{ url: `https://news.example.com/${typeId}/${on}`, [PUBLICATION_DATE]: on }],
        confidence: 'high',
      })),
      [UNVERIFIED_LEADS]: [],
      limitations: [],
    });
    const decisions = { mode, splitChoices: [], answers: [], declined: [], verdicts: [] };
    const shown = await computePreview(db, { requestId, text, decisions });
    if (!shown.ok) {
      throw new Error(`The result is refused: ${JSON.stringify(shown.error)}`);
    }
    const { digest: shownDigest } = shown.value.preview;
    return { requestId, text, decisions, shownDigest, confirmations: NOTHING_CONFIRMED };
  }

  /** The save of a replacement of 2 saved events, confirmed, with the identifiers of the two. */
  async function replacing(): Promise<Readonly<{ input: SaveInput; first: number; last: number }>> {
    const first = await saved(REPLACED_DAY);
    const last = await saved(LAST_REPLACED_DAY);
    const input = await inputOf([ADDED], 'replacement');
    const replacement = { deletedCount: 2, correctedCount: 0 };
    return {
      input: { ...input, confirmations: { ...NOTHING_CONFIRMED, replacement } },
      first,
      last,
    };
  }

  /** What `lockAndJudge` answers to `input` in a transaction, with the statements that it sends. */
  async function judged(
    input: SaveInput,
  ): Promise<
    Readonly<{ answer: Result<ComputedPreview, SaveRefusal>; statements: readonly string[] }>
  > {
    const statements: string[] = [];
    const answer = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return lockAndJudge(tx, input);
    });
    return { answer, statements };
  }

  /** The preview that the check gives now for `input`. */
  async function previewNow(input: SaveInput) {
    const computed = await computePreview(db, input);
    return computed.ok ? computed.value.preview : undefined;
  }

  /** A save whose screen showed another preview. */
  const stale = async (): Promise<SaveInput> => ({
    ...(await inputOf([ADDED])),
    shownDigest: OTHER_DIGEST,
  });

  /** A save that awaits the answer on a saved event of another type, on the same day. */
  async function possibleDuplicate(): Promise<SaveInput> {
    await saved(ADDED_DAY, { eventTypeId: DISPUTE });
    return inputOf([ADDED]);
  }

  /** A save into a canceled request. */
  async function canceled(): Promise<SaveInput> {
    await db
      .update(backtestRequests)
      .set({
        status: 'canceled',
        canceledAt: new Date(START),
        cancellationReasonCode: 'player_withdrawn',
      })
      .where(eq(backtestRequests.id, requestId));
    return inputOf([ADDED]);
  }

  /** A replacement that the owner did not confirm. */
  async function unconfirmedReplacement(): Promise<SaveInput> {
    const { input } = await replacing();
    return { ...input, confirmations: NOTHING_CONFIRMED };
  }

  it('[IMP-03] answers a save with nothing to confirm with the computed preview, and writes nothing', async () => {
    const input = await inputOf([ADDED]);

    const { answer, statements } = await judged(input);

    expect(answer).toMatchObject({
      ok: true,
      value: { replacement: null, preview: { mode: 'first_import', tally: { added: 1 } } },
    });
    expect(answer).toStrictEqual(await computePreview(db, input));
    expect(writesOf(statements)).toStrictEqual([]);
  });

  it('[CL-IHM-18] [IMP-29] locks the player, then the request, before it computes the preview, and the replaced events once the save is judged', async () => {
    const { input, first, last } = await replacing();
    const ofComputation: string[] = [];
    const computed = await db.transaction(async (tx) => {
      recordStatements(tx, ofComputation);
      return computePreview(tx, input);
    });

    const { answer, statements } = await judged(input);

    expect(statements).toStrictEqual([
      `select "player_id" from "backtest_requests" where "backtest_requests"."id" = $1 [${String(requestId)}]`,
      `select "id" from "followed_players" where "followed_players"."id" = $1 for no key update ["${player.id}"]`,
      `select "id" from "backtest_requests" where "backtest_requests"."id" = $1 for update [${String(requestId)}]`,
      ...ofComputation,
      `select "id" from "events" where "events"."id" in ($1, $2) order by "events"."id" asc for update [${String(first)},${String(last)}]`,
      // The scope read again, once its events are locked.
      expect.stringMatching(/^select (?!.* for update ).* from "events" /),
    ]);
    expect(answer).toMatchObject({ ok: true, value: { replacement: { deletedCount: 2 } } });
    expect(answer).toStrictEqual(computed);
  });

  it.each([
    { named: 'no row has', idOf: () => requestId + 100 },
    { named: 'the column cannot hold', idOf: () => MAX_ID + 1 },
    { named: 'is no number', idOf: () => NaN },
  ])('[IMP-03] refuses a request whose identifier $named, and locks nothing', async ({ idOf }) => {
    const input = { ...(await inputOf([ADDED])), requestId: idOf() };

    const { answer, statements } = await judged(input);

    expect(answer).toStrictEqual({ ok: false, error: { kind: 'request_not_found' } });
    expect(locksOf(statements)).toStrictEqual([]);
    expect(writesOf(statements)).toStrictEqual([]);
  });

  it.each([
    {
      title: 'a digest that is not the one shown',
      given: stale,
      refusalOf: (preview: unknown) => ({
        kind: 'preview_out_of_date',
        checked: { ok: true, value: preview },
      }),
    },
    {
      title: 'a possible duplicate without its answer',
      given: possibleDuplicate,
      refusalOf: (preview: unknown) => ({ kind: 'answers_missing', preview }),
    },
    {
      title: 'a canceled request without its confirmation',
      given: canceled,
      refusalOf: (preview: unknown) => ({
        kind: 'confirmations_missing',
        preview,
        missing: ['canceled_request'],
      }),
    },
    {
      title: 'a refused event without its confirmation',
      given: async () => inputOf([ADDED, REFUSED]),
      refusalOf: (preview: unknown) => ({
        kind: 'confirmations_missing',
        preview,
        missing: ['partial_import'],
      }),
    },
    {
      title: 'a replacement without its confirmation',
      given: unconfirmedReplacement,
      refusalOf: (preview: unknown) => ({
        kind: 'confirmations_missing',
        preview,
        missing: ['replacement'],
      }),
    },
  ])(
    '[IMP-03] [IMP-08] [IMP-24] [IMP-25] [IMP-29] the refusal of $title comes through as it is, nothing written and no event locked',
    async (row) => {
      const input = await row.given();
      const preview = await previewNow(input);

      const { answer, statements } = await judged(input);

      expect(preview).toBeDefined();
      expect(answer).toStrictEqual({ ok: false, error: row.refusalOf(preview) });
      expect(locksOf(statements)).toStrictEqual([
        expect.stringContaining('from "followed_players"'),
        expect.stringContaining('from "backtest_requests"'),
      ]);
      expect(writesOf(statements)).toStrictEqual([]);
    },
  );

  describe('a replacement whose scope moves between the computation and the lock', () => {
    it('[IMP-29] [CL-IMP-20] [CL-IHM-18] is out of date when another event took the place of one, the counts and the digest staying the same', async () => {
      const { input, last } = await replacing();
      elsewhere.change.mockImplementationOnce(async (tx) => {
        await tx.delete(events).where(eq(events.id, last));
        await saved(ENTERING_DAY, { through: tx });
      });

      const { answer } = await judged(input);

      const preview = await previewNow(input);
      expect(preview).toMatchObject({
        digest: input.shownDigest,
        replacement: { deletedCount: 2, correctedCount: 0 },
      });
      expect(answer).toStrictEqual({
        ok: false,
        error: { kind: 'preview_out_of_date', checked: { ok: true, value: preview } },
      });
    });

    it('[IMP-29] [CL-IHM-18] is out of date with the refusal of the result, once its reference is that of another request', async () => {
      const { input, last } = await replacing();
      elsewhere.change.mockImplementationOnce(async (tx) => {
        await tx.delete(events).where(eq(events.id, last));
        await tx
          .update(backtestRequests)
          .set({ reference: NEW_REFERENCE })
          .where(eq(backtestRequests.id, requestId));
        await tx
          .update(backtestRequests)
          .set({ reference })
          .where(eq(backtestRequests.id, earlierId));
      });

      const { answer } = await judged(input);

      expect(answer).toStrictEqual({
        ok: false,
        error: {
          kind: 'preview_out_of_date',
          checked: {
            ok: false,
            error: {
              kind: 'result_refused',
              errors: [{ kind: 'other_request', reference }],
              resultWarnings: [],
              offer: { kind: 'open_request', requestId: earlierId, reference },
              recovery: undefined,
            },
          },
        },
      });
    });

    it('[IMP-29] [CL-IHM-18] finds no request once it is deleted', async () => {
      const { input, last } = await replacing();
      elsewhere.change.mockImplementationOnce(async (tx) => {
        await tx.delete(events).where(eq(events.id, last));
        await tx.delete(backtestRequests).where(eq(backtestRequests.id, requestId));
      });

      const { answer } = await judged(input);

      expect(answer).toStrictEqual({ ok: false, error: { kind: 'request_not_found' } });
    });
  });
});
