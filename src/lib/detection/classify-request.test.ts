import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  CLASSIFICATION_ANSWER_SCHEMA,
  classificationInstructions,
  estimateRequestTokens,
  INSTRUCTIONS_VERSION,
} from '@/lib/ai-exchange';
import {
  articles,
  createTestDatabase,
  events,
  eventTypes,
  playerNameVariants,
  teams,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCalendarType,
  insertDetectedEvent,
  insertEventMark,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertSighting,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { prepareRequest } from './classify-request';

import type { PreparedRequest } from './classify-request';
import type { QueueItem } from './queue';
import type { ArticlePartRow, NewArticlePartRow } from './types';
import type { Database } from '@/lib/db';
import type { OverridableKey, ParamChange } from '@/lib/params';

const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18));
// The retained instant of the article: 10:00 in New York, 20:30 in Kolkata.
const PUBLISHED = Date.UTC(2026, 10, 20, 15);
const COLLECTED = new Date(PUBLISHED + HOUR_MS);
const hoursBefore = (hours: number, extraMs = 0) => new Date(PUBLISHED - hours * HOUR_MS - extraMs);

const FEUD = 'public-feud';
const ACTIVE = leaguePlayerId('p01');
const SECOND = leaguePlayerId('p02');
const CLASSIFIED = leaguePlayerId('p04');
const PAUSED = leaguePlayerId('p07');

/** An article of two sources: the one that carried it first is in New York, the other in Kolkata. */
type World = Readonly<{ db: Database; articleId: number; pressSourceId: number }>;

/** Writes an article first carried by a source of `zone`, then by one of Kolkata. */
async function article(db: Database, zone: string | null): Promise<Omit<World, 'db'>> {
  const other = await insertPressSource(db, { overrides: { outletTimeZone: 'Asia/Kolkata' } });
  const first = await insertPressSource(db, { overrides: { outletTimeZone: zone } });
  const written = await insertArticle(db, {
    pressSourceId: first.id,
    overrides: {
      title: 'Vale and Brook trade words',
      titleKey: 'vale and brook trade words',
      excerpt: 'The two players answered each other after practice.',
      outletName: 'Courtside Daily',
      retainedPublishedAt: new Date(PUBLISHED),
      firstCollectedAt: COLLECTED,
    },
  });
  await insertSighting(db, {
    articleId: written.id,
    pressSourceId: other.id,
    overrides: { firstSeenAt: new Date(NOW + HOUR_MS) },
  });
  return { articleId: written.id, pressSourceId: first.id };
}

/** Writes a pending part of `playerId` for the article, its player followed as `status`. */
async function part(
  db: Database,
  { articleId }: Readonly<{ articleId: number }>,
  { playerId, ...overrides }: Partial<NewArticlePartRow> & Readonly<{ playerId: string }>,
): Promise<ArticlePartRow> {
  return insertArticlePart(db, { articleId, playerId, overrides });
}

/** The item of the queue that holds `parts`, all of one article. */
function itemOf(parts: readonly ArticlePartRow[]): QueueItem {
  return {
    articleId: parts[0]?.articleId ?? 0,
    partIds: parts.map(({ id }) => id),
    playerIds: parts.map(({ playerId }) => playerId),
    entryKind: 'first_classification',
    queuedAt: NOW,
    retainedPublishedAt: toEpochMs(PUBLISHED),
    firstCollectedAt: toEpochMs(COLLECTED.getTime()),
  };
}

async function follow(
  db: Database,
  source: 'p01' | 'p02' | 'p04' | 'p07',
  overrides: Readonly<{
    displayName: string;
    status?: 'paused' | 'withdrawn';
    currentTeamId?: number | undefined;
  }>,
): Promise<void> {
  await insertPlayer(db, { source, overrides });
}

/** Saves the owner's value of a parameter over its default. */
async function save<K extends OverridableKey>(db: Database, change: ParamChange<K>): Promise<void> {
  const saved = await db.transaction(async (tx) => setParam(tx, change));
  if (!saved.ok) {
    throw new Error(`The parameter ${change.key} was not saved.`);
  }
}

async function prepared(db: Database, parts: readonly ArticlePartRow[]): Promise<PreparedRequest> {
  const request = await prepareRequest(db, itemOf(parts));
  if (request === null) {
    throw new Error('No request was prepared.');
  }
  return request;
}

/** The identifiers and reference dates of the events sent for the first player. */
function sentEvents({ request }: PreparedRequest) {
  return request.articles[0]?.players[0]?.events.map(({ playerEventId, referenceDate }) => [
    playerEventId,
    referenceDate,
  ]);
}

describe(
  'the classification request of a queued item',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    beforeEach(async () => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      onTestFinished(installFakeClock(fixedClock(NOW)));
      db = database.db;
      // The candidate types that the reference data seeds, out of the way of a small world.
      await db.delete(eventTypes).where(eq(eventTypes.status, 'proposed'));
      await insertEventType(db);
    }, DATABASE_TEST_TIMEOUT_MS);

    /** The first player, followed, their part of a queued article, and the article. */
    async function onePlayer(zone: string | null = 'America/New_York') {
      const world = await article(db, zone);
      await follow(db, 'p01', { displayName: 'Orrin Vale' });
      return { ...world, pending: await part(db, world, { playerId: ACTIVE }) };
    }

    async function detected(overrides: Partial<typeof events.$inferInsert>, playerId = ACTIVE) {
      const event = await insertDetectedEvent(db, { playerId, overrides });
      return String(event.id);
    }

    async function historical(overrides: Partial<typeof events.$inferInsert>) {
      const request = await insertRequest(db, { playerId: ACTIVE });
      const imported = await insertImport(db, { request });
      const event = await insertHistoricalEvent(db, {
        playerId: ACTIVE,
        originImportId: imported.id,
        overrides,
      });
      return String(event.id);
    }

    it('[DET-29] [CL-DET-11] [CL-DET-22] [CL-DET-23] sends the whole request and nothing else (DSN-05)', async () => {
      await insertEventType(db, {
        id: FEUD,
        name: 'Public feud',
        definition: 'Two players answer each other in public.',
        currentVersionNumber: 3,
        coverageThresholdOutlets: 3,
        coverageThresholdDays: 2,
      });
      await insertCalendarType(db);
      // Proposed, so only the calendar list may name it, never the do-not-repropose list.
      await insertCalendarType(db, {
        id: 'former-team-game',
        name: 'Game against a former team',
        calendarDerivation: 'former_team',
        status: 'proposed',
      });
      await insertEventType(db, {
        id: 'tattoo-reveal',
        name: 'Tattoo reveal',
        status: 'proposed',
        definition: null,
      });
      await insertEventType(db, {
        id: 'trade-request',
        name: 'Trade request',
        status: 'rejected',
        definition: 'A player asks to be traded.',
        rejectionReason: 'other',
        rejectionComment: 'Too close to gossip for the owner.',
      });
      const world = await article(db, 'America/New_York');
      await insertLeagueSeason(db, '2026-27');
      const [team] = await db.select({ id: teams.id }).from(teams).limit(1);
      await follow(db, 'p01', { displayName: 'Orrin Vale', currentTeamId: team?.id });
      await follow(db, 'p02', { displayName: 'Tavish Brook' });
      // Followed and active, but the article does not name this player.
      await follow(db, 'p04', { displayName: 'Dario Quint' });
      await follow(db, 'p07', { displayName: 'Lio Marchetti', status: 'paused' });
      await db.insert(playerNameVariants).values([
        { playerId: ACTIVE, kind: 'nickname', text: 'The Anchor', normalizedText: 'the anchor' },
        { playerId: ACTIVE, kind: 'spelling', text: 'Orin Vale', normalizedText: 'orin vale' },
        { playerId: PAUSED, kind: 'nickname', text: 'Marchy', normalizedText: 'marchy' },
      ]);
      const first = await part(db, world, { playerId: ACTIVE, cycleAttempts: 1 });
      const second = await part(db, world, { playerId: SECOND });
      const paused = await part(db, world, { playerId: PAUSED });
      const benched = await historical({
        referenceDateOn: '2026-11-18',
        description: 'Left the bench early.',
      });
      const dismissed = await detected(
        {
          eventTypeId: FEUD,
          sheetEventTypeId: FEUD,
          sheetVersionNumber: 3,
          referenceAt: new Date(Date.UTC(2025, 10, 1, 20)),
          description: 'Traded words with a teammate.',
          detectedStatus: 'dismissed',
          dismissalReason: 'other',
          dismissalComment: 'The owner judged this a misreading.',
          dismissedAt: COLLECTED,
        },
        SECOND,
      );
      await insertEventSource(db, {
        playerEventId: Number(dismissed),
        overrides: {
          outlet: 'Unsent Outlet',
          publicationAt: COLLECTED,
          publicationPrecision: 'exact',
        },
      });
      await insertEventMark(db, { playerEventId: Number(dismissed) });
      await detected({ description: 'A paused player spoke out.' }, PAUSED);

      const request = await prepared(db, [second, paused, first]);

      const sheet =
        '"inclusion_criteria":"Three outlets or more write about the player within two days.",' +
        '"exclusion_criteria":"The routine coverage of a game.",';
      const example = '"generic_example":"A player leads every sports page for two days."';
      const wide = 'Wide coverage of one player by the press in a short time.';
      const text =
        `{"instructions_version":"${INSTRUCTIONS_VERSION}","validated_types":[` +
        `{"id":"media-storm","name":"Media storm","definition":"${wide}",${sheet}` +
        `"dating_rule":"The day of the first article.","known_in_advance":false,${example}},` +
        '{"id":"public-feud","name":"Public feud",' +
        `"definition":"Two players answer each other in public.",${sheet}` +
        '"dating_rule":"The day of the first article. Coverage threshold: 3 distinct outlets within 2 days.",' +
        `"known_in_advance":false,${example}}],` +
        '"do_not_repropose":[{"id":"tattoo-reveal","name":"Tattoo reveal","definition":""},' +
        '{"id":"trade-request","name":"Trade request","definition":"A player asks to be traded."}],' +
        `"calendar_types":[{"id":"birthday","name":"Player's birthday","definition":"${wide}"},` +
        `{"id":"former-team-game","name":"Game against a former team","definition":"${wide}"}],` +
        `"articles":[{"article_id":"${String(world.articleId)}","title":"Vale and Brook trade words",` +
        '"excerpt":"The two players answered each other after practice.","outlet":"Courtside Daily",' +
        '"published_at":"2026-11-20T10:00:00-05:00","published_precision":"exact","players":[' +
        `{"player_id":"${ACTIVE}","names":["Orrin Vale","The Anchor","Orin Vale"],"events":[` +
        `{"player_event_id":"${benched}","event_type":"media-storm",` +
        '"reference_date":"2026-11-18","description":"Left the bench early."}]},' +
        `{"player_id":"${SECOND}","names":["Tavish Brook"],"events":[` +
        `{"player_event_id":"${dismissed}","event_type":"public-feud",` +
        '"reference_date":"2025-11-01T20:00:00+00:00","description":"Traded words with a teammate."}]}]}]}';
      const instructions = classificationInstructions({
        groupingWindowHours: 72,
        maxDescriptionLength: 200,
      });
      expect(request.modelRequest).toStrictEqual({
        staticPart: { instructions, typeSheets: '', doNotRepropose: '' },
        articles: [{ id: String(world.articleId), text }],
        schema: CLASSIFICATION_ANSWER_SCHEMA,
      });
      const { parts, validatedTypes, maxDescriptionLength, request: checked } = request;
      expect({
        parts,
        validatedTypes,
        maxDescriptionLength,
        players: checked.articles[0]?.players.map(({ playerId }) => playerId),
      }).toStrictEqual({
        parts: [first, second].map(({ id, articleId, playerId, cycleAttempts, queuedAt }) => ({
          id,
          articleId,
          playerId,
          cycleAttempts,
          queuedAt,
        })),
        validatedTypes: [
          { eventTypeId: MEDIA_STORM, sheetVersion: 1 },
          { eventTypeId: FEUD, sheetVersion: 3 },
        ],
        maxDescriptionLength: 200,
        players: [ACTIVE, SECOND],
      });
      expect(request.estimatedTokens).toBe(
        estimateRequestTokens([instructions, text, JSON.stringify(CLASSIFICATION_ANSWER_SCHEMA)]),
      );
    });

    it('[DET-29] [CL-DET-11] sends each event of the window, every dismissed one and every later one, no calendar-derived one, and follows the window parameter', async () => {
      const { pending } = await onePlayer();
      await insertCalendarType(db);
      const games = await insertLeagueSeason(db, '2026-27');
      const [gameId] = games.values();
      const atLimit = await detected({ referenceAt: hoursBefore(72) });
      await detected({ referenceAt: hoursBefore(72, 1) });
      const historicalAtLimit = await historical({
        referenceDateOn: '2026-11-17',
        referenceAt: hoursBefore(72),
        referenceOffsetMinutes: -300,
        referenceDatePrecision: 'exact',
      });
      await historical({
        referenceDateOn: '2026-11-17',
        referenceAt: hoursBefore(72, 1),
        referenceOffsetMinutes: -300,
        referenceDatePrecision: 'exact',
      });
      const dismissed = await detected({
        referenceAt: new Date(Date.UTC(2025, 0, 5)),
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: COLLECTED,
      });
      const later = await detected({ referenceAt: new Date(PUBLISHED + HOUR_MS) });
      await db.insert(events).values({
        playerId: ACTIVE,
        origin: 'calendar',
        eventTypeId: 'birthday',
        sheetEventTypeId: 'birthday',
        sheetVersionNumber: 1,
        description: 'The birthday.',
        referenceDateOn: '2026-11-19',
        derivedGameId: gameId,
      });

      const byDefault = sentEvents(await prepared(db, [pending]));
      await save(db, { key: 'detection.groupingWindowHours', value: 24, expectedVersion: 0 });
      const narrowed = await prepared(db, [pending]);

      expect(byDefault).toStrictEqual([
        [atLimit, '2026-11-17T15:00:00+00:00'],
        [historicalAtLimit, '2026-11-17T15:00:00+00:00'],
        [dismissed, '2025-01-05T00:00:00+00:00'],
        [later, '2026-11-20T16:00:00+00:00'],
      ]);
      expect(sentEvents(narrowed)).toStrictEqual([
        [dismissed, '2025-01-05T00:00:00+00:00'],
        [later, '2026-11-20T16:00:00+00:00'],
      ]);
      expect(narrowed.modelRequest.staticPart.instructions).toBe(
        classificationInstructions({ groupingWindowHours: 24, maxDescriptionLength: 200 }),
      );
    });

    it('takes the longest description from the parameter', async () => {
      const { pending } = await onePlayer();
      await save(db, { key: 'events.maxDescriptionLength', value: 150, expectedVersion: 0 });

      const request = await prepared(db, [pending]);

      expect(request.maxDescriptionLength).toBe(150);
      expect(request.modelRequest.staticPart.instructions).toBe(
        classificationInstructions({ groupingWindowHours: 72, maxDescriptionLength: 150 }),
      );
    });

    it.each([
      ['America/New_York', '2026-11-20T10:00:00-05:00'],
      ['Asia/Kolkata', '2026-11-20T20:30:00+05:30'],
      [null, '2026-11-20T15:00:00+00:00'],
    ])(
      "[CL-DET-06] writes the retained instant at the offset of the first press source's zone %s, with the stored precision",
      async (zone, publishedAt) => {
        const { pending, articleId } = await onePlayer(zone);
        await db
          .update(articles)
          .set({ retainedPublishedAtPrecision: 'approximate' })
          .where(eq(articles.id, articleId));

        const { request } = await prepared(db, [pending]);

        expect(request.articles[0]).toMatchObject({
          publishedAt,
          publishedPrecision: 'approximate',
        });
      },
    );

    it('[CL-DET-03] builds the request from the current state of the events', async () => {
      const { pending } = await onePlayer();
      const before = sentEvents(await prepared(db, [pending]));
      const added = await detected({ referenceAt: hoursBefore(1) });

      const after = sentEvents(await prepared(db, [pending]));

      expect(before).toStrictEqual([]);
      expect(after).toStrictEqual([[added, '2026-11-20T14:00:00+00:00']]);
    });

    it("[CL-DET-23] submits only the item's parts still pending, not marked failed, of active players, and gives null when none is left", async () => {
      const world = await onePlayer();
      await follow(db, 'p02', { displayName: 'Tavish Brook' });
      await follow(db, 'p04', { displayName: 'Dario Quint' });
      await follow(db, 'p07', { displayName: 'Lio Marchetti', status: 'paused' });
      const failed = await part(db, world, {
        playerId: SECOND,
        classificationFailedAt: COLLECTED,
      });
      const classified = await part(db, world, {
        playerId: CLASSIFIED,
        status: 'classified',
        queueEntryKind: null,
        queuedAt: null,
      });
      const paused = await part(db, world, { playerId: PAUSED });
      const all = [world.pending, failed, classified, paused];

      const request = await prepared(db, all);
      const none = await prepareRequest(db, itemOf([failed, classified, paused]));
      // The pending part of the active player is left out of this item.
      const otherItem = await prepareRequest(db, itemOf([failed]));

      expect(request.parts.map(({ id }) => id)).toStrictEqual([world.pending.id]);
      expect(none).toBeNull();
      expect(otherItem).toBeNull();
    });
  },
);
