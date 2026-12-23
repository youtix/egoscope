import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { articles, createTestDatabase } from '@/lib/db';
import { prefilterNew } from '@/lib/detection';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertBoxScores,
  insertDailyCount,
  insertDetectedEvent,
  insertEventMark,
  insertEventType,
  insertExposureCount,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, toEpochMs, toIsoDate, userDay } from '@/lib/time';

import type { Database, DatabaseResult, getDb } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// Sunday 8 November 2026, noon in New York and 18:00 in Paris: team 1 of the invented
// league plays next on the 10th, then on the 13th (the league's README).
const AT = toEpochMs(Date.UTC(2026, 10, 8, 17));
const ZONE = 'Europe/Paris';
const TODAY = userDay(AT, ZONE);
const A_PLAYER = leaguePlayerId('p01');
const ANOTHER_PLAYER = leaguePlayerId('p02');
const UNKNOWN_PLAYER = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const DETECTED_EVENT_DEFINITION = 'An event that the daily detection found in the press.';
const TYPE_DEFINITION = 'A category of events, defined by a type sheet you validated.';
const DETECTION_CONFIDENCE_DEFINITION =
  "A score from 0 to 100 that the classification gives a fact, the model's own rating rather than a probability; below the detection threshold, no event is created.";
const AFTER_TIP_OFF = 'Detected after tip-off';
// The smallest page that `display.listPageSize` allows.
const PAGE_SIZE = 10;

/** The block of a build that serves `lot`, imported afresh so that it reads that lot. */
async function blockOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { DetectedBlock } = await import('./detected-block');
  return DetectedBlock;
}

/** The lines that hold a button of the name `name`, by their index, one entry for each button. */
function linesOfButtons(name: string): readonly number[] {
  const items = screen.getAllByRole('listitem');
  return screen
    .getAllByRole('button', { name })
    .map((button) => items.findIndex((item) => item.contains(button)));
}

/** A database of the test's own, which the block reaches through `getDb()`, at the instant `at`. */
async function servedDatabase(at: EpochMs = AT): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(at)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  await setOwnerParam(database.db, 'display.timeZone', ZONE);
  return database.db;
}

/** Renders the block of `playerId` in Lot 2 and gives the text that the indicator shows under its label. */
async function exposureShown(playerId: string): Promise<string | null> {
  const DetectedBlock = await blockOfLot('2');
  render(await DetectedBlock({ playerId }));
  expect(screen.getByText('Exposure', { exact: true })).toBeVisible();
  return screen.getByText(/ citing this player, over the last /u).textContent;
}

/** The words of a term's label, without the definition that a first label holds beside them. */
const labelOf = (term: HTMLElement): string =>
  (within(term).queryByRole('button') ?? term).textContent;

/** Each listed event's facts, each as its label and its value, in the list's order. */
function listedFacts(): readonly (readonly (readonly [string, string | undefined])[])[] {
  return screen.getAllByRole('listitem').map((item) => {
    const values = within(item).getAllByRole('definition');
    return within(item)
      .getAllByRole('term')
      .map((term, index) => [labelOf(term), values[index]?.textContent] as const);
  });
}

/** The first player, with the invented league's games, so that tip-offs are known. */
async function playerWithGames(db: Database) {
  await insertEventType(db);
  await insertLeagueSeason(db, '2026-27');
  const player = await insertPlayer(db);
  await insertBoxScores(db, { playerId: player.id, source: 'p01', season: '2026-27' });
  const expected = await teamOneGameOn(db, '2026-11-10');
  return { player, expected };
}

/** A detected event of `playerId`, with the columns of `overrides`. */
async function detectedWith(
  db: Database,
  playerId: string,
  overrides: NonNullable<Parameters<typeof insertDetectedEvent>[1]['overrides']> = {},
) {
  return insertDetectedEvent(db, { playerId, overrides });
}

/** The instant `hours` hours before the test's clock. */
const hoursAgo = (hours: number): Date => new Date(AT - hours * HOUR_MS);

/** Four events of the player: a rated one with two marks, two dismissals and the owner's own. */
async function everyKind(db: Database) {
  const { player, expected } = await playerWithGames(db);
  const rated = await detectedWith(db, player.id, {
    createdAt: new Date(expected.scheduledStartAt + HOUR_MS),
    detectionConfidence: 92,
  });
  await insertEventMark(db, { playerEventId: rated.id });
  const owners = await detectedWith(db, player.id, {
    createdAt: hoursAgo(1),
    classificationOrigin: 'user',
    detectionConfidence: null,
  });
  const after = await detectedWith(db, player.id, {
    createdAt: hoursAgo(2),
    detectedStatus: 'dismissed',
    dismissalReason: 'old_fact',
    dismissedAt: new Date(expected.scheduledStartAt),
    detectionConfidence: 81,
  });
  const before = await detectedWith(db, player.id, {
    createdAt: hoursAgo(3),
    detectedStatus: 'dismissed',
    dismissalReason: 'not_an_event',
    dismissedAt: new Date(expected.scheduledStartAt - 1),
    detectionConfidence: 74,
  });
  return { player, rated, owners, after, before };
}

/** Writes `count` events of a new player, newest first by one hour each, with pages of 10. */
async function playerWithEvents(db: Database, count: number) {
  const { player } = await playerWithGames(db);
  await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
  const written = [];
  for (let n = 0; n < count; n += 1) {
    written.push(await detectedWith(db, player.id, { createdAt: hoursAgo(n) }));
  }
  return { player, written };
}

describe('DetectedBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    harness.getDb.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('where it shows nothing', () => {
    it('[IHM-16] [JOU-26] renders nothing in Lot 1 and never asks for the database', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      const DetectedBlock = await blockOfLot('1');

      const { container } = render(await DetectedBlock({ playerId: player.id }));

      expect(container).toBeEmptyDOMElement();
      expect(harness.getDb).not.toHaveBeenCalled();
    });

    it('[JOU-26] renders nothing for an identifier that is no uuid, and never asks for the database', async () => {
      await servedDatabase();
      const DetectedBlock = await blockOfLot('2');

      const { container } = render(await DetectedBlock({ playerId: 'not-a-player' }));

      expect(container).toBeEmptyDOMElement();
      expect(harness.getDb).not.toHaveBeenCalled();
    });

    it('[JOU-26] renders nothing for a uuid that names no player', async () => {
      await servedDatabase();
      const DetectedBlock = await blockOfLot('2');

      const { container } = render(await DetectedBlock({ playerId: UNKNOWN_PLAYER }));

      expect(container).toBeEmptyDOMElement();
      expect(harness.getDb).toHaveBeenCalledOnce();
    });

    it('fails with the reason when the database cannot be reached', async () => {
      const unreachable: DatabaseResult = {
        ok: false,
        error: { kind: 'database-not-configured' },
      };
      harness.getDb.mockResolvedValue(unreachable);
      const DetectedBlock = await blockOfLot('2');

      await expect(DetectedBlock({ playerId: UNKNOWN_PLAYER })).rejects.toThrow(
        'The detected events block cannot be read: database-not-configured.',
      );
    });
  });

  describe('the exposure indicator', () => {
    it('[JOU-03] [DET-57] [CL-JOU-19] sums the counts of the 30 days ending today, the first day of the period in and the day before it out, those of other players out', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      await insertPlayer(db, { source: 'p02' });
      const counts: readonly [string, number, number][] = [
        [A_PLAYER, 0, 3],
        [A_PLAYER, -29, 4],
        [A_PLAYER, -30, 50],
        [A_PLAYER, 1, 200],
        [ANOTHER_PLAYER, -1, 1000],
      ];
      for (const [playerId, offset, articleCount] of counts) {
        await insertExposureCount(db, {
          playerId,
          countedOn: addDays(TODAY, offset),
          overrides: { articleCount },
        });
      }

      await expect(exposureShown(player.id)).resolves.toBe(
        '7 articles citing this player, over the last 30 days',
      );
    });

    it('[JOU-03] reads the period from players.exposureWindowDays, 7 days then 1 day', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      for (const [offset, articleCount] of [
        [0, 2],
        [-6, 5],
        [-7, 40],
      ] as const) {
        await insertExposureCount(db, {
          playerId: player.id,
          countedOn: addDays(TODAY, offset),
          overrides: { articleCount },
        });
      }
      await setOwnerParam(db, 'players.exposureWindowDays', 7);

      await expect(exposureShown(player.id)).resolves.toBe(
        '7 articles citing this player, over the last 7 days',
      );
    });

    it('[JOU-03] writes one article and one day in the singular', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      await insertExposureCount(db, {
        playerId: player.id,
        countedOn: TODAY,
        overrides: { articleCount: 1 },
      });
      await insertExposureCount(db, {
        playerId: player.id,
        countedOn: addDays(TODAY, -1),
        overrides: { articleCount: 9 },
      });
      await setOwnerParam(db, 'players.exposureWindowDays', 1);

      await expect(exposureShown(player.id)).resolves.toBe(
        '1 article citing this player, over the last 1 day',
      );
    });

    it('[JOU-03] writes a count of a thousand articles and more with its thousands grouped', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      await insertExposureCount(db, {
        playerId: player.id,
        countedOn: TODAY,
        overrides: { articleCount: 1200 },
      });

      await expect(exposureShown(player.id)).resolves.toBe(
        '1,200 articles citing this player, over the last 30 days',
      );
    });

    it('[JOU-03] writes 0 articles for a player that nothing cited', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);

      await expect(exposureShown(player.id)).resolves.toBe(
        '0 articles citing this player, over the last 30 days',
      );
    });

    it('[JOU-03] [CL-JOU-19] counts the period in days of the owner’s zone, west of UTC', async () => {
      // 05:00 UTC on 8 November: 06:00 on the 8th in Paris, still the 7th at 21:00 in Los Angeles.
      const db = await servedDatabase(toEpochMs(Date.UTC(2026, 10, 8, 5)));
      await setOwnerParam(db, 'display.timeZone', 'America/Los_Angeles');
      await setOwnerParam(db, 'players.exposureWindowDays', 2);
      const player = await insertPlayer(db);
      for (const [day, articleCount] of [
        ['2026-11-08', 100],
        ['2026-11-07', 3],
        ['2026-11-06', 4],
        ['2026-11-05', 50],
      ] as const) {
        await insertExposureCount(db, {
          playerId: player.id,
          countedOn: toIsoDate(day),
          overrides: { articleCount },
        });
      }

      await expect(exposureShown(player.id)).resolves.toBe(
        '7 articles citing this player, over the last 2 days',
      );
    });

    it('[CA-DET-36] [DET-57] [JOU-03] [CL-DET-14] still counts the 12 articles of 20 days ago that the purge deleted, with the not-relevant retention at 7 days', async () => {
      const db = await servedDatabase();
      await setOwnerParam(db, 'collection.notRelevantRetentionDays', 7);
      const player = await insertPlayer(db);
      const { id: pressSourceId } = await insertPressSource(db);
      const collectedAt = AT - 20 * DAY_MS;
      await insertDailyCount(db, {
        pressSourceId,
        collectedOn: userDay(toEpochMs(collectedAt), ZONE),
      });
      for (let n = 1; n <= 12; n += 1) {
        await insertArticle(db, {
          pressSourceId,
          overrides: {
            title: `${player.displayName} is the talk of the week, part ${String(n)}`,
            titleKey: `exposure-article-${String(n)}`,
            excerpt: null,
            retainedPublishedAt: new Date(collectedAt),
            firstCollectedAt: new Date(collectedAt),
          },
        });
      }
      await expect(prefilterNew(db)).resolves.toMatchObject({
        ok: true,
        value: { articlesReceived: 12 },
      });
      // The purge of the collection, not built yet, deletes the articles and their parts.
      await db.delete(articles).where(eq(articles.firstPressSourceId, pressSourceId));

      await expect(exposureShown(player.id)).resolves.toBe(
        '12 articles citing this player, over the last 30 days',
      );
    });
  });

  describe('the detected events', () => {
    it('[JOU-26] [DET-43] [DET-25] [DET-32] [DET-33] lists his events newest created first, with the confidence or "You", the reason and position of a dismissal and the marks, each type linking to its page', async () => {
      const db = await servedDatabase();
      const { player, rated, owners, after, before } = await everyKind(db);
      const DetectedBlock = await blockOfLot('2');

      render(await DetectedBlock({ playerId: player.id }));

      const block = screen.getByRole('region', { name: 'Detected events' });
      expect(
        within(block).getByRole('heading', { level: 2, name: 'Detected events' }),
      ).toBeVisible();
      expect(listedFacts()).toStrictEqual([
        [
          ['Type', 'Media storm'],
          ['Detection confidence', '92'],
          ['Marks', `Dating to verify, ${AFTER_TIP_OFF}`],
        ],
        [
          ['Type', 'Media storm'],
          ['Detection confidence', 'You'],
        ],
        [
          ['Type', 'Media stormDismissed'],
          ['Detection confidence', '81'],
          ['Dismissal reason', 'Old fact, after tip-off'],
        ],
        [
          ['Type', 'Media stormDismissed'],
          ['Detection confidence', '74'],
          ['Dismissal reason', 'Not an event, before tip-off'],
        ],
      ]);
      expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toStrictEqual(
        [rated, owners, after, before].map(({ id }) => `/events/${String(id)}`),
      );
    });

    it('[IHM-56] says why a player without a detected event has none, and what fills the list', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      const DetectedBlock = await blockOfLot('2');

      render(await DetectedBlock({ playerId: player.id }));

      expect(
        screen.getByRole('heading', { level: 3, name: 'No detected event yet' }),
      ).toBeVisible();
      expect(
        screen.getByText(
          'The daily detection has found no event for this player in the press: the events it finds, dismissed ones included, appear here.',
        ),
      ).toBeVisible();
      expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
    });

    it('[JOU-26] lists no detected event of another player', async () => {
      const db = await servedDatabase();
      const { player } = await playerWithGames(db);
      await insertPlayer(db, { source: 'p02' });
      await detectedWith(db, ANOTHER_PLAYER);
      const own = await detectedWith(db, player.id);
      const DetectedBlock = await blockOfLot('2');

      render(await DetectedBlock({ playerId: player.id }));

      expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toStrictEqual([
        `/events/${String(own.id)}`,
      ]);
    });

    it('[JOU-26] [IHM-32] shows no link to the detected events of the player while his events fit in one page', async () => {
      const db = await servedDatabase();
      const { player } = await playerWithEvents(db, PAGE_SIZE);
      const DetectedBlock = await blockOfLot('2');

      render(await DetectedBlock({ playerId: player.id }));

      expect(screen.getAllByRole('listitem')).toHaveLength(PAGE_SIZE);
      expect(
        screen.queryByRole('link', { name: 'Show every detected event of this player' }),
      ).not.toBeInTheDocument();
    });

    it('[JOU-26] [IHM-32] shows the first page of his events and a link to the detected events filtered by him when there are more', async () => {
      const db = await servedDatabase();
      const { player, written } = await playerWithEvents(db, PAGE_SIZE + 1);
      const DetectedBlock = await blockOfLot('2');

      render(await DetectedBlock({ playerId: player.id }));

      const shown = screen
        .getAllByRole('link', { name: 'Media storm' })
        .map((link) => link.getAttribute('href'));
      expect(shown).toStrictEqual(
        written.slice(0, PAGE_SIZE).map(({ id }) => `/events/${String(id)}`),
      );
      expect(
        screen.getByRole('link', { name: 'Show every detected event of this player' }),
      ).toHaveAttribute('href', `/detected-events?player=${player.id}`);
    });

    it('[IHM-15] [CL-IHM-26] opens the definitions of "type" and "detection confidence" at their first labels in the block and writes the later ones as text', async () => {
      const db = await servedDatabase();
      const { player } = await everyKind(db);
      const DetectedBlock = await blockOfLot('2');

      render(await DetectedBlock({ playerId: player.id }));

      expect(screen.getAllByRole('listitem')).toHaveLength(4);
      expect(linesOfButtons('Type')).toStrictEqual([0]);
      expect(screen.getByText(TYPE_DEFINITION)).toBeInTheDocument();
      expect(linesOfButtons('Detection confidence')).toStrictEqual([0]);
      expect(screen.getByText(DETECTION_CONFIDENCE_DEFINITION)).toBeInTheDocument();
    });

    it('[IHM-15] [CL-IHM-26] writes the heading as the glossary term "detected event", which opens its definition', async () => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      const DetectedBlock = await blockOfLot('2');

      render(await DetectedBlock({ playerId: player.id }));

      const heading = screen.getByRole('heading', { level: 2 });
      expect(within(heading).getByRole('button', { name: 'Detected events' })).toBeVisible();
      expect(within(heading).getByText(DETECTED_EVENT_DEFINITION)).toBeInTheDocument();
    });

    it.each([
      [
        'with every kind of event',
        async (db: Database) => {
          const { player } = await everyKind(db);
          return player;
        },
      ],
      ['with none', async (db: Database) => insertPlayer(db)],
    ])('[IHM-61] passes the WCAG 2.2 AA rules %s', async (_name, prepare) => {
      const db = await servedDatabase();
      const player = await prepare(db);
      const DetectedBlock = await blockOfLot('2');

      const { container } = render(await DetectedBlock({ playerId: player.id }));

      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    });
  });
});
