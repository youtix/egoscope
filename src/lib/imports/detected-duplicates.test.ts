import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleAttachments,
  articles,
  cases,
  createTestDatabase,
  events,
  eventSources,
  trackedCases,
} from '@/lib/db';
import { eventsOfPlayer } from '@/lib/events';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertAwaitingCaseWithEvent,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertTrackedCase,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, gameDayStart, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { detectedSources } from './detected-duplicates';
import { check } from './preview';
import { save } from './save';

import type { CheckDecisions, Preview } from './preview-content';
import type { SaveInput } from './save-judgment';
import type { SaveConfirmations } from './save-refusals';
import type { Database } from '@/lib/db';
import type { DetectedEvent } from '@/lib/events';

const START = toEpochMs(Date.UTC(2026, 6, 1, 9));
const HOUR_MS = 3_600_000;
const PLAYER = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const TYPES = [MEDIA_STORM, DISPUTE];
const PERIOD = { startOn: '2026-01-01', endOn: '2026-06-30' };
// The days of CA-IMP-26: the reference date of a detected event, and the result's public date.
const REFERENCE_DAY = '2026-03-01';
const RESULT_DAY = '2026-03-02';
// A day beyond any correspondence window of the two.
const FAR_DAY = '2026-05-15';
const LINK = 'https://news.example.com/locker-room';
const TRACKED_LINK = `${LINK}?utm_source=feed`;
const OWNER_LINK = 'https://daily.example.org/practice';
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const UNVERIFIED_LEADS = 'unverified_leads';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';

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
const DETECTED = { detectedStatus: 'detected' } as const;
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'old_fact',
  dismissedAt: new Date(START),
} as const;

// The two states of a detected event, each a candidate.
const STATES = [
  { status: 'detected', state: DETECTED },
  { status: 'dismissed', state: DISMISSED },
];

/** The first instant of `day` in US Eastern time, on the same day in UTC. */
const startOf = (day: string): Date => new Date(gameDayStart(toIsoDate(day)));

/** What the preview says of each event: the saved event it duplicates, or its possible duplicates. */
const matchesOf = ({ events: previewed }: Preview) =>
  previewed.map((event) => {
    if (event.outcome === 'duplicate_not_added') {
      return event.of;
    }
    return 'eventTypeId' in event
      ? { from: event.keptDistinctFrom, possible: event.possibleDuplicates }
      : event.outcome;
  });

describe('the detected events of an import', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  /** An event of a pasted result, a media storm that cites a link of its own by default. */
  type Fact = Readonly<{ on: string; link?: string }>;
  let db: Database;
  let reference: string;
  let requestId: number;
  let earlierImportId: number;
  let pressSourceId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertPlayer(db, { source: 'p04' });
    const overrides = { status: 'imported', importedAt: new Date(START) } as const;
    const earlier = await insertRequest(db, { playerId: PLAYER, overrides });
    ({ id: earlierImportId } = await insertImport(db, { request: earlier, covered: [] }));
    const types = TYPES.map((eventTypeId) => ({ eventTypeId, ...PERIOD }));
    ({ id: requestId, reference } = await insertRequest(db, { playerId: PLAYER, types }));
    ({ id: pressSourceId } = await insertPressSource(db));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected event of the player, of `eventTypeId`, whose reference date is the start of `day`. */
  async function detected(
    day: string,
    overrides: Partial<typeof events.$inferInsert> = {},
    eventTypeId = MEDIA_STORM,
  ): Promise<number> {
    const { id } = await insertDetectedEvent(db, {
      playerId: PLAYER,
      overrides: {
        eventTypeId,
        sheetEventTypeId: eventTypeId,
        referenceAt: startOf(day),
        ...overrides,
      },
    });
    return id;
  }

  /** A historical media storm of the player on `day`. */
  async function historical(day: string): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: earlierImportId,
      overrides: { referenceDateOn: day },
    });
    return id;
  }

  /** Attaches to the detected event `playerEventId` an article under `link`, published on `day`. */
  async function attach(playerEventId: number, link: string, day: string): Promise<void> {
    const { id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: {
        link,
        outletName: 'Hoops Wire',
        title: `Seen on ${day}`,
        retainedPublishedAt: startOf(day),
      },
    });
    const part = await insertArticlePart(db, { articleId, playerId: PLAYER });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const { id: classificationFactId } = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { outcome: 'attached', notRelevantReason: null },
    });
    await insertArticleAttachment(db, { articleId, playerEventId, classificationFactId });
  }

  /** Adds to the detected event `playerEventId` a source of the owner, published on `day`. */
  async function addSource(playerEventId: number, day: string): Promise<void> {
    await insertEventSource(db, {
      playerEventId,
      overrides: {
        url: `${OWNER_LINK}?utm_source=mail`,
        cleanedUrl: OWNER_LINK,
        outlet: null,
        title: null,
        publicationDateOn: day,
        publicationAt: startOf(day),
        publicationPrecision: 'exact',
      },
    });
  }

  /** The detected events of the player, as the event record gives them. */
  async function detectedEvents(): Promise<readonly DetectedEvent[]> {
    const recorded = await eventsOfPlayer(db, PLAYER);
    return recorded.filter((event) => event.origin === 'detected');
  }

  /** Every row of the detected events, of their articles and sources, and of their cases. */
  async function detectedRows() {
    const ofDetected = eq(events.origin, 'detected');
    return {
      events: await db.select().from(events).where(ofDetected).orderBy(asc(events.id)),
      sources: await db
        .select({ source: eventSources })
        .from(eventSources)
        .innerJoin(events, eq(events.id, eventSources.playerEventId))
        .where(ofDetected)
        .orderBy(asc(eventSources.id)),
      attachments: await db.select().from(articleAttachments).orderBy(asc(articleAttachments.id)),
      articles: await db.select().from(articles).orderBy(asc(articles.id)),
      cases: await db.select().from(cases).orderBy(asc(cases.id)),
      trackedCases: await db.select().from(trackedCases).orderBy(asc(trackedCases.caseId)),
    };
  }

  /** The preview of a pasted result that holds `facts`, and the save that confirms it. */
  async function pasted(
    facts: readonly Fact[],
    decided: Partial<CheckDecisions> = {},
  ): Promise<Readonly<{ preview: Preview; input: SaveInput }>> {
    const text = JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: reference,
      player: { id: PLAYER },
      [COVERED_TYPES]: TYPES,
      [COVERED_PERIOD]: { start: PERIOD.startOn, end: PERIOD.endOn },
      events: facts.map(({ on, link }, index) => ({
        [EVENT_TYPE]: MEDIA_STORM,
        [PUBLIC_DATE]: on,
        description: 'The press covers the player for two days.',
        sources: [
          {
            url: link ?? `https://press.example/own-${String(index + 1)}`,
            outlet: 'Courtside Daily',
            title: 'A day of wide coverage',
            [PUBLICATION_DATE]: on,
          },
        ],
        confidence: 'high',
      })),
      [UNVERIFIED_LEADS]: [],
      limitations: [],
    });
    const input = { requestId, text, decisions: { ...NO_DECISION, ...decided } };
    const checked = await check(db, input);
    if (!checked.ok) {
      throw new Error(`The result is refused: ${JSON.stringify(checked.error)}`);
    }
    const { digest: shownDigest, replacement } = checked.value;
    const confirmations = { ...NOTHING_CONFIRMED, replacement };
    return { preview: checked.value, input: { ...input, shownDigest, confirmations } };
  }

  const saving = async (input: SaveInput) => db.transaction(async (tx) => save(tx, input));

  describe('detectedSources', () => {
    it('[IMP-27] [DET-48] gives the articles by publication, then the sources of the owner, numbered from 1, each link cleaned', async () => {
      const id = await detected(REFERENCE_DAY);
      const other = await detected(FAR_DAY);
      await attach(id, 'https://wire.example/late', '2026-03-03');
      await attach(id, TRACKED_LINK, REFERENCE_DAY);
      await attach(other, 'https://wire.example/other', REFERENCE_DAY);
      await addSource(id, '2026-02-28');

      const sources = await detectedSources(db, await detectedEvents());

      expect(sources.get(id)).toStrictEqual([
        {
          position: 1,
          url: TRACKED_LINK,
          cleanedUrl: LINK,
          outlet: 'Hoops Wire',
          title: `Seen on ${REFERENCE_DAY}`,
          publishedAt: startOf(REFERENCE_DAY).getTime(),
        },
        {
          position: 2,
          url: 'https://wire.example/late',
          cleanedUrl: 'https://wire.example/late',
          outlet: 'Hoops Wire',
          title: 'Seen on 2026-03-03',
          publishedAt: startOf('2026-03-03').getTime(),
        },
        {
          position: 3,
          url: `${OWNER_LINK}?utm_source=mail`,
          cleanedUrl: OWNER_LINK,
          outlet: null,
          title: null,
          publishedAt: startOf('2026-02-28').getTime(),
        },
      ]);
      expect(sources.get(other)).toMatchObject([
        { position: 1, url: 'https://wire.example/other' },
      ]);
    });

    it('[IMP-27] sends one statement for three events, and none for an empty list', async () => {
      const ids = [
        await detected(REFERENCE_DAY),
        await detected(RESULT_DAY),
        await detected(FAR_DAY),
      ];
      const listed = await detectedEvents();
      const statements: string[] = [];
      const logQuery = (query: string): void => {
        statements.push(query);
      };
      Object.assign(db._.session, { logger: { logQuery } });

      await expect(detectedSources(db, [])).resolves.toStrictEqual(new Map());
      expect(statements).toHaveLength(0);
      await expect(detectedSources(db, listed)).resolves.toStrictEqual(
        new Map(ids.map((id) => [id, []])),
      );
      expect(statements).toHaveLength(1);
    });
  });

  it.each([
    { by: 'its type and date', fact: { on: RESULT_DAY }, state: DETECTED },
    { by: 'the link of an article', fact: { on: FAR_DAY, link: LINK }, state: DETECTED },
    {
      by: 'the link of a source of the owner',
      fact: { on: FAR_DAY, link: OWNER_LINK },
      state: DETECTED,
    },
    { by: 'its type and date, dismissed', fact: { on: RESULT_DAY }, state: DISMISSED },
    {
      by: 'the link of an article, dismissed',
      fact: { on: FAR_DAY, link: LINK },
      state: DISMISSED,
    },
  ])(
    '[IMP-27] [SUI-07] [CA-SUI-16] adds no event and no case for the duplicate of a detected event by $by, whose rows stay as they were',
    async ({ fact, state }) => {
      const publishedAt = toEpochMs(startOf(REFERENCE_DAY).getTime());
      const createdAt = toEpochMs(publishedAt + HOUR_MS);
      const { event, case: tracked } = await insertAwaitingCaseWithEvent(db, {
        playerId: PLAYER,
        createdAt,
        publishedAt,
      });
      await insertTrackedCase(db, { caseId: tracked.id });
      await db.update(events).set(state).where(eq(events.id, event.id));
      await attach(event.id, TRACKED_LINK, REFERENCE_DAY);
      await addSource(event.id, REFERENCE_DAY);
      const before = await detectedRows();

      const { preview, input } = await pasted([fact]);

      expect(matchesOf(preview)).toStrictEqual([{ playerEventId: event.id }]);
      expect(preview.tally).toMatchObject({ added: 0, duplicates: 1, sourcesAttached: 0 });
      await expect(saving(input)).resolves.toMatchObject({ ok: true });
      // The rows compared hold every case, whatever its origin.
      await expect(detectedRows()).resolves.toStrictEqual(before);
      await expect(db.$count(events)).resolves.toBe(1);
    },
  );

  it('[IMP-25] [CL-IMP-12] names the first event recorded that corresponds, historical or detected', async () => {
    const firstDetected = await detected(REFERENCE_DAY);
    await historical(REFERENCE_DAY);
    const firstHistorical = await historical(FAR_DAY);
    await detected(FAR_DAY);

    const { preview } = await pasted([{ on: RESULT_DAY }, { on: FAR_DAY }]);

    expect(matchesOf(preview)).toStrictEqual([
      { playerEventId: firstDetected },
      { playerEventId: firstHistorical },
    ]);
  });

  // 18:00 UTC on 10 March is 10 or 11 March, by the zone; two instants are compared as such.
  it.each([
    { on: '2026-03-07', isDuplicate: false },
    { on: '2026-03-08', isDuplicate: true },
    { on: '2026-03-13', isDuplicate: true },
    { on: '2026-03-14', isDuplicate: false },
    { on: '2026-03-12T18:00:00Z', isDuplicate: true },
    { on: '2026-03-12T18:00:00.001Z', isDuplicate: false },
  ])(
    '[CL-IMP-12] [IMP-25] compares a detected event of 10 March at 18:00 UTC by its instant: is an event of $on its duplicate? $isDuplicate',
    async ({ on, isDuplicate }) => {
      const referenceAt = new Date(Date.UTC(2026, 2, 10, 18));
      const playerEventId = await detected(REFERENCE_DAY, { referenceAt });

      const { preview } = await pasted([{ on }]);

      expect(matchesOf(preview)).toStrictEqual([
        isDuplicate ? { playerEventId } : { from: null, possible: [] },
      ]);
    },
  );

  it('[IMP-26] [IMP-27] never adds the duplicate of a detected event as a distinct one, its answer given on that event or on a historical one', async () => {
    const original = await detected(REFERENCE_DAY);
    const saved = await historical(FAR_DAY);
    const alsoDetected = await detected(FAR_DAY);
    await detected(FAR_DAY);
    const facts = [{ on: RESULT_DAY }, { on: FAR_DAY }];

    const { preview, input } = await pasted(facts, {
      answers: [
        { position: 1, playerEventId: original, answer: 'keep_as_distinct' },
        { position: 2, playerEventId: saved, answer: 'keep_as_distinct' },
      ],
    });

    expect(matchesOf(preview)).toStrictEqual([
      { playerEventId: original },
      { playerEventId: alsoDetected },
    ]);
    await expect(saving(input)).resolves.toMatchObject({ ok: true });
    await expect(db.$count(events)).resolves.toBe(4);
    await expect(db.$count(eventSources)).resolves.toBe(0);
  });

  it('[IMP-26] still adds an event kept distinct from a historical one when no detected event of its type is near', async () => {
    const saved = await historical(REFERENCE_DAY);
    await detected(FAR_DAY);

    const { preview } = await pasted([{ on: RESULT_DAY }], {
      answers: [{ position: 1, playerEventId: saved, answer: 'keep_as_distinct' }],
    });

    expect(matchesOf(preview)).toStrictEqual([{ from: saved, possible: [] }]);
  });

  it.each(STATES)(
    '[CA-IMP-26] [IMP-25] holds the save while a $status event of another type at a close date awaits the answer of the owner',
    async ({ state }) => {
      const near = await detected(REFERENCE_DAY, state, DISPUTE);

      const { preview, input } = await pasted([{ on: RESULT_DAY }]);

      expect(matchesOf(preview)).toStrictEqual([
        { from: null, possible: [{ playerEventId: near, answer: null }] },
      ]);
      const error = { kind: 'answers_missing' };
      await expect(saving(input)).resolves.toMatchObject({ ok: false, error });
      await expect(db.$count(events)).resolves.toBe(1);
    },
  );

  it.each(
    STATES.flatMap((each) => [
      { ...each, answer: 'same_fact' as const, does: 'adds nothing', total: 1 },
      { ...each, answer: 'distinct_facts' as const, does: 'adds the event', total: 2 },
    ]),
  )(
    '[CA-IMP-26] [IMP-25] [IMP-27] $does for the answer $answer on a $status event, which stays as it was',
    async ({ state, answer, total }) => {
      const near = await detected(REFERENCE_DAY, state, DISPUTE);
      const before = await detectedRows();

      const { input } = await pasted([{ on: RESULT_DAY }], {
        answers: [{ position: 1, playerEventId: near, answer }],
      });

      await expect(saving(input)).resolves.toMatchObject({ ok: true });
      await expect(db.$count(events)).resolves.toBe(total);
      await expect(detectedRows()).resolves.toStrictEqual(before);
    },
  );

  it('[IMP-27] [IMP-29] writes nothing to a detected event in a replacement over its period, whatever becomes of the events near it', async () => {
    await historical('2026-06-10');
    const original = await detected('2026-01-10');
    const same = await detected('2026-02-10', {}, DISPUTE);
    const distinct = await detected('2026-03-10', {}, DISPUTE);
    const declined = await detected('2026-04-10', {}, DISPUTE);
    await attach(original, LINK, '2026-01-10');
    await addSource(original, '2026-01-10');
    const before = await detectedRows();
    const days = ['2026-01-10', '2026-02-10', '2026-03-10', '2026-04-10'];

    const { preview, input } = await pasted(
      days.map((on) => ({ on })),
      {
        mode: 'replacement',
        declined: [4],
        answers: [
          { position: 2, playerEventId: same, answer: 'same_fact' },
          { position: 3, playerEventId: distinct, answer: 'distinct_facts' },
          { position: 4, playerEventId: declined, answer: 'distinct_facts' },
        ],
      },
    );

    expect(preview.replacement).toStrictEqual({ deletedCount: 1, correctedCount: 0 });
    expect(matchesOf(preview)).toStrictEqual([
      { playerEventId: original },
      { playerEventId: same },
      { from: null, possible: [{ playerEventId: distinct, answer: 'distinct_facts' }] },
      'not_recorded_sensitive_data',
    ]);
    await expect(saving(input)).resolves.toMatchObject({ ok: true });
    await expect(detectedRows()).resolves.toStrictEqual(before);
    const left = await db.select().from(events).where(eq(events.origin, 'historical'));
    expect(left).toMatchObject([{ referenceDateOn: '2026-03-10' }]);
  });
});
