import { eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { readResult } from '@/lib/ai-exchange';
import * as schema from '@/lib/db';
import { check } from '@/lib/imports';
import { err, ok } from '@/lib/result';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertCalendarType,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import requestToDo from '@data/fixtures/testing/research-results/request-to-do.json';

import { shownPreview } from './queries';

import type { ShownPreview } from './queries';
import type { Database } from '@/lib/db';
import type { CheckDecisions } from '@/lib/imports';
import type { RequestRow } from '@/lib/testing';

const AT = toEpochMs(Date.UTC(2026, 11, 1, 9));
const PLAYER = leaguePlayerId('p09');
const OTHER_PLAYER = leaguePlayerId('p01');
const FEUD = 'public-feud';
const WITHDRAWN = 'old-scandal';
const PERIOD = { startOn: '2023-10-24', endOn: '2026-11-08' };
// The days of the events of a result, a month apart, beyond any correspondence window.
const DAYS = ['2024-01-10', '2024-02-10', '2024-03-10', '2024-04-10'] as const;
const NONEXISTENT_DAY = '2024-02-30';
// The default of `imports.maxPastedTextMegabytes`, in bytes.
const MAX_PASTED_BYTES = 2_000_000;
const UNKNOWN_ID = 9999;
// The keys of format 1.0 that object literals cannot spell.
const REQUEST_REFERENCE = 'request_reference';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
// Every table of the database, whichever module owns it.
const EXPORTS: readonly unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

type Header = Readonly<{ reference?: string; player?: Readonly<{ id: string; name: string }> }>;

/** The result of the fixture with one media storm on each day, its one source published that day. */
function resultText(days: readonly string[], header: Header = {}): string {
  return JSON.stringify({
    ...requestToDo,
    [REQUEST_REFERENCE]: header.reference,
    player: header.player ?? requestToDo.player,
    events: days.map((on, index) => ({
      [EVENT_TYPE]: MEDIA_STORM,
      [PUBLIC_DATE]: on,
      description: 'The press covers the player for two days.',
      sources: [
        {
          url: `https://www.national-sports.example/news/${String(index)}`,
          outlet: 'A national sports outlet (fictitious)',
          title: 'A day of wide coverage',
          [PUBLICATION_DATE]: on === NONEXISTENT_DAY ? DAYS[1] : on,
        },
      ],
      confidence: 'high',
    })),
  });
}

/** The address of the import screen of each request, by its identifier. */
const addressesOf = (...ids: readonly number[]) =>
  Object.fromEntries(ids.map((id) => [id, `/backtests/${String(id)}/import`]));

/** What the preview gives of a historical event of the factories, without a source. */
const factsOf = (playerEventId: number, eventTypeId: string, on: string) => ({
  playerEventId,
  eventTypeId,
  referenceDate: { on, at: null },
  description: 'Every outlet covered the player on the same day.',
  sources: [],
});

describe('shownPreview', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let request: RequestRow;
  let earlier: RequestRow;
  let importId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await schema.createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    await insertEventType(db, {
      id: WITHDRAWN,
      name: 'Old scandal',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'Too rare to study.',
    });
    await insertPlayer(db, { source: 'p09' });
    await insertPlayer(db, { source: 'p01', overrides: { displayName: 'Tobin Ashgrove' } });
    earlier = await insertRequest(db, { playerId: PLAYER });
    ({ id: importId } = await insertImport(db, { request: earlier, covered: [] }));
    request = await insertRequest(db, {
      playerId: PLAYER,
      types: [MEDIA_STORM, FEUD].map((eventTypeId) => ({ eventTypeId, ...PERIOD })),
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The result that this request asked, with one media storm on each day. */
  const resultOf = (...days: readonly string[]): string =>
    resultText(days, { reference: request.reference });

  /** A historical event of the player on `on`, of an earlier import, and its identifier. */
  async function saved(on: string, eventTypeId = MEDIA_STORM, playerId = PLAYER): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  /** Attaches an article under `link`, published at `retainedPublishedAt`, to the detected event. */
  async function attach(
    playerEventId: number,
    link: string,
    retainedPublishedAt: Date,
  ): Promise<void> {
    const { id: pressSourceId } = await insertPressSource(db);
    const { id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: { link, outletName: 'Hoops Wire', title: 'A late story', retainedPublishedAt },
    });
    const part = await insertArticlePart(db, { articleId, playerId: PLAYER });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const { id: classificationFactId } = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { outcome: 'attached', notRelevantReason: null },
    });
    await insertArticleAttachment(db, { articleId, playerEventId, classificationFactId });
  }

  /** What the real check answers of the text, for a request that exists. */
  async function inputOf(text: string, given: Partial<CheckDecisions> = {}) {
    const decisions = { ...NO_DECISION, ...given };
    const input = { requestId: request.id, text, decisions };
    const checked = await check(db, input);
    if (checked.ok) {
      return { ...input, checked };
    }
    if (checked.error.kind === 'request_not_found') {
      throw new Error('The request of the test is gone.');
    }
    return { ...input, checked: err(checked.error) };
  }

  /** The props of the preview of the text, which nothing refuses. */
  async function shownOf(text: string, given: Partial<CheckDecisions> = {}): Promise<ShownPreview> {
    const shown = await shownPreview(db, await inputOf(text, given), AT);
    if (!shown.ok) {
      throw new Error(`No preview: ${shown.error}`);
    }
    return shown.value;
  }

  /** Every row of every table. */
  async function everyRow(): Promise<Readonly<Record<string, readonly unknown[]>>> {
    const tables = [];
    for (const table of TABLES) {
      tables.push([getTableName(table), await db.select().from(table)] as const);
    }
    return Object.fromEntries(tables);
  }

  const override = async (
    parameterKey: 'imports.maxSourceLeadDays' | 'display.timeZone',
    value: unknown,
  ) => db.insert(schema.parameterOverrides).values({ parameterKey, value });

  it('[CL-IMP-04] [IMP-22] gives every prop of a preview that follows from its check, and writes nothing', async () => {
    await override('imports.maxSourceLeadDays', 3);
    await override('display.timeZone', 'America/New_York');
    const text = resultOf(DAYS[0], DAYS[1]);
    const input = await inputOf(text, { declined: [2] });
    const types = await db.select().from(schema.eventTypes);
    const typeNames = Object.fromEntries(types.map(({ id, name }) => [id, name]));
    const before = await everyRow();

    const shown = await shownPreview(db, input, AT);

    expect(shown).toStrictEqual(
      ok<ShownPreview>({
        checked: input.checked,
        reading: readResult(text, [MEDIA_STORM, FEUD]),
        correctionText: undefined,
        maxSourceLeadDays: 3,
        timeZone: 'America/New_York',
        importPaths: {},
        typeNames,
        savedEvents: [],
        decisions: { ...NO_DECISION, declined: [2] },
      }),
    );
    expect(input.checked).toMatchObject({ ok: true, value: { tally: { added: 1 } } });
    await expect(everyRow()).resolves.toStrictEqual(before);
  });

  it('[IMP-25] names every type of the taxonomy, a withdrawn one included, since a saved event may have it', async () => {
    const id = await saved(DAYS[0], WITHDRAWN);

    const { typeNames, savedEvents } = await shownOf(resultOf(DAYS[0]));

    expect(savedEvents).toMatchObject([{ playerEventId: id, eventTypeId: WITHDRAWN }]);
    expect(typeNames).toMatchObject({
      [MEDIA_STORM]: 'Media storm',
      [FEUD]: 'Public feud',
      [WITHDRAWN]: 'Old scandal',
    });
  });

  it('[IMP-09] [IMP-21] gives a result refused whole with its reading and its correction message, and no saved event', async () => {
    const id = await saved(DAYS[0]);
    const text = 'Sorry, no result.';

    const shown = await shownOf(text, {
      answers: [{ position: 1, playerEventId: id, answer: 'same_fact' }],
    });

    expect(shown).toMatchObject({
      checked: { ok: false, error: { errors: [{ kind: 'no_result_found' }] } },
      reading: { ok: false, errors: [{ kind: 'no_result_found' }] },
      importPaths: {},
      savedEvents: [],
    });
    const parts = shown.correctionText?.split('\n\n') ?? [];
    expect([parts[1], parts.at(-1)]).toStrictEqual([
      `Request reference: ${request.reference}. Format version: 1.0.`,
      'Problems to correct:\n1. The whole result: your answer holds no JSON object. Send the result as one JSON object, as point 4 of the prompt describes it.',
    ]);
  });

  it('[CL-IMP-27] reads no text over the size limit, and composes no correction message for it', async () => {
    const { checked, reading, correctionText } = await shownOf('x'.repeat(MAX_PASTED_BYTES + 1));

    expect(checked).toMatchObject({ ok: false, error: { errors: [{ kind: 'text_too_large' }] } });
    expect({ reading, correctionText }).toStrictEqual({ reading: null, correctionText: undefined });
  });

  it('[CL-IMP-04] [IMP-21] composes the correction message of the refused events of a preview', async () => {
    const { correctionText } = await shownOf(resultOf(DAYS[0], NONEXISTENT_DAY));

    expect(correctionText?.split('\n\n').at(-1)).toBe(
      `Problems to correct:\n1. Event 2 (media-storm, ${NONEXISTENT_DAY}) — public_date: this date does not exist. Give a date that exists, as YYYY-MM-DD.`,
    );
  });

  it('[IMP-07] [CL-IMP-32] gives the address of the import screen of each request that an offer names', async () => {
    const player = { id: OTHER_PLAYER, name: 'Tobin Ashgrove' };
    const first = await insertRequest(db, { playerId: OTHER_PLAYER });
    await insertImport(db, { request: first, covered: [] });
    const second = await insertRequest(db, { playerId: OTHER_PLAYER });

    const ofRequest = await shownOf(resultText([DAYS[0]], { reference: first.reference, player }));
    const ofPlayer = await shownOf(resultText([DAYS[0]], { player }));
    const attached = await shownOf(resultText([DAYS[0]]));

    const shown = [ofRequest, ofPlayer, attached];
    expect(shown.map(({ checked }) => checked)).toMatchObject([
      { error: { offer: { kind: 'open_request' } } },
      { error: { offer: { kind: 'open_player_requests' } } },
      { ok: true },
    ]);
    expect(shown.map(({ importPaths }) => importPaths)).toStrictEqual([
      addressesOf(first.id),
      addressesOf(first.id, second.id),
      addressesOf(earlier.id),
    ]);
  });

  it('[IMP-25] [IMP-26] [IMP-37] gives the saved events, a detected one included, that a duplicate, a possible duplicate, one kept distinct and an answer on a declined event name, and no other', async () => {
    const duplicate = await saved(DAYS[0]);
    const possible = await saved(DAYS[1], FEUD);
    const distinct = await saved(DAYS[2]);
    const declined = await saved(DAYS[3], FEUD);
    await saved('2025-06-01');
    const { id: detected } = await insertDetectedEvent(db, { playerId: PLAYER });
    const ofOther = await saved(DAYS[3], FEUD, OTHER_PLAYER);
    await insertEventSource(db, { playerEventId: duplicate });

    const { checked, savedEvents } = await shownOf(resultOf(...DAYS), {
      declined: [4],
      answers: [
        // An answer that names an event gone since: the third event is kept distinct all the same.
        { position: 3, playerEventId: UNKNOWN_ID, answer: 'keep_as_distinct' },
        { position: 4, playerEventId: declined, answer: 'distinct_facts' },
        { position: 4, playerEventId: detected, answer: 'distinct_facts' },
        { position: 4, playerEventId: ofOther, answer: 'distinct_facts' },
      ],
    });

    expect(checked).toMatchObject({
      value: {
        events: [
          { outcome: 'duplicate_not_added', of: { playerEventId: duplicate } },
          { possibleDuplicates: [{ playerEventId: possible, answer: null }] },
          { keptDistinctFrom: distinct },
          { outcome: 'not_recorded_sensitive_data' },
        ],
      },
    });
    expect(savedEvents).toStrictEqual([
      {
        ...factsOf(duplicate, MEDIA_STORM, DAYS[0]),
        sources: [expect.objectContaining({ url: 'https://news.example.com/media-storm' })],
      },
      factsOf(possible, FEUD, DAYS[1]),
      factsOf(distinct, MEDIA_STORM, DAYS[2]),
      factsOf(declined, FEUD, DAYS[3]),
      {
        playerEventId: detected,
        eventTypeId: MEDIA_STORM,
        detectedStatus: 'detected',
        referenceDate: { at: AT, precision: 'exact' },
        description: 'Every outlet covered the player on the same day.',
        sources: [],
      },
    ]);
  });

  it('[CL-IMP-29] gives no calendar-derived event, even one that an answer sent by hand names', async () => {
    const possible = await saved(DAYS[0], FEUD);
    const season = await insertLeagueSeason(db, '2024-25');
    const [derivedGameId] = season.values();
    await insertCalendarType(db);
    const [derived] = await db
      .insert(schema.events)
      .values({
        playerId: PLAYER,
        eventTypeId: BIRTHDAY,
        sheetEventTypeId: BIRTHDAY,
        sheetVersionNumber: 1,
        origin: 'calendar',
        referenceDateOn: DAYS[0],
        description: 'The player plays on their birthday.',
        derivedGameId,
      })
      .returning();

    const { savedEvents } = await shownOf(resultOf(DAYS[0]), {
      answers: [
        { position: 1, playerEventId: derived?.id ?? UNKNOWN_ID, answer: 'distinct_facts' },
      ],
    });

    expect(derived).toMatchObject({ origin: 'calendar' });
    expect(savedEvents).toStrictEqual([factsOf(possible, FEUD, DAYS[0])]);
  });

  it('[IMP-27] [IMP-25] shows a preview that names a detected event as a duplicate and a dismissed one as a possible duplicate, with their articles, their sources and their state', async () => {
    const duplicateAt = new Date(Date.UTC(2024, 0, 10, 18));
    const possibleAt = new Date(Date.UTC(2024, 1, 10, 6));
    const { id: duplicate } = await insertDetectedEvent(db, {
      playerId: PLAYER,
      overrides: { referenceAt: duplicateAt },
    });
    const { id: possible } = await insertDetectedEvent(db, {
      playerId: PLAYER,
      overrides: {
        eventTypeId: FEUD,
        sheetEventTypeId: FEUD,
        referenceAt: possibleAt,
        referenceDatePrecision: 'approximate',
        detectedStatus: 'dismissed',
        dismissalReason: 'old_fact',
        dismissedAt: new Date(AT),
      },
    });
    await attach(duplicate, 'https://wire.example/late?utm_source=feed', duplicateAt);
    await insertEventSource(db, {
      playerEventId: duplicate,
      overrides: { publicationAt: possibleAt, publicationPrecision: 'exact' },
    });

    const { checked, savedEvents } = await shownOf(resultOf(DAYS[0], DAYS[1]));

    expect(checked).toMatchObject({
      value: {
        events: [
          { outcome: 'duplicate_not_added', of: { playerEventId: duplicate } },
          { possibleDuplicates: [{ playerEventId: possible, answer: null }] },
        ],
      },
    });
    expect(savedEvents).toStrictEqual([
      {
        playerEventId: duplicate,
        eventTypeId: MEDIA_STORM,
        detectedStatus: 'detected',
        referenceDate: { at: duplicateAt.getTime(), precision: 'exact' },
        description: 'Every outlet covered the player on the same day.',
        sources: [
          {
            position: 1,
            url: 'https://wire.example/late?utm_source=feed',
            cleanedUrl: 'https://wire.example/late',
            outlet: 'Hoops Wire',
            title: 'A late story',
            publishedAt: duplicateAt.getTime(),
          },
          {
            position: 2,
            url: 'https://news.example.com/media-storm',
            cleanedUrl: 'https://news.example.com/media-storm',
            outlet: 'Courtside Daily',
            title: 'A day of wide coverage',
            publishedAt: possibleAt.getTime(),
          },
        ],
      },
      {
        playerEventId: possible,
        eventTypeId: FEUD,
        detectedStatus: 'dismissed',
        referenceDate: { at: possibleAt.getTime(), precision: 'approximate' },
        description: 'Every outlet covered the player on the same day.',
        sources: [],
      },
    ]);
  });

  it('[IMP-26] names no saved event for the duplicate of an earlier event of the result', async () => {
    const { checked, savedEvents } = await shownOf(resultOf(DAYS[0], DAYS[0]));

    expect(checked).toMatchObject({ value: { events: [{}, { of: { position: 1 } }] } });
    expect(savedEvents).toStrictEqual([]);
  });

  it('[CL-IMP-04] refuses to show a preview whose request is gone', async () => {
    const input = await inputOf(resultOf(DAYS[0]));

    await expect(shownPreview(db, { ...input, requestId: UNKNOWN_ID }, AT)).resolves.toStrictEqual(
      err('request_not_found'),
    );
  });

  it('[CL-IMP-04] refuses to show a preview whose text no longer reads, or that names a saved event gone since its check', async () => {
    const id = await saved(DAYS[0]);
    const input = await inputOf(resultOf(DAYS[0]));
    await db.delete(schema.events).where(eq(schema.events.id, id));
    await expect(shownPreview(db, input, AT)).resolves.toStrictEqual(err('changed_meanwhile'));

    const unnamed = await inputOf(resultOf(DAYS[1]));
    // The request no longer asks the only type that the result covers.
    await db
      .update(schema.backtestRequestTypes)
      .set({ isRequested: false })
      .where(eq(schema.backtestRequestTypes.eventTypeId, MEDIA_STORM));
    await expect(shownPreview(db, unnamed, AT)).resolves.toStrictEqual(err('changed_meanwhile'));
  });
});
