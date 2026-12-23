import { count, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventCorrections,
  events,
  eventTypes,
  eventTypeStatusChanges,
  imports,
  journalEntries,
  playerIndicators,
  typeSheetVersions,
} from '@/lib/db';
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
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { check } from './preview';

import type { CheckDecisions, CheckRefusal, Preview } from './preview';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const CANCELED_AT = Date.UTC(2026, 10, 25, 10);
const MERGED_AT = Date.UTC(2026, 10, 10, 9);
const A = leaguePlayerId('p01');
const B = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
// The period that the requests ask and the results declare covered.
const PERIOD_START = '2020-10-01';
const PERIOD_END = '2021-06-30';
// A day inside it, of the events saved by an earlier import.
const SAVED_DAY = '2020-12-01';
// His first NBA game, after the days of the result's events, and a day after it.
const FIRST_NBA_GAME_ON = '2020-12-15';
const AFTER_FIRST_GAME = '2021-01-05';
// The days of the result's events, a week apart, beyond any correspondence window.
const DAYS = ['2020-11-02', '2020-11-09', '2020-11-16', '2020-11-23', '2020-11-30'];
// The default of `imports.maxPastedTextMegabytes`, in bytes, and the default draw.
const MAX_PASTED_BYTES = 2_000_000;
const DRAWN = 3;
// A text without a result, of 18 characters, two of them two bytes long in UTF-8.
const UNREADABLE = 'Désolé, no result.';
const UNREADABLE_BYTES = 20;
// The 20 events saved in the coverage, 2 of them corrected by hand, of CA-IMP-16.
const SAVED_EVENTS = 20;
const CORRECTED = 2;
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

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

type Fact = Readonly<{ on: string; typeId?: string }>;
// One event of the media storm on each day.
const EVERY_DAY: readonly Fact[] = DAYS.map((on) => ({ on }));
type ResultHeader = Readonly<{
  reference: string | undefined;
  playerId: string | undefined;
  playerName: string | undefined;
  coveredTypes?: readonly string[] | undefined;
}>;

/** A research result of format 1.0 with one event of each fact, its one source published that day. */
function resultText(header: ResultHeader, facts: readonly Fact[]): string {
  return JSON.stringify({
    format: 'egoscope-backtest',
    [FORMAT_VERSION]: '1.0',
    [REQUEST_REFERENCE]: header.reference,
    player: { id: header.playerId, name: header.playerName },
    [COVERED_TYPES]: header.coveredTypes ?? [MEDIA_STORM],
    [COVERED_PERIOD]: { start: PERIOD_START, end: PERIOD_END },
    events: facts.map(({ on, typeId = MEDIA_STORM }) => ({
      [EVENT_TYPE]: typeId,
      [PUBLIC_DATE]: on,
      description: 'The press covers the player for two days.',
      sources: [
        {
          url: `https://news.example.com/${typeId}/${on}`,
          outlet: 'Courtside Daily',
          title: 'A day of wide coverage',
          [PUBLICATION_DATE]: on,
        },
      ],
      context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
      confidence: 'high',
    })),
    [UNVERIFIED_LEADS]: [],
    limitations: [],
  });
}

/** The first item of a list that holds one, or the test fails. */
function firstOf<T>(list: readonly T[]): T {
  const [first] = list;
  if (first === undefined) {
    throw new Error('The list is empty.');
  }
  return first;
}

/** The preview of a check that gives one, or the test fails. */
function previewOf(checked: Result<Preview, CheckRefusal>): Preview {
  if (!checked.ok) {
    throw new Error(`The check refused the result: ${JSON.stringify(checked.error)}`);
  }
  return checked.value;
}

describe('the check of a pasted research result', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let nameOfA: string;
  let nameOfB: string;
  let requestId: number;
  let reference: string;
  let importId: number;
  let earlierId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    ({ displayName: nameOfA } = await insertPlayer(db));
    ({ displayName: nameOfB } = await insertPlayer(db, { source: 'p04' }));
    const earlier = await insertRequest(db, {
      playerId: B,
      overrides: { status: 'imported', importedAt: new Date(CANCELED_AT), createdOn: '2026-10-01' },
    });
    earlierId = earlier.id;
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

  /** The result of B's request with one event of each fact. */
  const ofB = (facts: readonly Fact[], coveredTypes?: readonly string[]): string =>
    resultText({ reference, playerId: B, playerName: nameOfB, coveredTypes }, facts);

  const checked = async (
    text: string,
    decisions: Partial<CheckDecisions> = {},
  ): Promise<Result<Preview, CheckRefusal>> =>
    check(db, { requestId, text, decisions: { ...NO_DECISION, ...decisions } });

  /** Saves a historical event of B on `on`, of an earlier import, and gives its identifier. */
  async function saved(on: string, eventTypeId = MEDIA_STORM): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: B,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  /** The journal entries of refused results, and how many entries the journal holds. */
  async function journal(): Promise<{ refused: readonly unknown[]; total: number }> {
    const refused = await db
      .select({
        messageKey: journalEntries.messageKey,
        backtestRequestId: journalEntries.backtestRequestId,
        messageParams: journalEntries.messageParams,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'import_refused'));
    const [row] = await db.select({ total: count() }).from(journalEntries);
    return { refused, total: row?.total ?? 0 };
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

  it('[CL-IMP-33] [CL-IMP-27] [IMP-02] [IMP-03] refuses a text just over the bound and journals its category and size, storing nothing else', async () => {
    const before = await journal();
    const text = 'x'.repeat(MAX_PASTED_BYTES + 1);

    const refused = await checked(text);

    expect(refused).toMatchObject({ ok: false, error: { kind: 'result_refused', offer: null } });
    expect(await journal()).toStrictEqual({
      refused: [
        {
          messageKey: 'import_refused',
          backtestRequestId: requestId,
          messageParams: { refusal: 'text_too_large', sizeBytes: MAX_PASTED_BYTES + 1 },
        },
      ],
      total: before.total + 1,
    });
    expect(await db.select({ total: count() }).from(imports)).toStrictEqual([{ total: 1 }]);
  });

  it('[CL-IMP-33] [IMP-04] journals an unreadable text by its first blocking error and its size in UTF-8 bytes', async () => {
    expect(await checked(UNREADABLE)).toMatchObject({
      ok: false,
      error: { kind: 'result_refused' },
    });
    const { refused } = await journal();
    expect(refused).toStrictEqual([
      {
        messageKey: 'import_refused',
        backtestRequestId: requestId,
        messageParams: { refusal: 'no_result_found', sizeBytes: UNREADABLE_BYTES },
      },
    ]);
  });

  it('[CA-IMP-03] [IMP-07] refuses in the request of B a result of the request of player A, offers to open it and journals the refusal', async () => {
    const requestOfA = await insertRequest(db, { playerId: A });
    const text = resultText({ reference: requestOfA.reference, playerId: A, playerName: nameOfA }, [
      { on: DAYS[0] ?? '' },
    ]);

    expect(await checked(text)).toStrictEqual({
      ok: false,
      error: {
        kind: 'result_refused',
        errors: [{ kind: 'other_request', resultPlayer: nameOfA, requestPlayer: nameOfB }],
        resultWarnings: [],
        offer: { kind: 'open_request', requestId: requestOfA.id, reference: requestOfA.reference },
        recovery: undefined,
      },
    });
    const { refused } = await journal();
    expect(refused).toStrictEqual([
      {
        messageKey: 'import_refused',
        backtestRequestId: requestId,
        messageParams: { refusal: 'other_request', sizeBytes: Buffer.byteLength(text) },
      },
    ]);
  });

  it('[CL-IMP-32] [IMP-07] asks to confirm the attachment of a result without its reference to the request of its player', async () => {
    const text = resultText({ reference: undefined, playerId: B, playerName: undefined }, [
      { on: DAYS[0] ?? '' },
    ]);

    const preview = previewOf(await checked(text));

    expect(preview.attachment).toMatchObject({
      isFormerIdentifier: false,
      otherRequests: [{ id: earlierId }],
    });
    expect(preview.confirmations).toStrictEqual(['attachment']);
  });

  it('[IMP-28] [IMP-22] gives a first import to a player without historical events in the coverage', async () => {
    await saved('2019-05-01');

    const preview = previewOf(await checked(ofB(EVERY_DAY), { mode: 'replacement' }));

    expect(preview).toMatchObject({
      request: { id: requestId, reference, status: 'to_do', player: { id: B } },
      cancellation: null,
      formatVersion: '1.0',
      mode: 'first_import',
      offeredModes: ['first_import'],
      replacement: null,
      noNewEvent: false,
      confirmations: [],
    });
    expect(preview.coverage.retainedPeriods).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END },
    ]);
    expect(preview.tally).toMatchObject({ added: 5, duplicates: 0 });
    expect(preview.distribution).toStrictEqual([
      {
        eventTypeId: MEDIA_STORM,
        seasons: [],
        toConfirm: [{ candidates: ['2019-20', '2020-21'], count: 5 }],
      },
    ]);
  });

  it('[IMP-28] [IMP-25] offers addition by default and replacement over saved events, and announces no new event for the same result pasted again', async () => {
    for (const on of DAYS) {
      await saved(on);
    }
    const text = ofB(EVERY_DAY);

    const preview = previewOf(await checked(text));

    expect(preview).toMatchObject({
      mode: 'addition',
      offeredModes: ['addition', 'replacement'],
      replacement: null,
      noNewEvent: true,
      tally: { added: 0, duplicates: 5 },
      confirmations: [],
    });
  });

  it('[CA-IMP-16] [IMP-29] announces with a replacement the 20 deletions, 2 of them corrected, and asks its own confirmation', async () => {
    const ids = [];
    for (let at = 0; at < SAVED_EVENTS; at += 1) {
      ids.push(await saved(SAVED_DAY));
    }
    await db
      .insert(eventCorrections)
      .values(
        ids
          .slice(0, CORRECTED)
          .map((playerEventId) => ({ playerEventId, field: 'description' as const })),
      );

    const preview = previewOf(await checked(ofB([{ on: SAVED_DAY }]), { mode: 'replacement' }));

    expect(preview).toMatchObject({
      mode: 'replacement',
      replacement: { deletedCount: SAVED_EVENTS, correctedCount: CORRECTED },
      tally: { added: 1, duplicates: 0 },
      confirmations: ['replacement'],
    });
  });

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

    const preview = previewOf(
      await checked(ofB([{ on: DAYS[0] ?? '', typeId: DISPUTE }], [MEDIA_STORM, DISPUTE])),
    );

    expect(preview.events).toMatchObject([
      {
        position: 1,
        outcome: 'added_with_warning',
        eventTypeId: MEDIA_STORM,
        warnings: [{ kind: 'attached_to_surviving_type', typeId: MEDIA_STORM }],
        event: { type: { kind: 'type', typeId: MEDIA_STORM, sheetVersion: 2, toRequalify: false } },
      },
    ]);
    expect(preview.tally).toMatchObject({ added: 1, addedWithWarning: 1 });
  });

  it('[CA-TAX-16] [IMP-11] ignores an event of a type withdrawn outside any merge, and leaves its saved events out of a replacement', async () => {
    await saved(SAVED_DAY);
    await saved(SAVED_DAY, DISPUTE);
    await withdrawDispute();

    const preview = previewOf(
      await checked(
        ofB(
          [{ on: DAYS[0] ?? '' }, { on: DAYS[1] ?? '', typeId: DISPUTE }],
          [MEDIA_STORM, DISPUTE],
        ),
        {
          mode: 'replacement',
        },
      ),
    );

    expect(preview.events[1]).toStrictEqual({
      position: 2,
      outcome: 'ignored',
      reason: 'type_not_validated',
    });
    expect(preview.coverage.retainedPeriods.map(({ eventTypeId }) => eventTypeId)).toStrictEqual([
      MEDIA_STORM,
    ]);
    expect(preview.replacement).toStrictEqual({ deletedCount: 1, correctedCount: 0 });
    expect(
      await db.select({ total: count() }).from(events).where(eq(events.eventTypeId, DISPUTE)),
    ).toStrictEqual([{ total: 1 }]);
  });

  it("[CL-IMP-09] [IMP-12] [IMP-10] starts a period asked from his first NBA game on that game's date", async () => {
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
    await db
      .update(backtestRequestTypes)
      .set({ periodStartOn: null })
      .where(eq(backtestRequestTypes.backtestRequestId, requestId));

    const preview = previewOf(await checked(ofB([...EVERY_DAY, { on: AFTER_FIRST_GAME }])));

    expect(
      preview.events.map((event) => ('reason' in event ? event.reason : event.outcome)),
    ).toStrictEqual([...DAYS.map(() => 'outside_requested_period'), 'added']);
    expect(preview.coverage.retainedPeriods).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: FIRST_NBA_GAME_ON, endOn: PERIOD_END },
    ]);
  });

  it('[IMP-23] draws the configured number of sources among the events to add, the same at each check of the text, an inconsistent verdict recommending to correct', async () => {
    const text = ofB(EVERY_DAY);
    const first = previewOf(await checked(text));
    const drawn = firstOf(first.spotCheck.sample);
    const verdicts = [{ ...drawn, verdict: 'inconsistent' as const }];

    const second = previewOf(await checked(text, { verdicts }));

    expect(first.spotCheck).toMatchObject({
      verdicts: [],
      inconsistentPositions: [],
      recommendsCorrection: false,
    });
    expect(first.spotCheck.sample).toHaveLength(DRAWN);
    expect(second.spotCheck).toStrictEqual({
      sample: first.spotCheck.sample,
      verdicts,
      inconsistentPositions: [drawn.position],
      recommendsCorrection: true,
    });
    expect(second.textDigest).toBe(first.textDigest);
  });

  it('[IMP-08] [CL-BKT-20] [IMP-03] gives a canceled request its cancellation and its confirmation, names the request that stays to do, and changes the digest', async () => {
    const text = ofB([{ on: DAYS[0] ?? '' }]);
    const toDo = previewOf(await checked(text));
    expect(previewOf(await checked(text)).digest).toBe(toDo.digest);
    await db
      .update(backtestRequests)
      .set({
        status: 'canceled',
        canceledAt: new Date(CANCELED_AT),
        cancellationReasonCode: 'player_withdrawn',
      })
      .where(eq(backtestRequests.id, requestId));
    const other = await insertRequest(db, { playerId: B });

    const canceled = previewOf(await checked(text));

    expect(canceled).toMatchObject({
      request: { status: 'canceled' },
      cancellation: { at: CANCELED_AT, reasonCode: 'player_withdrawn', reasonText: null },
      confirmations: ['canceled_request'],
    });
    expect(canceled.resultWarnings).toContainEqual({
      kind: 'other_request_to_do',
      reference: other.reference,
    });
    expect(canceled.digest).not.toBe(toDo.digest);
  });

  it("[IMP-24] [IMP-03] asks to confirm a save without the refused events, and changes the digest with the owner's decisions", async () => {
    const original = await saved(DAYS[0] ?? '', DISPUTE);
    const text = ofB([{ on: DAYS[0] ?? '' }, { on: DAYS[1] ?? '', typeId: 'unknown-type' }]);
    const unanswered = previewOf(await checked(text));

    const answered = previewOf(
      await checked(text, {
        answers: [{ position: 1, playerEventId: original, answer: 'same_fact' }],
      }),
    );

    expect(unanswered.tally).toMatchObject({ refused: 1, awaitingAnswers: 1 });
    expect(unanswered.confirmations).toStrictEqual(['partial_import']);
    expect(answered.tally).toMatchObject({ refused: 1, duplicates: 1, awaitingAnswers: 0 });
    expect(answered.digest).not.toBe(unanswered.digest);
  });

  it('[IMP-07] refuses an unknown request without journaling anything', async () => {
    const before = await journal();

    expect(
      await check(db, { requestId: requestId + 100, text: ofB([]), decisions: NO_DECISION }),
    ).toStrictEqual({
      ok: false,
      error: { kind: 'request_not_found' },
    });
    expect(await journal()).toStrictEqual(before);
  });
});
