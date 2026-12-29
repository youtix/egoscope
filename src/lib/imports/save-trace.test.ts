import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { get } from '@/lib/backtests';
import {
  backtestRequestTypes,
  createTestDatabase,
  eventCorrections,
  eventTypes,
  importEventOutcomes,
  importPossibleDuplicates,
  imports,
} from '@/lib/db';
import { getParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { check } from './preview';
import { readAndTie } from './preview-tie';
import { eventTrace, history, remainingRefusals } from './queries';
import { writeImport, writeOutcomes } from './save-trace';

import type { CheckDecisions } from './preview-content';
import type { EventAnswer } from './preview-events';
import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const IMPORTED_AT = toEpochMs(Date.UTC(2026, 11, 1, 10, 30));
const CANCELED_AT = Date.UTC(2026, 10, 25, 10);
const B = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const ON_COURT = 'dispute-on-court';
const UNKNOWN_TYPE = 'surprise-party';
const PERIOD_START = '2020-10-01';
const PERIOD_END = '2021-06-30';
const BEFORE_PERIOD = '2020-09-01';
// A day of the events saved by an earlier import, and days a week apart for the result,
// all beyond any correspondence window.
const SAVED_DAY = '2020-12-01';
const DAY_1 = '2020-11-02';
const DAY_2 = '2020-11-09';
const DAY_3 = '2020-11-16';
const DAY_4 = '2020-11-23';
const DAY_5 = '2020-11-30';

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
const APPROXIMATE_PERIOD = 'approximate_period';

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

type Members = Readonly<Record<string, unknown>>;

/** An event of a result on `on`, a media storm with one source, with `members` over its own. */
function fact(on: string, members: Members = {}): Members {
  return {
    [EVENT_TYPE]: MEDIA_STORM,
    [PUBLIC_DATE]: on,
    description: 'The press covers the player for two days.',
    sources: [
      {
        url: `https://news.example.com/${on}`,
        outlet: 'Courtside Daily',
        title: 'A day of wide coverage',
        [PUBLICATION_DATE]: on,
      },
    ],
    context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
    confidence: 'high',
    ...members,
  };
}

describe('the trace of a saved import', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let requestId: number;
  let reference: string;
  let earlier: Readonly<{ id: number; sequenceNumber: number }>;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertPlayer(db, { source: 'p04' });
    const imported = await insertRequest(db, {
      playerId: B,
      overrides: { status: 'imported', importedAt: new Date(CANCELED_AT), createdOn: '2026-10-01' },
    });
    earlier = await insertImport(db, {
      request: imported,
      importedAt: new Date(CANCELED_AT),
    });
    ({ id: requestId, reference } = await insertRequest(db, {
      playerId: B,
      types: [
        { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END },
        { eventTypeId: DISPUTE, startOn: PERIOD_START, endOn: PERIOD_END },
      ],
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A pasted result of B's request, with `changes` over its members. */
  const resultText = (changes: Members = {}): string =>
    JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: reference,
      player: { id: B },
      [COVERED_TYPES]: [MEDIA_STORM],
      [COVERED_PERIOD]: { start: PERIOD_START, end: PERIOD_END },
      events: [],
      [UNVERIFIED_LEADS]: [],
      limitations: [],
      ...changes,
    });

  /** The preview of a pasted text and the result it was built from, as the save computes them. */
  async function computedOf(text: string, decisions: Partial<CheckDecisions> = {}) {
    const checked = await check(db, {
      requestId,
      text,
      decisions: { ...NO_DECISION, ...decisions },
    });
    const request = await get(db, requestId, now());
    const maxMegabytes = await getParam(db, 'imports.maxPastedTextMegabytes');
    if (request === null || !checked.ok) {
      throw new Error(`The check refused the result: ${JSON.stringify(checked)}`);
    }
    const tied = await readAndTie(db, request, { text, maxMegabytes });
    if (!tied.ok) {
      throw new Error(`The result is not tied: ${JSON.stringify(tied.error)}`);
    }
    return { preview: checked.value, result: tied.value.result };
  }

  type Computed = Awaited<ReturnType<typeof computedOf>>;

  /** A historical event of B on `on`, brought by the import `originImportId`; its identifier. */
  async function event(on: string, eventTypeId = MEDIA_STORM, originImportId = earlier.id) {
    const { id } = await insertHistoricalEvent(db, {
      playerId: B,
      originImportId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  const importOf = async (computed: Computed) =>
    db.transaction(async (tx) => writeImport(tx, { computed, importedAt: IMPORTED_AT }));

  type Recording = Readonly<{
    recorded?: ReadonlyMap<number, number>;
    answers?: readonly EventAnswer[];
  }>;

  const outcomesOf = async (
    importId: number,
    computed: Computed,
    { recorded = new Map<number, number>(), answers = [] }: Recording,
  ) =>
    db.transaction(async (tx) => {
      await writeOutcomes(tx, { importId, computed, answers, recorded });
    });

  /** Saves the trace of a computed preview, and gives its import. */
  async function save(computed: Computed, recording: Recording = {}) {
    const written = await importOf(computed);
    await outcomesOf(written.importId, computed, recording);
    return written;
  }

  async function rowOf(importId: number) {
    const [row] = await db.select().from(imports).where(eq(imports.id, importId));
    return row;
  }

  /** The outcome rows in the order of their identifiers, the one they were written in. */
  const outcomeRows = async () =>
    db
      .select({
        position: importEventOutcomes.position,
        outcome: importEventOutcomes.outcome,
        playerEventId: importEventOutcomes.playerEventId,
        eventTypeAsRead: importEventOutcomes.eventTypeAsRead,
        dateAsRead: importEventOutcomes.dateAsRead,
        reason: importEventOutcomes.reason,
      })
      .from(importEventOutcomes)
      .orderBy(asc(importEventOutcomes.id));

  const answerRows = async () =>
    db
      .select({
        resultPlayerEventId: importPossibleDuplicates.resultPlayerEventId,
        existingPlayerEventId: importPossibleDuplicates.existingPlayerEventId,
        answer: importPossibleDuplicates.answer,
      })
      .from(importPossibleDuplicates)
      .orderBy(asc(importPossibleDuplicates.id));

  it('[IMP-31] [IMP-19] [IMP-24] [CL-IMP-24] keeps what the import added, matched, ignored and refused, read back through its history, its refusals and its events', async () => {
    const saved = await event(SAVED_DAY);
    const computed = await computedOf(
      resultText({
        events: [
          fact(DAY_1),
          fact(DAY_2, { confidence: undefined }),
          fact(SAVED_DAY),
          fact(BEFORE_PERIOD),
          fact(DAY_3, { description: undefined }),
          fact(DAY_4, { [EVENT_TYPE]: UNKNOWN_TYPE, description: undefined }),
        ],
      }),
    );

    // The last event is refused twice, and the trace keeps the first of its refusals alone.
    expect(computed.preview.events[5]).toHaveProperty('refusals[1].reason', 'description_missing');
    const { importId, importNumber } = await importOf(computed);
    const first = await event(DAY_1, MEDIA_STORM, importId);
    const second = await event(DAY_2, MEDIA_STORM, importId);
    const events = new Map([
      [1, first],
      [2, second],
      [3, saved],
    ]);
    await outcomesOf(importId, computed, { recorded: events });
    await insertEventSource(db, {
      playerEventId: saved,
      overrides: { addedByImportId: importId },
    });

    const [latest] = await history(db, B);
    expect(latest).toStrictEqual({
      importId,
      sequenceNumber: earlier.sequenceNumber + 1,
      importedAt: IMPORTED_AT,
      backtestRequestId: requestId,
      requestReference: reference,
      mode: 'addition',
      tally: {
        added: 2,
        addedWithWarning: 1,
        duplicatesNotAdded: 1,
        sourcesAttached: 1,
        ignored: 1,
        refused: 2,
        deletedByReplacement: 0,
      },
      truncationRecovered: false,
      recoveredEventCount: null,
    });
    expect(await remainingRefusals(db, requestId)).toStrictEqual([
      {
        position: 5,
        eventTypeAsRead: MEDIA_STORM,
        dateAsRead: DAY_3,
        reason: 'description_missing',
      },
      { position: 6, eventTypeAsRead: UNKNOWN_TYPE, dateAsRead: DAY_4, reason: 'type_unknown' },
    ]);
    expect([await eventTrace(db, first), await eventTrace(db, saved)]).toMatchObject([
      { originImportNumber: importNumber },
      { originImportNumber: earlier.sequenceNumber, sourceImportNumbers: [importNumber] },
    ]);
    const recorded = { position: null, eventTypeAsRead: null, dateAsRead: null, reason: null };
    expect(await outcomeRows()).toStrictEqual([
      {
        position: 4,
        outcome: 'ignored',
        playerEventId: null,
        eventTypeAsRead: MEDIA_STORM,
        dateAsRead: BEFORE_PERIOD,
        reason: 'outside_requested_period',
      },
      expect.objectContaining({ position: 5, outcome: 'refused', playerEventId: null }),
      expect.objectContaining({ position: 6, outcome: 'refused', playerEventId: null }),
      { ...recorded, outcome: 'added', playerEventId: first },
      { ...recorded, outcome: 'added_with_warning', playerEventId: second },
      { ...recorded, outcome: 'duplicate_not_added', playerEventId: saved },
    ]);
  });

  it('[IMP-31] gives back the number of an import that rolls back, and numbers the next one after it', async () => {
    const computed = await computedOf(resultText());
    let rolledBack = 0;

    await expect(
      db.transaction(async (tx) => {
        ({ importNumber: rolledBack } = await writeImport(tx, {
          computed,
          importedAt: IMPORTED_AT,
        }));
        throw new Error('The save fails later.');
      }),
    ).rejects.toThrow('The save fails later.');
    const first = await save(computed);
    const second = await save(computed);

    const next = earlier.sequenceNumber + 1;
    expect([rolledBack, first.importNumber, second.importNumber]).toStrictEqual([
      next,
      next,
      next + 1,
    ]);
    expect(await history(db, B)).toHaveLength(3);
    expect([await outcomeRows(), await answerRows()]).toStrictEqual([[], []]);
  });

  it('[IMP-29] [IMP-31] keeps the two counts of a replacement', async () => {
    const [corrected] = [await event(DAY_1), await event(DAY_2), await event(DAY_3)];
    await db.insert(eventCorrections).values({ playerEventId: corrected, field: 'description' });
    const computed = await computedOf(resultText(), { mode: 'replacement' });

    const { importId } = await save(computed);

    expect(await rowOf(importId)).toMatchObject({
      mode: 'replacement',
      deletedByReplacementCount: 3,
      deletedCorrectedCount: 1,
    });
    const [latest] = await history(db, B);
    expect(latest?.tally.deletedByReplacement).toBe(3);
  });

  it('[IMP-05] [CL-IMP-18] marks a recovered cut, whose events recovered are its outcome rows', async () => {
    const whole = resultText({ events: [fact(DAY_1), fact(DAY_2), fact(DAY_3)] });
    const computed = await computedOf(whole.slice(0, whole.lastIndexOf('"confidence"')));
    const recorded = new Map([
      [1, await event(DAY_1)],
      [2, await event(DAY_2)],
    ]);

    await save(computed, { recorded });

    const [latest] = await history(db, B);
    expect(latest).toMatchObject({ truncationRecovered: true, recoveredEventCount: 2 });
  });

  it('[IMP-06] [IMP-10] [IMP-15] [CL-IMP-23] keeps the format version, the limitations, the lead counts, the warnings and each coverage gap, without a start when none is known', async () => {
    await db
      .update(backtestRequestTypes)
      .set({ periodStartOn: null })
      .where(eq(backtestRequestTypes.eventTypeId, DISPUTE));
    const lead = { [EVENT_TYPE]: MEDIA_STORM, description: 'A rumor.', reason: 'No article.' };
    const computed = await computedOf(
      resultText({
        [COVERED_TYPES]: [MEDIA_STORM, 'He had a bad week.'],
        [COVERED_PERIOD]: { start: '2020-11-01', end: '2021-05-31' },
        [UNVERIFIED_LEADS]: [lead, lead, { ...lead, [EVENT_TYPE]: UNKNOWN_TYPE }],
        limitations: [' One archive was closed. '],
      }),
    );

    const { importId } = await save(computed);

    const row = await rowOf(importId);
    expect(row).toMatchObject({
      backtestRequestId: requestId,
      playerId: B,
      mode: 'first_import',
      formatVersion: '1.0',
      truncationRecovered: false,
      declaredLimitations: ['One archive was closed.'],
      unverifiedLeadCounts: { [MEDIA_STORM]: 2, none: 1 },
      deletedByReplacementCount: 0,
      deletedCorrectedCount: 0,
    });
    expect(row?.resultWarnings).toStrictEqual([
      { kind: 'declared_type_not_requested', detail: [null] },
    ]);
    expect(row?.coverageGaps).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: '2020-10-31' },
      { eventTypeId: MEDIA_STORM, startOn: '2021-06-01', endOn: PERIOD_END },
      { eventTypeId: DISPUTE, endOn: PERIOD_END },
    ]);
  });

  it('[IMP-25] [IMP-26] [IMP-31] keeps each answer on a possible duplicate, naming the event recorded from the result, none for the same fact', async () => {
    await insertEventType(db, { id: ON_COURT, name: 'On court' });
    const dispute1 = await event(DAY_1, DISPUTE);
    const onCourt1 = await event(DAY_1, ON_COURT);
    const storm2 = await event(DAY_2);
    const dispute2 = await event(DAY_2, DISPUTE);
    const dispute3 = await event(DAY_3, DISPUTE);
    const onCourt3 = await event(DAY_3, ON_COURT);
    const stormSaved = await event(SAVED_DAY);
    const answers: readonly EventAnswer[] = [
      { position: 1, playerEventId: dispute1, answer: 'distinct_facts' },
      { position: 1, playerEventId: onCourt1, answer: 'distinct_facts' },
      { position: 2, playerEventId: storm2, answer: 'keep_as_distinct' },
      { position: 2, playerEventId: dispute2, answer: 'distinct_facts' },
      { position: 3, playerEventId: dispute3, answer: 'distinct_facts' },
      { position: 3, playerEventId: onCourt3, answer: 'same_fact' },
      // Answers on saved events that are no possible duplicate of these events.
      { position: 4, playerEventId: dispute1, answer: 'same_fact' },
      { position: 4, playerEventId: onCourt1, answer: 'distinct_facts' },
      { position: 5, playerEventId: dispute1, answer: 'same_fact' },
      { position: 6, playerEventId: stormSaved, answer: 'same_fact' },
    ];
    const computed = await computedOf(
      resultText({
        events: [fact(DAY_1), fact(DAY_2), fact(DAY_3), fact(DAY_4), fact(SAVED_DAY), fact(DAY_5)],
      }),
      { answers },
    );
    const [first, second, fourth, sixth] = [
      await event(DAY_1),
      await event(DAY_2),
      await event(DAY_4),
      await event(DAY_5),
    ];
    const recorded = new Map([
      [1, first],
      [2, second],
      [3, onCourt3],
      [4, fourth],
      [5, stormSaved],
      [6, sixth],
    ]);

    await save(computed, { recorded, answers });

    expect(await answerRows()).toStrictEqual([
      { resultPlayerEventId: first, existingPlayerEventId: dispute1, answer: 'distinct_facts' },
      { resultPlayerEventId: first, existingPlayerEventId: onCourt1, answer: 'distinct_facts' },
      { resultPlayerEventId: second, existingPlayerEventId: storm2, answer: 'keep_as_distinct' },
      { resultPlayerEventId: second, existingPlayerEventId: dispute2, answer: 'distinct_facts' },
      { resultPlayerEventId: null, existingPlayerEventId: onCourt3, answer: 'same_fact' },
    ]);
  });

  it('[IMP-37] [DSN-29] leaves no row for an event declined as sensitive data, nor for its duplicate in the result', async () => {
    const dispute = await event(DAY_1, DISPUTE);
    const answers: readonly EventAnswer[] = [
      { position: 1, playerEventId: dispute, answer: 'distinct_facts' },
    ];
    const computed = await computedOf(
      resultText({ events: [fact(DAY_1), fact(DAY_1), fact(DAY_2), fact(DAY_2)] }),
      { answers, declined: [1] },
    );
    const kept = await event(DAY_2);

    const events = new Map([
      [3, kept],
      [4, kept],
    ]);
    await save(computed, { recorded: events, answers });

    const rows = await outcomeRows();
    expect(rows).toHaveLength(computed.preview.events.length - 2);
    expect(
      rows.map(({ position, outcome, playerEventId }) => [position, outcome, playerEventId]),
    ).toStrictEqual([
      // Added with the warning that its duplicate cites the same link.
      [null, 'added_with_warning', kept],
      [null, 'duplicate_not_added', kept],
    ]);
    expect(await answerRows()).toStrictEqual([]);
  });

  it('[DSN-32] [IMP-15] writes no free text of the result but its limitations', async () => {
    const marker = 'Zyzzogeton';
    const text = `${marker} was seen.`;
    const link = `https://news.example.com/${marker}`;
    const source = { url: link, outlet: text, title: text, [PUBLICATION_DATE]: DAY_1 };
    const context = { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal', detail: text };
    const marked = { description: text, sources: [source], context };
    const computed = await computedOf(
      resultText({
        player: { id: B, name: text },
        [COVERED_TYPES]: [MEDIA_STORM, text],
        events: [
          fact(DAY_1, marked),
          fact(BEFORE_PERIOD, marked),
          fact(DAY_2, { ...marked, [EVENT_TYPE]: text, [PUBLIC_DATE]: text }),
        ],
        [UNVERIFIED_LEADS]: [
          { [EVENT_TYPE]: text, description: text, reason: text, [APPROXIMATE_PERIOD]: text },
        ],
        limitations: ['One archive was closed.'],
        notes: text,
      }),
    );
    const recorded = new Map([[1, await event(DAY_1)]]);

    const { importId } = await save(computed, { recorded });

    const row = await rowOf(importId);
    expect(row?.declaredLimitations).toStrictEqual(['One archive was closed.']);
    const written = JSON.stringify([row, await outcomeRows(), await answerRows()]);
    expect(written).not.toContain(marker);
  });

  it('[IMP-31] throws on an event that the caller did not record, writing nothing', async () => {
    await event(SAVED_DAY);
    const computed = await computedOf(resultText({ events: [fact(DAY_1), fact(SAVED_DAY)] }));
    const recorded = await event(DAY_1);

    await expect(save(computed, { recorded: new Map([[2, recorded]]) })).rejects.toThrow(
      'No event is recorded for the result event at position 1.',
    );
    await expect(save(computed, { recorded: new Map([[1, recorded]]) })).rejects.toThrow(
      'No event is recorded for the result event at position 2.',
    );
    expect(await outcomeRows()).toStrictEqual([]);
  });

  it('[IMP-11] [IMP-25] throws on an event that still awaits an answer or its split choice', async () => {
    await event(DAY_1, DISPUTE);
    const unanswered = await computedOf(resultText({ events: [fact(DAY_1)] }));
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, DISPUTE));
    await insertEventType(db, { id: ON_COURT, name: 'On court', splitFromTypeId: DISPUTE });
    const unchosen = await computedOf(
      resultText({ events: [fact(DAY_2, { [EVENT_TYPE]: DISPUTE })] }),
    );
    const recorded = new Map([[1, await event(DAY_2)]]);

    await expect(save(unanswered, { recorded })).rejects.toThrow(
      'The event at position 1 awaits an answer.',
    );
    await expect(save(unchosen, { recorded })).rejects.toThrow(
      'The event at position 1 awaits its split choice.',
    );
    expect([await outcomeRows(), await answerRows()]).toStrictEqual([[], []]);
  });
});
