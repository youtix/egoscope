import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { get } from '@/lib/backtests';
import {
  createTestDatabase,
  eventImportWarnings,
  events,
  eventSources,
  eventTypes,
  eventTypeStatusChanges,
  typeSheetVersions,
} from '@/lib/db';
import { eventsOfPlayer, matchesWithdrawalFingerprint, withdrawnEventCount } from '@/lib/events';
import { getParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  ledgerEntryCounts,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, now, toEpochMs, toIsoDate } from '@/lib/time';

import { check } from './preview';
import { readAndTie } from './preview-tie';
import { recordEvents } from './save-events';

import type { CheckDecisions, Preview } from './preview-content';
import type { Database, Transaction } from '@/lib/db';
import type { FingerprintSubject, HistoricalEvent } from '@/lib/events';
import type { IsoDate } from '@/lib/time';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const PLAYER = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
const TYPES = [MEDIA_STORM, DISPUTE, RUMOR];
// The period that the request asks and the results declare covered.
const PERIOD_START = toIsoDate('2020-10-01');
const PERIOD = { startOn: PERIOD_START, endOn: '2021-06-30' };
// The days of CA-IMP-13: a saved event of 14 January 2021, the result's of the 15th.
const SAVED_DAY = toIsoDate('2021-01-14');
const RESULT_DAY = toIsoDate('2021-01-15');
// The clock time and the offset of the timed values, in Paris in winter: 08:00 in UTC.
const AT_NINE = 'T09:00+01:00';
const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

/** The links that an event cites, in the order of its list, each with its publication date as written. */
type Cited = Readonly<Record<string, string>>;
/** An event of a pasted result, a media storm that cites a link of its own by default. */
type Fact = Readonly<{ on: string; typeId?: string; cites?: Cited; rest?: object }>;
type Recorded = Awaited<ReturnType<typeof recordEvents>> & Readonly<{ preview: Preview }>;

const urlOf = (link: string): string => `https://news.example.com/${link}`;
const linkOf = (cleanedUrl: string): string => cleanedUrl.slice(urlOf('').length);

const linksOf = ({ sources }: HistoricalEvent): readonly string[] =>
  sources.map(({ cleanedUrl }) => linkOf(cleanedUrl));
/** The events that the shared-link warnings of an event name. */
const namedBy = ({ importWarnings }: HistoricalEvent): readonly (number | null)[] =>
  importWarnings.map(({ relatedPlayerEventId }) => relatedPlayerEventId);

/** The event that the result's event at `position` became or duplicates; none has the identifier 0. */
const idAt = ({ recorded }: Recorded, position: number): number => recorded.get(position) ?? 0;

/** The day `week` weeks after the start of the period, beyond any correspondence window of the others. */
const weekly = (week: number): IsoDate => addDays(PERIOD_START, 7 * week);

/** A media storm of the player on `reference`, as the withdrawal ledger sees it. */
const storm = (reference: FingerprintSubject['reference']): FingerprintSubject => ({
  playerId: PLAYER,
  eventTypeId: MEDIA_STORM,
  reference,
});

/** A JSON text with its keys in the snake case of format 1.0, which object literals cannot spell. */
const withFormatKeys = (json: string): string =>
  json.replaceAll(/"[a-z]+(?:[A-Z][a-z]+)+":/gu, (key) =>
    key.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`),
  );

/** The text of a result of format 1.0 for the request `reference`, each source under its link with a tracking parameter. */
function resultText(reference: string, facts: readonly Fact[]): string {
  const result = {
    format: 'egoscope-backtest',
    formatVersion: '1.0',
    requestReference: reference,
    player: { id: PLAYER },
    coveredTypes: TYPES,
    coveredPeriod: { start: PERIOD.startOn, end: PERIOD.endOn },
    events: facts.map(({ on, typeId = MEDIA_STORM, cites, rest }, index) => ({
      eventType: typeId,
      publicDate: on,
      description: 'The press covers the player for two days.',
      sources: Object.entries(cites ?? { [`own-${String(index + 1)}`]: on }).map(
        ([link, publicationDate]) => ({
          url: `${urlOf(link)}?utm_source=feed`,
          outlet: 'Courtside Daily',
          title: 'A day of wide coverage',
          publicationDate,
        }),
      ),
      context: { injuryReturn: 'no', gameStakes: 'normal' },
      confidence: 'high',
      ...rest,
    })),
    unverifiedLeads: [],
    limitations: [],
  };
  return withFormatKeys(JSON.stringify(result));
}

/** Notes in `statements` every statement that `tx` sends from now on. */
function recordStatements(tx: Transaction, statements: string[]): void {
  const logQuery = (query: string): void => {
    statements.push(query);
  };
  Object.assign(tx._.session, { logger: { logQuery } });
}

describe('the events of a checked result', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Computed = Parameters<typeof recordEvents>[1]['computed'];
  let db: Database;
  let requestId: number;
  let reference: string;
  let earlierImportId: number;
  let importId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    await insertPlayer(db, { source: 'p04' });
    const earlier = await insertRequest(db, { playerId: PLAYER });
    ({ id: earlierImportId } = await insertImport(db, { request: earlier }));
    const request = await insertRequest(db, {
      playerId: PLAYER,
      types: TYPES.map((eventTypeId) => ({ eventTypeId, ...PERIOD })),
    });
    ({ id: requestId, reference } = request);
    ({ id: importId } = await insertImport(db, { request, covered: [] }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves a historical event of the player on `on` that cites `links`, all published that day. */
  async function saved(
    on: string,
    { links = [], eventTypeId = MEDIA_STORM }: { links?: string[]; eventTypeId?: string } = {},
  ): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: earlierImportId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    for (const [index, link] of links.entries()) {
      await insertEventSource(db, {
        playerEventId: id,
        overrides: {
          position: index + 1,
          cleanedUrl: urlOf(link),
          publicationDateOn: on,
          addedByImportId: earlierImportId,
        },
      });
    }
    return id;
  }

  /** The computed preview of a pasted result, built from its text as the save builds it. */
  async function computedOf(
    facts: readonly Fact[],
    decisions: Partial<CheckDecisions> = {},
  ): Promise<Computed> {
    const text = resultText(reference, facts);
    const input = { requestId, text, decisions: { ...NO_DECISION, ...decisions } };
    const checked = await check(db, input);
    const request = await get(db, requestId, now());
    if (request === null || !checked.ok) {
      throw new Error(`The check refused the result: ${JSON.stringify(checked)}`);
    }
    const maxMegabytes = await getParam(db, 'imports.maxPastedTextMegabytes');
    const tied = await readAndTie(db, request, { text, maxMegabytes });
    if (!tied.ok) {
      throw new Error(`The result is not tied: ${JSON.stringify(tied.error)}`);
    }
    const { result, requestedIds } = tied.value;
    return { preview: checked.value, result, requestedIds };
  }

  /** Records the events of a pasted result as the save does, with the preview they come from. */
  async function record(
    facts: readonly Fact[],
    decisions: Partial<CheckDecisions> = {},
  ): Promise<Recorded> {
    const computed = await computedOf(facts, decisions);
    const outcome = await db.transaction(async (tx) => recordEvents(tx, { importId, computed }));
    return { ...outcome, preview: computed.preview };
  }

  /** The historical events of the player, in the order recorded. */
  async function historical(): Promise<readonly HistoricalEvent[]> {
    const recorded = await eventsOfPlayer(db, PLAYER);
    return recorded.filter((event) => event.origin === 'historical');
  }

  /** The links that each historical event cites, in their order, by event. */
  async function citedLinks(): Promise<Readonly<Record<number, readonly string[]>>> {
    const recorded = await historical();
    return Object.fromEntries(recorded.map((event) => [event.playerEventId, linksOf(event)]));
  }

  it('[CA-IMP-13] [IMP-26] adds no event for the duplicate of a saved one, and attaches its new source to it', async () => {
    const id = await saved(SAVED_DAY, { links: ['first'] });

    const outcome = await record([{ on: RESULT_DAY, cites: { fresh: RESULT_DAY } }]);

    expect(outcome.recorded).toStrictEqual(new Map([[1, id]]));
    expect(outcome.sourcesWritten).toBe(1);
    expect(outcome.preview.tally.sourcesAttached).toBe(1);
    await expect(historical()).resolves.toMatchObject([
      {
        playerEventId: id,
        referenceDate: { on: SAVED_DAY },
        sources: [
          { position: 1, cleanedUrl: urlOf('first'), addedByImportId: earlierImportId },
          { position: 2, cleanedUrl: urlOf('fresh'), addedByImportId: importId },
        ],
      },
    ]);
  });

  it('[CA-IMP-13] [IMP-26] adds the event with its own source once the owner says "distinct events"', async () => {
    const id = await saved(SAVED_DAY, { links: ['first'] });

    const outcome = await record([{ on: RESULT_DAY, cites: { fresh: RESULT_DAY } }], {
      answers: [{ position: 1, playerEventId: id, answer: 'keep_as_distinct' }],
    });

    const added = idAt(outcome, 1);
    expect(added).not.toBe(id);
    expect(outcome.sourcesWritten).toBe(1);
    await expect(citedLinks()).resolves.toStrictEqual({ [id]: ['first'], [added]: ['fresh'] });
  });

  it('[IMP-26] [IMP-28] [CL-IMP-16] adds no link twice, none beyond the maximum, and the oldest of two when one fits, no saved source leaving', async () => {
    const citing = await saved(weekly(1), { links: ['known'] });
    const full = await saved(weekly(3), { links: ['one', 'two', 'three'] });
    const roomForOne = await saved(weekly(5), { links: ['four', 'five'] });

    const outcome = await record([
      { on: weekly(1), cites: { known: weekly(1) } },
      { on: weekly(3), cites: { older: addDays(weekly(3), -1) } },
      {
        on: weekly(5),
        cites: { untimed: weekly(5), timed: `${weekly(5)}${AT_NINE}` },
      },
    ]);

    await expect(citedLinks()).resolves.toStrictEqual({
      [citing]: ['known'],
      [full]: ['one', 'two', 'three'],
      [roomForOne]: ['timed', 'four', 'five'],
    });
    expect(outcome.sourcesWritten).toBe(1);
    expect(outcome.preview.tally.sourcesAttached).toBe(1);
  });

  it('[IMP-26] [CL-IMP-13] [CL-IMP-38] attaches to the saved event the source of a duplicate of its duplicate, and counts every source written', async () => {
    const id = await saved(SAVED_DAY, { links: ['first'] });
    const later = addDays(RESULT_DAY, 1);

    const outcome = await record([
      { on: RESULT_DAY, cites: { second: RESULT_DAY } },
      { on: later, cites: { third: later } },
      { on: weekly(1), cites: { apart: weekly(1), aside: weekly(1) } },
    ]);

    const added = idAt(outcome, 3);
    expect(outcome.preview.events[1]).toMatchObject({ of: { position: 1 } });
    expect([idAt(outcome, 1), idAt(outcome, 2)]).toStrictEqual([id, id]);
    await expect(citedLinks()).resolves.toStrictEqual({
      [id]: ['first', 'second', 'third'],
      [added]: ['apart', 'aside'],
    });
    expect(outcome.preview.tally.sourcesAttached).toBe(2);
    expect(outcome.sourcesWritten).toBe(4);
  });

  it('[IMP-14] [IMP-19] [CL-IMP-02] [CL-IMP-09] [CL-IMP-16] records an event with its date, its sources from the oldest and its warnings', async () => {
    const dayBefore = addDays(SAVED_DAY, -1);

    const outcome = await record([
      {
        on: `${SAVED_DAY}${AT_NINE}`,
        cites: {
          untimed: SAVED_DAY,
          // A space in place of the T: the date reads with a warning on its source.
          timed: `${SAVED_DAY} 09:00+01:00`,
          oldest: dayBefore,
        },
        rest: { confidence: undefined, unverifiedNote: 'He may have left early.' },
      },
    ]);

    const instant = Date.UTC(2021, 0, 14, 8);
    const timed = { on: SAVED_DAY, at: instant, offsetMinutes: 60 };
    const [event] = await historical();
    expect(event).toMatchObject({
      playerEventId: idAt(outcome, 1),
      eventTypeId: MEDIA_STORM,
      referenceDate: timed,
      description: 'The press covers the player for two days.',
      researchConfidence: 'low',
      unverifiedNote: 'He may have left early.',
      precedence: 'to_verify',
      typeLinkMark: null,
      originImportId: importId,
      sources: [
        { cleanedUrl: urlOf('oldest'), publicationDate: { on: dayBefore, at: null } },
        {
          url: `${urlOf('timed')}?utm_source=feed`,
          cleanedUrl: urlOf('timed'),
          publicationDate: timed,
        },
        { cleanedUrl: urlOf('untimed'), publicationDate: { on: SAVED_DAY, at: null } },
      ],
      importWarnings: [
        { kind: 'non_standard_date', relatedPosition: 2, importId },
        { kind: 'confidence_defaulted', relatedPosition: null, importId },
      ],
    });
  });

  it('[IMP-26] [CL-IMP-16] keeps the oldest sources of a new event and of its duplicates, within the maximum', async () => {
    const [before, after] = [addDays(RESULT_DAY, -1), addDays(RESULT_DAY, 1)];

    const outcome = await record([
      { on: RESULT_DAY, cites: { newest: after, second: RESULT_DAY, third: RESULT_DAY } },
      { on: RESULT_DAY, cites: { oldest: before } },
    ]);

    const added = idAt(outcome, 1);
    expect(idAt(outcome, 2)).toBe(added);
    await expect(citedLinks()).resolves.toStrictEqual({ [added]: ['oldest', 'second', 'third'] });
    expect(outcome.sourcesWritten).toBe(3);
  });

  it('[TAX-25] [IMP-30] [CL-IMP-21] keeps the sheet of the absorbed type when the merge does not cover the union, and marks that event alone to requalify', async () => {
    const mergedAt = new Date(START - 1);
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      createdAt: mergedAt,
      kind: 'merge',
      mergeCoversUnion: false,
      content: {},
    });
    await db
      .update(eventTypes)
      .set({
        status: 'withdrawn',
        withdrawalReasonKind: 'merged_into',
        mergedIntoTypeId: MEDIA_STORM,
      })
      .where(eq(eventTypes.id, DISPUTE));
    await db.insert(eventTypeStatusChanges).values({
      eventTypeId: DISPUTE,
      changedAt: mergedAt,
      fromStatus: 'validated',
      toStatus: 'withdrawn',
    });

    await record([{ on: weekly(1) }, { on: weekly(3), typeId: DISPUTE }]);

    await expect(historical()).resolves.toMatchObject([
      { eventTypeId: MEDIA_STORM, sheetEventTypeId: MEDIA_STORM, typeLinkMark: null },
      { eventTypeId: MEDIA_STORM, sheetEventTypeId: DISPUTE, typeLinkMark: 'to_requalify' },
    ]);
  });

  it('[IMP-17] names once each other event recorded under a shared link, a saved one included, and never the event itself', async () => {
    const id = await saved(weekly(5));
    const later = weekly(6);

    const outcome = await record([
      { on: weekly(1), cites: { common: weekly(1) } },
      { on: weekly(1), cites: { common: weekly(1) } },
      { on: weekly(5), cites: { reprise: later } },
      { on: weekly(3), typeId: DISPUTE, cites: { common: later, reprise: later } },
    ]);

    const [first, dispute] = [idAt(outcome, 1), idAt(outcome, 4)];
    const recorded = await historical();
    expect(recorded.map((event) => [event.playerEventId, namedBy(event)])).toStrictEqual([
      [id, []],
      [first, [dispute]],
      [dispute, [first, id]],
    ]);
  });

  it('[IMP-23] records each verdict on the source its event cites at that position, and none for a source cut', async () => {
    // More sources than the result cites: all of them are drawn.
    await setOwnerParam(db, 'imports.spotCheckSources', 10);
    const [before, after] = [addDays(RESULT_DAY, -1), addDays(RESULT_DAY, 1)];

    await record(
      [
        { on: weekly(1), cites: { later: addDays(weekly(1), 1), sooner: weekly(1) } },
        { on: RESULT_DAY, cites: { own: RESULT_DAY, kept: RESULT_DAY, cut: after } },
        { on: RESULT_DAY, cites: { joining: before } },
      ],
      {
        verdicts: [
          { position: 1, sourcePosition: 2, verdict: 'inconsistent' },
          { position: 2, sourcePosition: 1, verdict: 'consistent' },
          { position: 2, sourcePosition: 3, verdict: 'inaccessible' },
        ],
      },
    );

    const rows = await db.select().from(eventSources);
    const verdicts = rows.map((row) => [linkOf(row.cleanedUrl), row.spotCheckVerdict]);
    expect(Object.fromEntries(verdicts)).toStrictEqual({
      later: null,
      sooner: 'inconsistent',
      joining: null,
      own: 'consistent',
      kept: null,
    });
  });

  it('[IMP-37] [CL-DSN-04] leaves nothing of a declined event nor of its duplicate, and counts the decline alone', async () => {
    const outcome = await record(
      [
        { on: weekly(1), cites: { common: weekly(1) } },
        { on: weekly(1), cites: { extra: weekly(1) } },
        { on: weekly(3), typeId: DISPUTE, cites: { common: weekly(3) } },
      ],
      { declined: [1] },
    );

    const other = idAt(outcome, 3);
    expect(outcome.recorded).toStrictEqual(new Map([[3, other]]));
    expect(outcome.sourcesWritten).toBe(1);
    await expect(citedLinks()).resolves.toStrictEqual({ [other]: ['common'] });
    await expect(db.$count(eventImportWarnings)).resolves.toBe(0);
    await expect(withdrawnEventCount(db)).resolves.toBe(1);
  });

  it('[IMP-37] [CL-DSN-06] [CL-IMP-28] erases the fingerprints of the flagged events recorded, one kept as distinct included, and none for one left out', async () => {
    const [plain, distinct, leftOut] = [weekly(1), weekly(3), weekly(5)];
    const sameType = await saved(distinct);
    const sameFact = await saved(leftOut, { eventTypeId: DISPUTE });
    const subjects = [addDays(plain, 1), distinct, leftOut].map((day) => storm(day));
    for (const subject of subjects) {
      await insertWithdrawalFingerprint(db, subject);
    }

    const outcome = await record([{ on: plain }, { on: distinct }, { on: leftOut }], {
      answers: [
        { position: 2, playerEventId: sameType, answer: 'keep_as_distinct' },
        { position: 3, playerEventId: sameFact, answer: 'same_fact' },
      ],
    });

    expect(outcome.preview.tally).toMatchObject({ added: 2, flagged: 2, duplicates: 1 });
    await expect(matchesWithdrawalFingerprint(db, subjects)).resolves.toStrictEqual([
      'none',
      'none',
      'exact',
    ]);
    await expect(withdrawnEventCount(db)).resolves.toBe(0);
  });

  it('[CL-DSN-06] erases the fingerprint of a timed event by its instant, whose day differs from the date written', async () => {
    await setOwnerParam(db, 'imports.duplicateMaxDateGapDays', 0);
    await insertWithdrawalFingerprint(db, storm(RESULT_DAY));

    // 14 January at 23:30 in UTC−5 is already the 15th in Paris.
    const outcome = await record([{ on: `${SAVED_DAY}T23:30-05:00` }]);

    expect(outcome.preview.tally.flagged).toBe(1);
    await expect(ledgerEntryCounts(db)).resolves.toMatchObject({ fingerprints: 0 });
  });

  it('[IMP-27] [CL-IMP-16] adds nothing and writes no source for the duplicate of a detected event, which stays unchanged beside a calendar-derived one', async () => {
    const games = await insertLeagueSeason(db, '2024-25');
    const [derivedGameId] = games.values();
    await insertCalendarType(db);
    const { id } = await insertDetectedEvent(db, {
      playerId: PLAYER,
      overrides: { referenceAt: new Date(Date.UTC(2021, 0, 15, 8)) },
    });
    await db.insert(events).values({
      playerId: PLAYER,
      eventTypeId: 'birthday',
      sheetEventTypeId: 'birthday',
      sheetVersionNumber: 1,
      origin: 'calendar',
      referenceDateOn: RESULT_DAY,
      description: 'The player plays on his birthday.',
      derivedGameId,
    });
    const before = await db.select().from(events).orderBy(asc(events.id));

    const outcome = await record([{ on: RESULT_DAY }]);

    const after = await db.select().from(events).orderBy(asc(events.id));
    expect(before).toHaveLength(2);
    expect(after).toStrictEqual(before);
    expect(outcome).toMatchObject({ recorded: new Map([[1, id]]), sourcesWritten: 0 });
    await expect(citedLinks()).resolves.toStrictEqual({});
  });

  it('[IMP-19] sends as many statements for 30 new events as for 3', async () => {
    const facts = Array.from({ length: 30 }, (_, week) => ({ on: weekly(week) }));
    const three = await computedOf(facts.slice(0, 3));
    const thirty = await computedOf(facts);
    const sentFor = async (computed: Computed): Promise<number> => {
      const statements: string[] = [];
      await db.transaction(async (tx) => {
        recordStatements(tx, statements);
        await recordEvents(tx, { importId, computed });
      });
      return statements.length;
    };

    const sentForThree = await sentFor(three);

    expect(sentForThree).toBeGreaterThan(0);
    await expect(sentFor(thirty)).resolves.toBe(sentForThree);
    await expect(db.$count(events)).resolves.toBe(33);
  });

  it('[IMP-11] [IMP-25] throws, and writes nothing, while an event awaits an answer or its split choice', async () => {
    await saved(SAVED_DAY, { eventTypeId: RUMOR });

    await expect(record([{ on: weekly(1) }, { on: RESULT_DAY }])).rejects.toThrow('has answered');
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, DISPUTE));
    await insertEventType(db, { id: 'dispute-on-court', splitFromTypeId: DISPUTE });
    const toSplit = { on: weekly(3), typeId: DISPUTE };
    await expect(record([{ on: weekly(1) }, toSplit])).rejects.toThrow('has answered');

    await expect(db.$count(events)).resolves.toBe(1);
  });

  it('[IMP-19] throws, and writes nothing, for a text that the events refuse, since the check judged every text', async () => {
    const description = 'The press covers the player for two days. '.repeat(3);
    const computed = await computedOf([{ on: weekly(1), rest: { description } }]);
    await setOwnerParam(db, 'events.maxDescriptionLength', 80);

    const saving = db.transaction(async (tx) => recordEvents(tx, { importId, computed }));

    await expect(saving).rejects.toThrow('A checked event was refused at its save');
    await expect(db.$count(events)).resolves.toBe(0);
  });
});
