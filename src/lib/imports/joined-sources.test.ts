import { eq } from 'drizzle-orm';
import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, eventTypes } from '@/lib/db';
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
  setOwnerParam,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { joinedSources, sourcesThatJoin } from './joined-sources';
import { check } from './preview';

import type { CheckDecisions, Preview } from './preview-content';
import type { CheckedSource, ExchangeDate } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const PLAYER = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
// The period that the request asks and the results declare covered.
const PERIOD_START = toIsoDate('2020-10-01');
const PERIOD_END = toIsoDate('2021-06-30');
// The days of CA-IMP-13: a saved event of 14 January 2021, the result's of the 15th.
const SAVED_DAY = '2021-01-14';
const RESULT_DAY = '2021-01-15';
// The default of `backtests.maxSourcesPerEvent`.
const MAX_SOURCES = 3;
const SAVED_ID = 7;
const DAYS_PER_WEEK = 7;
const MANY = 10;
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

/** The day `week` weeks after the start of the period, beyond any correspondence window of the others. */
const weekly = (week: number): string => addDays(PERIOD_START, DAYS_PER_WEEK * week);

const urlOf = (link: string): string => `https://news.example.com/${link}`;

/** A day of January 2021 as written, and its instant at the hour `atHour`, UTC. */
const january = (dayOfMonth: number): string => `2021-01-${String(dayOfMonth)}`;
const dated = (dayOfMonth: number): ExchangeDate => ({ kind: 'date', on: january(dayOfMonth) });
const timed = (dayOfMonth: number, atHour: number): ExchangeDate => ({
  kind: 'instant',
  on: january(dayOfMonth),
  at: Date.UTC(2021, 0, dayOfMonth, atHour),
  offsetMinutes: 0,
});

/** A source of the result that cites `link`, published at `publicationDate`. */
const source = (link: string, publicationDate: ExchangeDate): CheckedSource => ({
  position: 1,
  url: `${urlOf(link)}?utm_source=feed`,
  cleanedUrl: urlOf(link),
  outlet: undefined,
  title: undefined,
  publicationDate,
  dateWarning: undefined,
});

/** The sources of a saved event that cites `links`. */
const citing = (...links: readonly string[]): readonly Readonly<{ cleanedUrl: string }>[] =>
  links.map((link) => ({ cleanedUrl: urlOf(link) }));

/** The rank of a source in the order of CL-IMP-16, as a text: its day, then its instant, a day alone after every instant. */
const rankOf = ({ publicationDate }: CheckedSource): string =>
  `${publicationDate.on} ${publicationDate.kind === 'instant' ? String(publicationDate.at) : '~'}`;

/** The sources of `fresh` older than one that joins in their place: the one of the same link, or any when their link does not join. */
const passedOver = (
  fresh: readonly CheckedSource[],
  joining: readonly CheckedSource[],
): readonly CheckedSource[] =>
  fresh.filter((one) => {
    const sameLink = joining.filter(({ cleanedUrl }) => cleanedUrl === one.cleanedUrl);
    const rivals = sameLink.length === 0 ? joining : sameLink;
    return rivals.some((rival) => rankOf(rival) > rankOf(one));
  });

const anyLink = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');
const anyDate = fc.oneof(
  fc.integer({ min: 14, max: 16 }).map(dated),
  fc
    .record({ on: fc.integer({ min: 14, max: 16 }), at: fc.integer({ min: 0, max: 23 }) })
    .map(({ on, at }) => timed(on, at)),
);
const anySource = fc.tuple(anyLink, anyDate).map(([link, date]) => source(link, date));

describe('sourcesThatJoin', () => {
  it.each([
    { standing: 'at the maximum', saved: ['a', 'b', 'c'] },
    { standing: 'above the maximum', saved: ['a', 'b', 'c', 'd'] },
  ])('[IMP-26] [IMP-28] adds none of two older sources to an event $standing', ({ saved }) => {
    const older = [source('y', dated(14)), source('z', dated(15))];

    expect(sourcesThatJoin(citing(...saved), older, MAX_SOURCES)).toStrictEqual([]);
  });

  it('[IMP-26] [CL-IMP-16] fills the one place left with the oldest source', () => {
    const [later, oldest] = [source('y', dated(16)), source('z', dated(15))];

    expect(sourcesThatJoin(citing('a', 'b'), [later, oldest], MAX_SOURCES)).toStrictEqual([oldest]);
  });

  it('[IMP-26] [CL-IMP-16] cuts the sources of a new event to the oldest, up to the maximum', () => {
    const [first, second, third, fourth] = [13, 14, 15, 16].map((on) =>
      source(`of-${String(on)}`, dated(on)),
    );
    const candidates = [fourth, second, first, third].filter((one) => one !== undefined);

    expect(sourcesThatJoin([], candidates, MAX_SOURCES)).toStrictEqual([first, second, third]);
  });

  it('[IMP-26] [CL-IMP-14] [CL-IMP-16] never passes the maximum, repeats a link or joins one before an older one left out', () => {
    fc.assert(
      fc.property(
        fc.array(anyLink, { maxLength: 5 }),
        fc.array(anySource, { maxLength: 10 }),
        fc.integer({ min: 1, max: 5 }),
        (saved, candidates, maxSources) => {
          const joining = sourcesThatJoin(citing(...saved), candidates, maxSources);

          const links = joining.map(({ cleanedUrl }) => cleanedUrl);
          const savedLinks = citing(...saved).map(({ cleanedUrl }) => cleanedUrl);
          const total = saved.length + joining.length;
          expect(total).toBeLessThanOrEqual(Math.max(maxSources, saved.length));
          expect(new Set([...savedLinks, ...links]).size).toBe(
            new Set(savedLinks).size + links.length,
          );
          const fresh = candidates.filter(({ cleanedUrl }) => !savedLinks.includes(cleanedUrl));
          const leftOut = fresh.filter(({ cleanedUrl }) => !links.includes(cleanedUrl));
          expect(leftOut.length > 0 && total < maxSources).toBe(false);
          expect(passedOver(fresh, joining)).toStrictEqual([]);
        },
      ),
    );
  });
});

/** The saved historical event `SAVED_ID`, which cites `links`. */
const historical = (...links: readonly string[]): Parameters<typeof joinedSources>[0][number] => ({
  playerEventId: SAVED_ID,
  origin: 'historical',
  sources: citing(...links),
});

describe('joinedSources', () => {
  it("[IMP-26] [CL-IMP-13] [CL-IMP-16] joins the oldest links not yet cited of an event's duplicate and of the duplicate of that one, within the maximum", () => {
    const c = source('c', dated(14));
    const d = source('d', timed(14, 18));
    const duplicates = [
      {
        position: 1,
        of: { playerEventId: SAVED_ID },
        event: { sources: [source('a', dated(13)), source('b', dated(15)), c] },
      },
      { position: 2, of: { position: 1 }, event: { sources: [source('b', dated(15)), d] } },
    ];

    expect(joinedSources([historical('a')], duplicates, MAX_SOURCES)).toStrictEqual([
      { playerEventId: SAVED_ID, sources: [d, c] },
    ]);
  });

  it('[IMP-26] [CL-IMP-16] joins a link that two duplicates cite once, with its oldest date', () => {
    const older = source('b', dated(14));
    const duplicates = [source('b', dated(15)), older].map((one, at) => ({
      position: at + 1,
      of: { playerEventId: SAVED_ID },
      event: { sources: [one] },
    }));

    expect(joinedSources([historical('a')], duplicates, MAX_SOURCES)).toStrictEqual([
      { playerEventId: SAVED_ID, sources: [older] },
    ]);
  });

  it('[IMP-27] [CL-IMP-29] joins nothing to an event of another origin', () => {
    const event = { sources: [source('b', dated(14))] };
    const duplicates = [{ position: 1, of: { playerEventId: SAVED_ID }, event }];
    const detected = { ...historical('a'), origin: 'detected' as const };
    const calendar = { ...historical('a'), origin: 'calendar' as const };

    expect(joinedSources([detected], duplicates, MAX_SOURCES)).toStrictEqual([]);
    expect(joinedSources([calendar], duplicates, MAX_SOURCES)).toStrictEqual([]);
  });

  it('[IMP-26] [CL-IMP-38] joins nothing for the duplicate of an event of the result that is added, declined or kept distinct', () => {
    const event = { sources: [source('b', dated(14))] };

    expect(
      joinedSources([historical('a')], [{ position: 2, of: { position: 1 }, event }], MAX_SOURCES),
    ).toStrictEqual([]);
  });
});

describe('the sources attached of a preview', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  /** An event of a result of `typeId`, a media storm by default, citing each of `links` on its day. */
  type Fact = Readonly<{
    on: string;
    typeId?: string;
    links?: readonly string[];
    confidence?: string | undefined;
  }>;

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
    await insertPlayer(db, { source: 'p04' });
    const earlier = await insertRequest(db, {
      playerId: PLAYER,
      overrides: { status: 'imported', importedAt: new Date(START), createdOn: '2026-10-01' },
    });
    ({ id: importId } = await insertImport(db, { request: earlier }));
    const period = { startOn: PERIOD_START, endOn: PERIOD_END };
    ({ id: requestId, reference } = await insertRequest(db, {
      playerId: PLAYER,
      types: [MEDIA_STORM, DISPUTE].map((eventTypeId) => ({ eventTypeId, ...period })),
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves a historical event of the player on `on` that cites `links`, and gives its identifier. */
  async function saved(
    on: string,
    { links = [], eventTypeId = MEDIA_STORM }: { links?: string[]; eventTypeId?: string } = {},
  ): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    for (const [at, link] of links.entries()) {
      const url = urlOf(link);
      await insertEventSource(db, {
        playerEventId: id,
        overrides: { position: at + 1, url, cleanedUrl: url },
      });
    }
    return id;
  }

  /** The preview of a result of the request with one event per fact, by default citing a link of its own. */
  async function preview(
    facts: readonly Fact[],
    decisions: Partial<CheckDecisions> = {},
  ): Promise<Preview> {
    const text = JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: reference,
      player: { id: PLAYER },
      [COVERED_TYPES]: [MEDIA_STORM, DISPUTE],
      [COVERED_PERIOD]: { start: PERIOD_START, end: PERIOD_END },
      events: facts.map(({ on, typeId = MEDIA_STORM, links = [`new-${on}`], ...rest }) => ({
        [EVENT_TYPE]: typeId,
        [PUBLIC_DATE]: on,
        description: 'The press covers the player for two days.',
        sources: links.map((link) => ({
          url: `${urlOf(link)}?utm_source=feed`,
          outlet: 'Courtside Daily',
          title: 'A day of wide coverage',
          [PUBLICATION_DATE]: on,
        })),
        context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
        confidence: 'high',
        ...rest,
      })),
      [UNVERIFIED_LEADS]: [],
      limitations: [],
    });
    const checked = await check(db, {
      requestId,
      text,
      decisions: { ...NO_DECISION, ...decisions },
    });
    if (!checked.ok) {
      throw new Error(`The check refused the result: ${JSON.stringify(checked.error)}`);
    }
    return checked.value;
  }

  it('[CA-IMP-11] [IMP-22] [IMP-26] counts, beside the 3 duplicates of a result of 16 events, the one new link that joins, not a link already cited nor that of an event at the maximum', async () => {
    const [gaining, citingIt, full] = [weekly(13), weekly(14), weekly(15)];
    await saved(gaining, { links: ['first'] });
    await saved(citingIt, { links: ['known'] });
    await saved(full, { links: ['one', 'two', 'three'] });
    const facts: Fact[] = [
      ...Array.from({ length: 10 }, (_, week) => ({ on: weekly(week) })),
      { on: weekly(10), confidence: undefined },
      { on: weekly(11), confidence: undefined },
      { on: weekly(12), typeId: 'unknown-type' },
      { on: gaining },
      { on: citingIt, links: ['known'] },
      { on: full },
    ];

    const { tally } = await preview(facts);

    expect(tally).toMatchObject({
      added: 12,
      addedWithWarning: 2,
      duplicates: 3,
      sourcesAttached: 1,
      refused: 1,
    });
  });

  it('[CA-IMP-13] [IMP-26] counts the new source of the duplicate of a saved event, and none once the owner says "distinct events"', async () => {
    const playerEventId = await saved(SAVED_DAY, { links: ['first'] });
    const facts = [{ on: RESULT_DAY }];

    const joining = await preview(facts);
    const distinct = await preview(facts, {
      answers: [{ position: 1, playerEventId, answer: 'keep_as_distinct' }],
    });

    expect(joining.tally).toMatchObject({ added: 0, duplicates: 1, sourcesAttached: 1 });
    expect(distinct.tally).toMatchObject({ added: 1, duplicates: 0, sourcesAttached: 0 });
  });

  it('[IMP-26] counts within the maximum number of sources in force', async () => {
    await setOwnerParam(db, 'backtests.maxSourcesPerEvent', 2);
    await saved(SAVED_DAY, { links: ['first'] });

    const { tally } = await preview([{ on: RESULT_DAY, links: ['second', 'third'] }]);

    expect(tally).toMatchObject({ duplicates: 1, sourcesAttached: 1 });
  });

  it('[IMP-25] [IMP-26] counts the source of a possible duplicate only once the owner says that it is the same fact', async () => {
    const playerEventId = await saved(SAVED_DAY, { eventTypeId: DISPUTE });
    const facts = [{ on: RESULT_DAY }];

    const waiting = await preview(facts);
    const same = await preview(facts, {
      answers: [{ position: 1, playerEventId, answer: 'same_fact' }],
    });

    expect(waiting.tally).toMatchObject({ awaitingAnswers: 1, sourcesAttached: 0 });
    expect(same.tally).toMatchObject({ duplicates: 1, sourcesAttached: 1 });
  });

  it('[IMP-26] [CL-IMP-38] counts no source of the duplicate of an event of the result that is added, declined or kept distinct', async () => {
    const chain = [
      { on: RESULT_DAY, links: ['first', 'second'] },
      { on: RESULT_DAY, links: ['third'] },
    ];

    const added = await preview(chain);
    const declined = await preview(chain, { declined: [1] });
    const playerEventId = await saved(SAVED_DAY);
    const distinct = await preview(chain, {
      answers: [{ position: 1, playerEventId, answer: 'keep_as_distinct' }],
    });
    const joining = await preview(chain);

    expect(added.tally).toMatchObject({ added: 1, duplicates: 1, sourcesAttached: 0 });
    expect(declined.tally).toMatchObject({ notRecorded: 1, duplicates: 1, sourcesAttached: 0 });
    expect(distinct.tally).toMatchObject({ added: 1, duplicates: 1, sourcesAttached: 0 });
    expect(joining.tally).toMatchObject({ added: 0, duplicates: 2, sourcesAttached: 3 });
  });

  it('[IMP-29] [IMP-26] counts no source for a saved event that the replacement deletes', async () => {
    await saved(SAVED_DAY);

    const { mode, tally } = await preview([{ on: RESULT_DAY }], { mode: 'replacement' });

    expect(mode).toBe('replacement');
    expect(tally).toMatchObject({ added: 1, duplicates: 0, sourcesAttached: 0 });
  });

  it('[IMP-11] [TAX-30] [IMP-26] counts no source of an event that awaits its split choice', async () => {
    await saved(SAVED_DAY, { eventTypeId: DISPUTE });
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, DISPUTE));
    await insertEventType(db, {
      id: 'dispute-on-court',
      name: 'On court',
      splitFromTypeId: DISPUTE,
    });

    const { tally } = await preview([{ on: RESULT_DAY, typeId: DISPUTE }]);

    expect(tally).toMatchObject({ awaitingSplitChoice: 1, duplicates: 0, sourcesAttached: 0 });
  });

  it('[IMP-22] [IMP-26] sends as many statements for ten duplicates as for one', async () => {
    const days = Array.from({ length: MANY }, (_, week) => weekly(week));
    for (const on of days) {
      await saved(on, { links: [`first-${on}`] });
    }
    const facts = days.map((on) => ({ on }));
    const statements: string[] = [];
    Object.assign(db._.session, {
      logger: {
        logQuery: (query: string) => {
          statements.push(query);
        },
      },
    });

    const one = await preview(facts.slice(0, 1));
    const sentForOne = statements.length;
    const ten = await preview(facts);

    expect(one.tally).toMatchObject({ duplicates: 1, sourcesAttached: 1 });
    expect(ten.tally).toMatchObject({ duplicates: MANY, sourcesAttached: MANY });
    expect(sentForOne).toBeGreaterThan(0);
    expect(statements.length - sentForOne).toBe(sentForOne);
  });
});
