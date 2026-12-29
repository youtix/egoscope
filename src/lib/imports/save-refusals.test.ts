import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { backtestRequests, createTestDatabase, eventCorrections, eventTypes } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { computePreview } from './preview-compute';
import { judgeSave } from './save-refusals';

import type { CheckRefusal, ComputedPreview } from './preview-compute';
import type { CheckDecisions, Preview } from './preview-content';
import type { SaveConfirmations } from './save-refusals';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { PlayerRow } from '@/lib/testing';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DISPUTE = 'public-dispute';
// A type split since the request, and the type that it was split into.
const CONFLICT = 'player-conflict';
const ON_COURT = 'conflict-on-court';
const UNKNOWN = 'unknown-type';
const PERIOD = { startOn: '2020-10-01', endOn: '2021-06-30' };
// Three days of events to add, each beyond the correspondence window of the others.
const FIRST_DAY = '2020-11-02';
const ADDED_DAYS = [FIRST_DAY, '2020-11-09', '2020-11-16'];
// The days of the 4 events that a replacement deletes, one of them corrected by hand.
const CORRECTED_DAY = '2021-01-04';
const REPLACED_DAYS = ['2021-01-11', '2021-01-18', '2021-01-25'];
const REFUSED_DAYS = ['2020-11-23', '2020-11-30'];
const OTHER_DIGEST = 'the digest of another preview';
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const UNVERIFIED_LEADS = 'unverified_leads';

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};
const NOTHING_CONFIRMED: SaveConfirmations = {
  canceledRequest: false,
  attachment: false,
  replacement: null,
  refusedEvents: null,
  flaggedEvents: null,
};
// What the preview that needs every confirmation says: four counts, all different.
const EVERYTHING_CONFIRMED: SaveConfirmations = {
  canceledRequest: true,
  attachment: true,
  replacement: { deletedCount: 4, correctedCount: 1 },
  refusedEvents: 2,
  flaggedEvents: 3,
};

type Computed = Result<ComputedPreview, CheckRefusal>;
type Fact = Readonly<{ on: string; typeId: string }>;

const storm = (on: string): Fact => ({ on, typeId: MEDIA_STORM });
const refused = (on: string): Fact => ({ on, typeId: UNKNOWN });

/** The preview of a result that is not refused, or the test fails. */
function previewOf(computed: Computed): Preview {
  if (!computed.ok) {
    throw new Error(`The result is refused: ${JSON.stringify(computed.error)}`);
  }
  return computed.value.preview;
}

/** The judgment of a save of the preview `computed`, whose digest the screen showed. */
const judged = (computed: Computed, confirmations: SaveConfirmations) =>
  judgeSave(computed, { shownDigest: previewOf(computed).digest, confirmations });

/** The refusal of a save whose preview is now that of `computed`. */
const outOfDate = (computed: Computed): unknown => ({
  ok: false,
  error: { kind: 'preview_out_of_date', checked: { ok: true, value: previewOf(computed) } },
});

describe('the judgment of a save', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let player: PlayerRow;
  let importId: number;
  let requestId: number;
  let reference: string;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: CONFLICT, name: 'Player conflict' });
    player = await insertPlayer(db);
    const earlier = await insertRequest(db, { playerId: player.id });
    ({ id: importId } = await insertImport(db, { request: earlier }));
    ({ id: requestId, reference } = await insertRequest(db, {
      playerId: player.id,
      types: [
        { eventTypeId: MEDIA_STORM, ...PERIOD },
        { eventTypeId: CONFLICT, ...PERIOD },
      ],
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Computes the preview of a result with these events, without its reference when it is not `isReferenced`. */
  async function computed(
    facts: readonly Fact[],
    {
      isReferenced = true,
      mode,
    }: Readonly<{ isReferenced?: boolean; mode?: CheckDecisions['mode'] }> = {},
  ): Promise<Computed> {
    const text = JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: isReferenced ? reference : undefined,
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
    return computePreview(db, { requestId, text, decisions: { ...NO_DECISION, mode } });
  }

  /** Saves a historical event of the player on `referenceDateOn` and gives its identifier. */
  async function saved(referenceDateOn: string, eventTypeId = MEDIA_STORM): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn },
    });
    return id;
  }

  /**
   * The preview that needs every confirmation: a canceled request, 4 events to replace, 1 of
   * them corrected, 2 refused events, no reference and 3 flagged events.
   */
  async function needingEverything(): Promise<Computed> {
    await db
      .update(backtestRequests)
      .set({
        status: 'canceled',
        canceledAt: new Date(START),
        cancellationReasonCode: 'player_withdrawn',
      })
      .where(eq(backtestRequests.id, requestId));
    const corrected = await saved(CORRECTED_DAY);
    for (const on of REPLACED_DAYS) {
      await saved(on);
    }
    await db
      .insert(eventCorrections)
      .values({ playerEventId: corrected, field: 'description' as const });
    for (const on of ADDED_DAYS) {
      await insertWithdrawalFingerprint(db, {
        playerId: player.id,
        eventTypeId: MEDIA_STORM,
        reference: toIsoDate(on),
      });
    }
    const facts = [...ADDED_DAYS.map((on) => storm(on)), ...REFUSED_DAYS.map((on) => refused(on))];
    return computed(facts, { isReferenced: false, mode: 'replacement' });
  }

  /** A preview that awaits the answer on a possible duplicate, with a refused event and no reference. */
  async function awaitingAnswer(): Promise<Computed> {
    await saved(FIRST_DAY, DISPUTE);
    return computed([storm(FIRST_DAY), refused('2020-11-23')], { isReferenced: false });
  }

  /** A preview that awaits a split choice, with a refused event and no reference. */
  async function awaitingSplitChoice(): Promise<Computed> {
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, CONFLICT));
    await insertEventType(db, { id: ON_COURT, name: 'On court', splitFromTypeId: CONFLICT });
    return computed([{ on: FIRST_DAY, typeId: CONFLICT }, refused('2020-11-23')], {
      isReferenced: false,
    });
  }

  it('[IMP-07] refuses a request that does not exist before anything else', async () => {
    requestId += 100;
    const unknown = await computed([storm(FIRST_DAY)]);

    expect(
      judgeSave(unknown, { shownDigest: OTHER_DIGEST, confirmations: NOTHING_CONFIRMED }),
    ).toStrictEqual({ ok: false, error: { kind: 'request_not_found' } });
  });

  it('[IMP-03] [CL-IHM-18] is out of date when the result is now refused whole, and carries the refusal', async () => {
    // The request's player is no longer the one that the result names.
    player = await insertPlayer(db, { source: 'p04' });
    const nowRefused = await computed([storm(FIRST_DAY)], { isReferenced: false });

    expect(nowRefused).toMatchObject({ ok: false, error: { kind: 'result_refused' } });
    expect(
      judgeSave(nowRefused, { shownDigest: OTHER_DIGEST, confirmations: EVERYTHING_CONFIRMED }),
    ).toStrictEqual({ ok: false, error: { kind: 'preview_out_of_date', checked: nowRefused } });
  });

  it('[IMP-03] accepts a save with nothing to confirm, and ignores a confirmation that the preview does not need', async () => {
    const plain = await computed([storm(FIRST_DAY)]);

    expect(previewOf(plain)).toMatchObject({ confirmations: [], tally: { added: 1, flagged: 0 } });
    expect(judged(plain, NOTHING_CONFIRMED)).toBe(plain);
    expect(judged(plain, EVERYTHING_CONFIRMED)).toBe(plain);
  });

  it('[IMP-07] [IMP-08] [IMP-24] [CA-IMP-16] [CL-IMP-28] accepts a save whose every needed confirmation is given on the counts of the preview', async () => {
    const everything = await needingEverything();

    expect(previewOf(everything)).toMatchObject({
      confirmations: ['canceled_request', 'replacement', 'partial_import', 'attachment'],
      replacement: { deletedCount: 4, correctedCount: 1 },
      tally: { refused: 2, flagged: 3, awaitingAnswers: 0, awaitingSplitChoice: 0 },
    });
    expect(judged(everything, EVERYTHING_CONFIRMED)).toBe(everything);
  });

  it('[IMP-03] [CL-IHM-18] is out of date once the digest is not the one shown, whatever is confirmed', async () => {
    const everything = await needingEverything();

    expect(
      judgeSave(everything, { shownDigest: OTHER_DIGEST, confirmations: EVERYTHING_CONFIRMED }),
    ).toStrictEqual(outOfDate(everything));
  });

  it.each<readonly [string, Partial<SaveConfirmations>]>([
    ['one deletion too many', { replacement: { deletedCount: 5, correctedCount: 1 } }],
    ['one deletion too few', { replacement: { deletedCount: 3, correctedCount: 1 } }],
    ['one corrected event too many', { replacement: { deletedCount: 4, correctedCount: 2 } }],
    ['one corrected event too few', { replacement: { deletedCount: 4, correctedCount: 0 } }],
    ['one refused event too many', { refusedEvents: 3 }],
    ['one refused event too few', { refusedEvents: 1 }],
    ['one flagged event too many', { flaggedEvents: 4 }],
    ['one flagged event too few', { flaggedEvents: 2 }],
  ])(
    '[IMP-24] [IMP-29] [CL-IMP-28] [CL-IHM-18] is out of date for a confirmation of %s, another one missing',
    async (_, wrong) => {
      const everything = await needingEverything();

      expect(judged(everything, { ...EVERYTHING_CONFIRMED, ...wrong })).toStrictEqual(
        outOfDate(everything),
      );
      expect(
        judged(everything, { ...EVERYTHING_CONFIRMED, canceledRequest: false, ...wrong }),
      ).toStrictEqual(outOfDate(everything));
    },
  );

  it.each<readonly [string, Partial<SaveConfirmations>]>([
    ['canceled_request', { canceledRequest: false }],
    ['replacement', { replacement: null }],
    ['partial_import', { refusedEvents: null }],
    ['attachment', { attachment: false }],
    ['flagged_events', { flaggedEvents: null }],
  ])(
    '[IMP-07] [IMP-08] [IMP-24] [IMP-29] [CL-IMP-28] misses the confirmation %s alone',
    async (name, without) => {
      const everything = await needingEverything();

      expect(judged(everything, { ...EVERYTHING_CONFIRMED, ...without })).toStrictEqual({
        ok: false,
        error: {
          kind: 'confirmations_missing',
          preview: previewOf(everything),
          missing: [name],
        },
      });
    },
  );

  it('[IMP-07] [IMP-08] [IMP-24] [IMP-29] [CL-IMP-28] misses every confirmation in the order of the preview, the flagged events last', async () => {
    const everything = await needingEverything();

    expect(judged(everything, NOTHING_CONFIRMED)).toStrictEqual({
      ok: false,
      error: {
        kind: 'confirmations_missing',
        preview: previewOf(everything),
        missing: [
          'canceled_request',
          'replacement',
          'partial_import',
          'attachment',
          'flagged_events',
        ],
      },
    });
  });

  it.each([
    { awaited: 'a split choice', given: awaitingSplitChoice, tally: { awaitingSplitChoice: 1 } },
    { awaited: 'an answer', given: awaitingAnswer, tally: { awaitingAnswers: 1 } },
  ])(
    '[IMP-03] [CL-IHM-18] awaits $awaited before any confirmation, and only once the preview is up to date',
    async ({ given, tally }) => {
      const awaiting = await given();
      const preview = previewOf(awaiting);
      const answersMissing = { ok: false, error: { kind: 'answers_missing', preview } };

      expect(preview).toMatchObject({ tally, confirmations: ['partial_import', 'attachment'] });
      expect(judged(awaiting, NOTHING_CONFIRMED)).toStrictEqual(answersMissing);
      expect(
        judged(awaiting, { ...NOTHING_CONFIRMED, attachment: true, refusedEvents: 1 }),
      ).toStrictEqual(answersMissing);
      expect(
        judgeSave(awaiting, { shownDigest: OTHER_DIGEST, confirmations: NOTHING_CONFIRMED }),
      ).toStrictEqual(outOfDate(awaiting));
      expect(judged(awaiting, { ...NOTHING_CONFIRMED, refusedEvents: 2 })).toStrictEqual(
        outOfDate(awaiting),
      );
    },
  );
});
