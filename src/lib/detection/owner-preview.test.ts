import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase, events } from '@/lib/db';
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
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { previewOwnerClassification } from './owner-preview';

import type { OwnerClassificationChoice } from './owner-preview';
import type { Database } from '@/lib/db';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// The article's retained instant, Friday 20 November 2026 at noon, and the clock five
// days later, so that nothing read from the clock can pass for the article's instant.
const AT = Date.UTC(2026, 10, 20, 12);
const NOW = toEpochMs(AT + 5 * DAY_MS);
const MEDIA_STORM = 'media-storm';
const FEUD = 'public-feud';
// The article's link as collected, and as cleaned (CL-IMP-14).
const LINK = 'https://news.example.test/today?utm_source=feed';
const CLEANED_LINK = 'https://news.example.test/today';
// An identifier that no article of the test holds.
const UNKNOWN_ARTICLE_ID = 999_999;
const UNKNOWN_PLAYER_ID = '00000000-0000-4000-8000-000000000000';
const NOTHING = { joinable: [], sameFactAs: null, possibleDuplicate: false } as const;

const tableName = z.object({ name: z.string() });
const tableNames = z.object({ rows: z.array(tableName) });
const tableRow = z.object({ name: z.string(), rows: z.string() });
const tableRows = z.object({ rows: z.array(tableRow) });

describe('what the owner is shown before a choice', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let originImportId: number;
  let articleId: number;
  const playerId = leaguePlayerId('p01');
  const otherPlayerId = leaguePlayerId('p02');

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
    const request = await insertRequest(db, { playerId });
    ({ id: originImportId } = await insertImport(db, { request }));
    ({ id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: { link: LINK, retainedPublishedAt: new Date(AT) },
    }));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The preview of the article for the player's media storm, `choice` replacing any field. */
  const preview = async (choice: Partial<OwnerClassificationChoice> = {}) =>
    previewOwnerClassification(db, {
      articleId,
      playerId,
      eventTypeId: MEDIA_STORM,
      ...choice,
    });

  /** A detected event of the player dated `at`; `overrides` replaces any column. */
  async function detected(at: number, overrides: Partial<typeof events.$inferInsert> = {}) {
    const event = await insertDetectedEvent(db, {
      playerId: overrides.playerId ?? playerId,
      overrides: { referenceAt: new Date(at), ...overrides },
    });
    return event.id;
  }

  /** A historical event of the player dated `on`, its source cited at `cleanedUrl`. */
  async function historical(
    on: string,
    {
      cleanedUrl = 'https://news.example.com/media-storm',
      ...overrides
    }: Partial<typeof events.$inferInsert> & Readonly<{ cleanedUrl?: string }> = {},
  ) {
    const event = await insertHistoricalEvent(db, {
      playerId: overrides.playerId ?? playerId,
      originImportId,
      overrides: { referenceDateOn: on, ...overrides },
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: { url: cleanedUrl, cleanedUrl },
    });
    return event.id;
  }

  /** Makes the article of `sourceId` a source of the event `playerEventId`. */
  async function attach(sourceId: number, playerEventId: number) {
    const part = await insertArticlePart(db, { articleId: sourceId, playerId });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const fact = await insertClassificationFact(db, { classificationResultId: result.id });
    await insertArticleAttachment(db, {
      articleId: sourceId,
      playerEventId,
      classificationFactId: fact.id,
    });
  }

  /** The identifiers proposed for the article, in their order. */
  async function proposed(choice: Partial<OwnerClassificationChoice> = {}) {
    const answered = await preview(choice);
    return answered.ok ? answered.value.joinable.map(({ playerEventId }) => playerEventId) : null;
  }

  /** Every row of every table of the application, by table. */
  async function everyRow() {
    const listed = await db.execute(
      sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
    );
    const selects = tableNames
      .parse(listed)
      .rows.map(
        ({ name }) =>
          sql`select ${name}::text as name, coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]')::text as rows from ${sql.identifier(name)} as t`,
      );
    const read = await db.execute(sql.join(selects, sql` union all `));
    return new Map(tableRows.parse(read).rows.map(({ name, rows }) => [name, rows]));
  }

  it('[DET-28] [DET-29] [CL-DET-11] proposes an event from the grouping window before the article on, with no upper bound', async () => {
    const atCutoff = await detected(AT - 72 * HOUR_MS);
    await detected(AT - 72 * HOUR_MS - 1);
    const later = await detected(AT + 2 * HOUR_MS);
    expect(await proposed()).toStrictEqual([later, atCutoff]);

    await setOwnerParam(db, 'detection.groupingWindowHours', 24);
    expect(await proposed()).toStrictEqual([later]);
  });

  it('[DET-28] [DET-44] [CL-DET-11] proposes a dismissed event whatever its age, with its status', async () => {
    const dismissed = await detected(AT - 10 * DAY_MS, {
      description: 'The player stormed out of a press conference.',
      detectedStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissedAt: new Date(AT - 9 * DAY_MS),
    });
    expect(await preview()).toStrictEqual({
      ok: true,
      value: {
        joinable: [
          {
            playerEventId: dismissed,
            description: 'The player stormed out of a press conference.',
            referenceDate: { at: AT - 10 * DAY_MS, precision: 'exact' },
            detectedStatus: 'dismissed',
            isSourcedByArticle: false,
          },
        ],
        sameFactAs: null,
        possibleDuplicate: false,
      },
    });
  });

  it('[DET-28] leaves out an event of another type, of another player, a historical one and a calendar-derived one', async () => {
    const season = await insertLeagueSeason(db, '2024-25');
    const [derivedGameId = 0] = season.values();
    await detected(AT - HOUR_MS, { eventTypeId: FEUD, sheetEventTypeId: FEUD });
    await detected(AT - HOUR_MS, { playerId: otherPlayerId });
    await historical('2026-11-20', {
      referenceAt: new Date(AT - HOUR_MS),
      referenceOffsetMinutes: 0,
      referenceDatePrecision: 'exact',
    });
    await db.insert(events).values({
      playerId,
      eventTypeId: MEDIA_STORM,
      sheetEventTypeId: MEDIA_STORM,
      sheetVersionNumber: 1,
      origin: 'calendar',
      description: 'The player plays that day.',
      referenceDateOn: '2026-11-20',
      derivedGameId,
    });
    expect(await proposed()).toStrictEqual([]);
  });

  it('[DET-28] gives each event the article could join, the most recent reference first, then the lower identifier', async () => {
    const older = await detected(AT - 5 * HOUR_MS, {
      description: 'The player was filmed in a heated exchange.',
      referenceDatePrecision: 'approximate',
    });
    const sourced = await detected(AT - HOUR_MS, {
      description: 'The player walked out of practice.',
    });
    const twin = await detected(AT - HOUR_MS, { description: 'The player skipped a shootaround.' });
    await attach(articleId, sourced);
    const { id: otherArticleId } = await insertArticle(db, { pressSourceId });
    await attach(otherArticleId, older);

    expect(await preview()).toStrictEqual({
      ok: true,
      value: {
        joinable: [
          {
            playerEventId: sourced,
            description: 'The player walked out of practice.',
            referenceDate: { at: AT - HOUR_MS, precision: 'exact' },
            detectedStatus: 'detected',
            isSourcedByArticle: true,
          },
          {
            playerEventId: twin,
            description: 'The player skipped a shootaround.',
            referenceDate: { at: AT - HOUR_MS, precision: 'exact' },
            detectedStatus: 'detected',
            isSourcedByArticle: false,
          },
          {
            playerEventId: older,
            description: 'The player was filmed in a heated exchange.',
            referenceDate: { at: AT - 5 * HOUR_MS, precision: 'approximate' },
            detectedStatus: 'detected',
            isSourcedByArticle: false,
          },
        ],
        sameFactAs: null,
        possibleDuplicate: false,
      },
    });
  });

  it('[DET-58] signals the historical event of the type dated the day before as the same fact, with its day', async () => {
    const yesterday = await historical('2026-11-19', {
      description: 'A backtest reported the media storm.',
    });
    expect(await preview()).toStrictEqual({
      ok: true,
      value: {
        joinable: [],
        sameFactAs: {
          playerEventId: yesterday,
          description: 'A backtest reported the media storm.',
          referenceDate: { on: '2026-11-19', at: null },
        },
        possibleDuplicate: false,
      },
    });
  });

  it('[DET-58] signals the first recorded of two, with its instant as recorded', async () => {
    const first = await historical('2026-11-19', {
      description: 'The first report of the media storm.',
      referenceAt: new Date(AT - DAY_MS),
      referenceOffsetMinutes: -300,
      referenceDatePrecision: 'exact',
    });
    await historical('2026-11-20', { description: 'The second report of the media storm.' });
    expect(await preview()).toMatchObject({
      value: {
        sameFactAs: {
          playerEventId: first,
          description: 'The first report of the media storm.',
          referenceDate: { on: '2026-11-19', at: AT - DAY_MS, offsetMinutes: -300 },
        },
      },
    });
  });

  it('[DET-58] signals no historical event of another player', async () => {
    await historical('2026-11-19', { playerId: otherPlayerId });
    await historical('2026-11-19', {
      playerId: otherPlayerId,
      eventTypeId: FEUD,
      sheetEventTypeId: FEUD,
    });
    expect(await preview()).toStrictEqual({ ok: true, value: NOTHING });
  });

  it('[DET-58] signals an event outside the window only when it shares the cleaned link of the article', async () => {
    await historical('2026-11-10');
    expect(await preview()).toStrictEqual({ ok: true, value: NOTHING });

    const linked = await historical('2026-11-10', { cleanedUrl: CLEANED_LINK });
    expect(await preview()).toMatchObject({
      value: { sameFactAs: { playerEventId: linked }, possibleDuplicate: false },
    });
  });

  it('[DET-58] compares within the days of the correspondence window', async () => {
    const before = await historical('2026-11-18');
    expect(await preview()).toMatchObject({ value: { sameFactAs: { playerEventId: before } } });

    await setOwnerParam(db, 'imports.duplicateMaxDateGapDays', 1);
    expect(await preview()).toStrictEqual({ ok: true, value: NOTHING });
  });

  it('[DET-58] [CL-DET-10] announces a possible duplicate of a historical event of another type within the window', async () => {
    await historical('2026-11-18', { eventTypeId: FEUD, sheetEventTypeId: FEUD });
    expect(await preview()).toStrictEqual({
      ok: true,
      value: { joinable: [], sameFactAs: null, possibleDuplicate: true },
    });

    await setOwnerParam(db, 'imports.duplicateMaxDateGapDays', 1);
    expect(await preview()).toStrictEqual({ ok: true, value: NOTHING });
  });

  it('[DET-28] [DET-58] proposes nothing when the player has no event', async () => {
    expect(await preview()).toStrictEqual({ ok: true, value: NOTHING });
  });

  it('[DET-28] [DET-49] answers for a player that the article does not recognize', async () => {
    await insertArticlePart(db, { articleId, playerId });
    const theirs = await detected(AT - HOUR_MS, { playerId: otherPlayerId });
    expect(await proposed({ playerId: otherPlayerId })).toStrictEqual([theirs]);
  });

  it('[DET-28] refuses an article that is no longer kept, before anything else', async () => {
    expect(
      await preview({
        articleId: UNKNOWN_ARTICLE_ID,
        playerId: UNKNOWN_PLAYER_ID,
        eventTypeId: 'no-such-type',
      }),
    ).toStrictEqual({ ok: false, error: 'article_not_found' });
  });

  it('[DET-28] refuses a player who is unknown, paused or withdrawn, before the type', async () => {
    const { id: paused } = await insertPlayer(db, {
      source: 'p03',
      overrides: { status: 'paused' },
    });
    const { id: withdrawn } = await insertPlayer(db, {
      source: 'p04',
      overrides: { status: 'withdrawn' },
    });
    for (const refused of [UNKNOWN_PLAYER_ID, paused, withdrawn]) {
      expect(await preview({ playerId: refused, eventTypeId: 'no-such-type' })).toStrictEqual({
        ok: false,
        error: 'player_not_active',
      });
    }
  });

  it('[DET-28] refuses a proposed type', async () => {
    await insertEventType(db, { id: 'bench-row', name: 'Bench row', status: 'proposed' });
    expect(await preview({ eventTypeId: 'bench-row' })).toStrictEqual({
      ok: false,
      error: 'type_not_validated',
    });
  });

  it('[DET-28] refuses a type that the calendar derives', async () => {
    await insertCalendarType(db);
    expect(await preview({ eventTypeId: BIRTHDAY })).toStrictEqual({
      ok: false,
      error: 'type_not_validated',
    });
  });

  it('[DET-28] [DET-58] writes no row, whether it answers or refuses', async () => {
    const event = await detected(AT - HOUR_MS);
    await historical('2026-11-19');
    await attach(articleId, event);
    const before = await everyRow();

    expect(await preview()).toMatchObject({ ok: true });
    expect(await preview({ articleId: UNKNOWN_ARTICLE_ID })).toMatchObject({ ok: false });
    expect(await preview({ playerId: UNKNOWN_PLAYER_ID })).toMatchObject({ ok: false });
    expect(await preview({ eventTypeId: 'no-such-type' })).toMatchObject({ ok: false });

    expect(await everyRow()).toStrictEqual(before);
  });
});
