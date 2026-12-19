import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, sensitivityProfiles, trackedCases } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertCalendarCase,
  insertCategoryChange,
  insertDetectedTrackedCase,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertTrackedCase,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Sunday 8 November 2026, noon in New York: the league's 2026-27 season is played up to the
// 7th, and team 1 plays next on the 10th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const HOUR_MS = 3_600_000;
// The detected events' reference instant, that morning, and the creation of the last case.
const REFERENCE = toEpochMs(Date.UTC(2026, 10, 8, 12));
const CREATED = toEpochMs(Date.UTC(2026, 10, 8, 13));
const PLAYER = leaguePlayerId('p01');
// A reference instant after the season's last game, with no game to expect: 1 July 2027.
const AFTER_SEASON = toEpochMs(Date.UTC(2027, 6, 1));
const OTHER_PLAYER = leaguePlayerId('p02');
const TRADE_REQUEST = 'trade-request';
// Team 1's game of Tuesday 10 November 2026 in the US starts at 01:30 on the 11th in Paris.
const GAME_IN_FULL = 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US';
// Its game of Friday 13 November 2026 in the US starts at 01:30 on the 14th in Paris.
const NEXT_GAME_IN_FULL = 'Saturday 14 November 2026, 01:30 Paris time — Friday evening in the US';
// A stored forecast: the player's profile, a probable increase of 0.6 on twelve cases.
const FORECAST_COLUMNS = {
  forecastSource: 'player_profile',
  forecastLevel: 'probable',
  forecastDirection: 'increase',
  announcedMeanGap: 0.6,
  forecastCaseCount: 12,
  forecastProfileConfidence: 'medium',
} as const;
// Three valid tracked cases with a mean gap of +0.25, in a range from +0.05 to +0.45.
const TRACKED_VALID = 3;

/** The block of a build that serves `lot`, which reads the lot when it loads. */
async function blockOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { TrackingBlock } = await import('./tracking-block');
  return TrackingBlock;
}

/** The block of the player of the Lot 2 build, rendered as the page renders it. */
async function openBlock(playerId: string = PLAYER): Promise<HTMLElement> {
  const TrackingBlock = await blockOfLot('2');
  return render(await TrackingBlock({ playerId })).container;
}

/** The facts of a line in their order: each label, a glossary term's own button when it is one, and the text of its value. */
function factsOf(line: HTMLElement): readonly (readonly [string | null, string | null])[] {
  const values = within(line).getAllByRole('definition');
  return within(line)
    .getAllByRole('term')
    .map(
      (term, index) =>
        [
          within(term).queryByRole('button')?.textContent ?? term.textContent,
          values[index]?.textContent ?? null,
        ] as const,
    );
}

/** The lines of the tracked cases, by the heading of each. */
const caseLines = (view: HTMLElement): HTMLElement[] =>
  within(view)
    .getAllByRole('listitem')
    .filter((item) => item.hasAttribute('aria-labelledby'));

describe('the tracking block', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  /** A tracked case of a detected media storm dated that morning, created at `createdAt`, with `overrides` of its case; gives its case and its event. */
  async function trackedCaseOf(
    createdAt: number,
    overrides: Parameters<typeof insertAwaitingCase>[1]['overrides'] = {},
  ) {
    const tracked = await insertDetectedTrackedCase(db, {
      playerId: PLAYER,
      overrides: {
        createdAt: new Date(createdAt),
        computedAt: new Date(createdAt),
        referenceInstantAt: new Date(REFERENCE),
        ...overrides,
      },
    });
    const [event] = await db
      .select({ id: events.id, description: events.description })
      .from(events)
      .where(eq(events.caseId, tracked.caseId));
    if (event === undefined) {
      throw new Error(`The detected case ${String(tracked.caseId)} holds no event.`);
    }
    return { tracked, event };
  }

  /** Stores the forecast of `state` of the tracked case, frozen at `frozenAt`. */
  async function storeForecast(trackedCaseId: number, state: 'frozen' | 'late', frozenAt: number) {
    await db
      .update(trackedCases)
      .set({ ...FORECAST_COLUMNS, forecastState: state, forecastFrozenAt: new Date(frozenAt) })
      .where(eq(trackedCases.id, trackedCaseId));
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    harness.getDb.mockResolvedValue({ ok: true, db });
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    await insertBoxScores(db, { playerId: PLAYER, source: 'p01', season: '2026-27' });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-16] is absent while the build serves Lot 1, before any database read', async () => {
    await trackedCaseOf(CREATED);
    const TrackingBlock = await blockOfLot('1');

    await expect(TrackingBlock({ playerId: PLAYER })).resolves.toBeNull();
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[CL-IHM-19] is absent for an address that holds no player identifier, and sends nothing to the database', async () => {
    const TrackingBlock = await blockOfLot('2');

    await expect(TrackingBlock({ playerId: 'p01' })).resolves.toBeNull();
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[IHM-22] [SUI-03] [SUI-06] [SUI-22] lists his tracked cases newest first, each with its event, type, game, recording, forecast state and category, linking to its case', async () => {
    const game = await teamOneGameOn(db, '2026-11-10');
    const left = await trackedCaseOf(CREATED - 2 * HOUR_MS, {
      status: 'not_measurable',
      statusReason: 'no_game_within_window',
    });
    await db
      .update(trackedCases)
      .set({ forecastState: 'none', forecastSource: 'none', forecastFrozenAt: new Date(NOW) })
      .where(eq(trackedCases.id, left.tracked.id));
    const measured = await trackedCaseOf(CREATED - HOUR_MS, {
      measuredGameId: game.gameId,
      statusReason: 'baseline_building',
    });
    await storeForecast(measured.tracked.id, 'frozen', game.scheduledStartAt);
    await insertCategoryChange(db, {
      trackedCaseId: measured.tracked.id,
      overrides: { category: 'neutral', normalizedGap: 0.1, gapStatus: 'provisional' },
    });
    await db
      .update(trackedCases)
      .set({ category: 'neutral' })
      .where(eq(trackedCases.id, measured.tracked.id));
    const awaiting = await trackedCaseOf(CREATED);
    const nextGame = await teamOneGameOn(db, '2026-11-13');
    const late = await trackedCaseOf(nextGame.scheduledStartAt + HOUR_MS, {
      measuredGameId: nextGame.gameId,
      statusReason: 'baseline_building',
    });
    await storeForecast(late.tracked.id, 'late', nextGame.scheduledStartAt + 2 * HOUR_MS);
    await db
      .update(trackedCases)
      .set({ category: 'confirmed' })
      .where(eq(trackedCases.id, late.tracked.id));

    const view = await openBlock();

    const lines = caseLines(view);
    const caseLinks = lines.map((line) =>
      within(line).getByRole('link', { name: 'Open the case' }).getAttribute('href'),
    );
    expect(caseLinks).toStrictEqual(
      [late, awaiting, measured, left].map(({ tracked }) => `/cases/${String(tracked.caseId)}`),
    );
    expect(lines.map((line) => within(line).getByRole('heading').textContent)).toStrictEqual([
      'Media storm',
      'Media storm',
      'Media storm',
      'Media storm',
    ]);
    expect(lines.map((line) => factsOf(line))).toStrictEqual([
      [
        ['Event', late.event.description],
        ['Measured game', NEXT_GAME_IN_FULL],
        ['Recording', 'Recorded after tip-off'],
        ['Category', 'Confirmed'],
      ],
      [
        ['Event', awaiting.event.description],
        ['Expected game', GAME_IN_FULL],
        ['Recording', 'Recorded in time'],
      ],
      [
        ['Event', measured.event.description],
        ['Measured game', GAME_IN_FULL],
        ['Recording', 'Recorded in time'],
        ['Category', 'NeutralProvisional'],
      ],
      [
        ['Event', left.event.description],
        ['Expected game', GAME_IN_FULL],
        ['Recording', 'Recorded in time'],
        ['Category', 'None, the case left the measured status'],
      ],
    ]);
    const states = lines.map((line) => within(line).queryByRole('paragraph')?.textContent);
    expect(states).toStrictEqual([
      'Late forecast',
      'Awaiting game',
      'Frozen forecast',
      'No forecast',
    ]);
    const [, awaitingLine] = lines;
    const eventLink = within(awaitingLine ?? view).getByRole('link', {
      name: awaiting.event.description,
    });
    expect(eventLink).toHaveAttribute('href', `/events/${String(awaiting.event.id)}`);
  });

  it('[SUI-03] [SUI-08] [IHM-50] writes nothing of a forecast for a case with none stored that no longer awaits its game, no category while it awaits it, and no game to expect after the season', async () => {
    const left = await trackedCaseOf(CREATED - HOUR_MS, {
      status: 'not_measurable',
      statusReason: 'no_game_within_window',
      referenceInstantAt: new Date(AFTER_SEASON),
    });
    await trackedCaseOf(CREATED);

    const view = await openBlock();

    const [awaiting, leftLine] = caseLines(view);
    expect(within(leftLine ?? view).queryByRole('paragraph')).not.toBeInTheDocument();
    expect(factsOf(leftLine ?? view)).toStrictEqual([
      ['Event', left.event.description],
      ['Expected game', 'No upcoming game in the calendar'],
      ['Category', 'None, the case left the measured status'],
    ]);
    expect(awaiting?.textContent).not.toMatch(/Category|None, the case left the measured status/u);
  });

  it('[SEN-21] shows per type what his tracked cases say of his profile, its valid count and mean gap with its range in the view of tracked cases only, and no valid case for a type of which he has no profile yet', async () => {
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    await trackedCaseOf(CREATED);
    // A type of which he has no profile yet: no valid case, and no mean gap.
    const trade = await insertAwaitingCase(db, {
      playerId: PLAYER,
      overrides: { eventTypeId: TRADE_REQUEST, createdAt: new Date(CREATED - HOUR_MS) },
    });
    await insertTrackedCase(db, { caseId: trade.id });
    // A type of which he has a profile with no valid tracked case: its count, no mean gap.
    const game = await teamOneGameOn(db, '2026-11-10');
    const birthday = await insertCalendarCase(db, {
      playerId: PLAYER,
      derivedGameId: game.gameId,
      createdAt: toEpochMs(CREATED - 2 * HOUR_MS),
    });
    await insertTrackedCase(db, { caseId: birthday.case.id });
    await insertProfile(db, { playerId: PLAYER, eventTypeId: BIRTHDAY, view: 'tracked_only' });
    await insertProfile(db, { playerId: PLAYER });
    await insertProfile(db, { playerId: PLAYER, view: 'tracked_only' });
    await db
      .update(sensitivityProfiles)
      .set({
        validCount: TRACKED_VALID,
        trackedValidCount: TRACKED_VALID,
        historicalValidCount: 0,
        caseCount: sql`${sensitivityProfiles.caseCount} + ${TRACKED_VALID}`,
        eventCount: sql`${sensitivityProfiles.eventCount} + ${TRACKED_VALID}`,
        meanGap: 0.25,
        gapDispersion: 0.2,
        rangeLow: 0.05,
        rangeHigh: 0.45,
      })
      .where(
        and(
          eq(sensitivityProfiles.view, 'tracked_only'),
          eq(sensitivityProfiles.eventTypeId, 'media-storm'),
        ),
      );

    const view = await openBlock();

    expect(
      screen.getByRole('heading', { level: 3, name: 'Profiles from tracked cases only' }),
    ).toBeVisible();
    const types = within(view)
      .getAllByRole('listitem')
      .filter((item) => !item.hasAttribute('aria-labelledby'));
    expect(types.map((item) => within(item).getByRole('heading').textContent)).toStrictEqual([
      'Media storm',
      'Trade request',
      "Player's birthday",
    ]);
    expect(types.map((item) => item.textContent)).toStrictEqual([
      expect.stringMatching(
        /^Media storm3 valid cases: 3 tracked.*Mean gap\+0\.25.*from \+0\.05 to \+0\.45/u,
      ),
      'Trade request0 valid cases',
      "Player's birthday0 valid cases",
    ]);
  });

  it('[IHM-56] says why it is empty while he has no tracked case, whatever the cases of other players', async () => {
    await insertDetectedTrackedCase(db, { playerId: OTHER_PLAYER });

    const view = await openBlock();

    expect(screen.getByRole('heading', { level: 2, name: 'Tracked cases' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'No tracked case yet' })).toBeVisible();
    expect(
      screen.getByText(
        'a case is tracked when an event of the player is detected, or derived from the calendar before its game',
      ),
    ).toBeVisible();
    expect(within(view).queryAllByRole('listitem')).toStrictEqual([]);
    expect(screen.queryByText('Profiles from tracked cases only')).not.toBeInTheDocument();
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of a term at its first label in the block only', async () => {
    await trackedCaseOf(CREATED - HOUR_MS);
    await trackedCaseOf(CREATED);

    const view = await openBlock();

    expect(screen.getByRole('button', { name: 'Tracked cases' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Event' })).toHaveLength(1);
    const [first] = caseLines(view);
    expect(within(first ?? view).getByRole('button', { name: 'Event' })).toBeVisible();
  });

  it('fails, for the error screen to show, when the database cannot be reached', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const TrackingBlock = await blockOfLot('2');

    await expect(TrackingBlock({ playerId: PLAYER })).rejects.toThrow(
      'The tracked cases cannot be read: database-not-configured.',
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with tracked cases and empty', async () => {
    const game = await teamOneGameOn(db, '2026-11-10');
    const measured = await trackedCaseOf(CREATED - HOUR_MS, {
      measuredGameId: game.gameId,
      statusReason: 'baseline_building',
    });
    await storeForecast(measured.tracked.id, 'frozen', game.scheduledStartAt);
    await trackedCaseOf(CREATED);
    const withCases = await openBlock();

    await expect(axe.run(withCases, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    const empty = await openBlock(OTHER_PLAYER);

    await expect(axe.run(empty, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
