import assert from 'node:assert/strict';

import { PGlite } from '@electric-sql/pglite';
import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetSection,
  insertSheetSnapshot,
  leaguePlayerId,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import type { AlertSheetRow } from '@/lib/alerts';
import type { Database, getDb } from '@/lib/db';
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
// When the sheets are produced: before every game of the league that the tests expect.
const PRODUCED = toEpochMs(Date.UTC(2026, 10, 8, 17));
// Team 1's games of Tuesday 10 and Friday 13 November 2026 in the US.
const FIRST_DAY = '2026-11-10';
const SECOND_DAY = '2026-11-13';
// 3 h 20 before the first game, which starts at 01:30 on the 11th in Paris.
const AHEAD_MS = 3 * HOUR_MS + HOUR_MS / 3;

/** The block of a build that serves `lot`, which reads the lot when it loads. */
async function blockOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { OpenAlertsBlock } = await import('./open-alerts');
  return OpenAlertsBlock;
}

/** The block of the Lot 2 build, rendered as Home renders it. */
async function openBlock(): Promise<HTMLElement> {
  const OpenAlertsBlock = await blockOfLot('2');
  return render(await OpenAlertsBlock()).container;
}

/** The lines of the block's list, in their order. */
const linesOf = () =>
  within(screen.getByRole('list', { name: 'Open alert sheets' })).getAllByRole('listitem');

/** The label of a fact: the text of its button for a term that opens its definition. */
const labelOf = (term: HTMLElement): string | null =>
  (within(term).queryByRole('button') ?? term).textContent;

/** The facts of a line: each label and the text of its value. */
function factsOf(line: HTMLElement): readonly (readonly [string | null, string | null])[] {
  const values = within(line).getAllByRole('definition');
  return within(line)
    .getAllByRole('term')
    .map((term, index) => [labelOf(term), values[index]?.textContent ?? null] as const);
}

/** The value that the line writes under `label`, or null when it writes none. */
const factOf = (line: HTMLElement, label: string): string | null =>
  factsOf(line).find(([term]) => term === label)?.[1] ?? null;

/** The address that each line links to, in their order. */
const linkedSheets = () =>
  linesOf().map((line) => within(line).getByRole('link').getAttribute('href'));

/** The terms of the line that open their definition, in their order. */
const termsOf = (line: HTMLElement) =>
  within(line)
    .queryAllByRole('button')
    .map((button) => button.textContent);

/** The statements that `db` sends while `read` runs. */
async function statementsOf(db: Database, read: () => Promise<unknown>): Promise<number> {
  const client: unknown = Reflect.get(db, '$client');
  assert.ok(client instanceof PGlite);
  const query = vi.spyOn(client, 'query');
  await read();
  const count = query.mock.calls.length;
  query.mockRestore();
  return count;
}

describe('the open-alerts block of Home', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  type SheetShape = Readonly<{
    playerId?: string;
    status?: AlertSheetRow['status'];
    cancellationReason?: AlertSheetRow['cancellationReason'];
    isLate?: boolean;
    /** The US day of team 1's game that the sheet expects, none for an unknown game. */
    gameDay?: string;
    isStartTimeTbd?: boolean;
    /** What the sheet holds at issue: a frozen profile, unless still computed or without a case. */
    profile?: 'frozen' | 'pending' | 'none';
    producedAt?: AlertSheetRow['producedAt'];
  }>;

  /** A sheet of `shape`, of the media storm, its expected game and its profile at issue; gives its path. */
  async function sheet(shape: SheetShape = {}): Promise<string> {
    const {
      playerId = leaguePlayerId('p01'),
      gameDay,
      isStartTimeTbd,
      profile = 'frozen',
      ...columns
    } = shape;
    const { id } = await insertAlertSheet(db, {
      playerId,
      overrides: { producedAt: new Date(PRODUCED), ...columns },
    });
    const section = await insertSheetSection(db, {
      alertSheetId: id,
      overrides: profile === 'pending' ? { profileState: 'pending', frozenAt: null } : {},
    });
    if (profile === 'frozen') {
      await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
    }
    const game = gameDay === undefined ? null : await teamOneGameOn(db, gameDay);
    await insertExpectedGame(db, {
      alertSheetId: id,
      gameId: game?.gameId ?? null,
      overrides: isStartTimeTbd === undefined ? {} : { isStartTimeTbd },
    });
    return `/alerts/${String(id)}`;
  }

  /** Sets the clock `beforeMs` ahead of the first game, after it for a negative value. */
  async function setClockBeforeFirstGame(beforeMs: number): Promise<EpochMs> {
    const { scheduledStartAt } = await teamOneGameOn(db, FIRST_DAY);
    const at = toEpochMs(scheduledStartAt - beforeMs);
    onTestFinished(installFakeClock(fixedClock(at)));
    return at;
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(PRODUCED)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    harness.getDb.mockClear();
    harness.getDb.mockResolvedValue({ ok: true, db });
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db, { overrides: { displayName: 'Rowan Quill' } });
    await insertPlayer(db, { source: 'p02', overrides: { displayName: 'Ansel Varga' } });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-16] is absent while the build serves Lot 1, before any database read', async () => {
    await sheet({ gameDay: FIRST_DAY });
    const OpenAlertsBlock = await blockOfLot('1');

    await expect(OpenAlertsBlock()).resolves.toBeNull();
    expect(harness.getDb).toHaveBeenCalledTimes(0);
  });

  it('[IHM-19] is absent, heading included, while no sheet is open, closed and canceled sheets aside', async () => {
    await sheet({ status: 'closed', gameDay: FIRST_DAY });
    await sheet({ status: 'canceled', cancellationReason: 'all_events_dismissed' });

    const view = await openBlock();

    expect(view).toBeEmptyDOMElement();
  });

  it('[IHM-19] [CL-IHM-22] lists the open sheets only, nearest tip-off first, then those with no known game, the highest number first', async () => {
    // The later game is seeded first, under the lower number, and produced last: neither the
    // numbers nor the production instants are in the order of the tip-offs.
    const later = await sheet({
      gameDay: SECOND_DAY,
      producedAt: new Date(PRODUCED + HOUR_MS),
    });
    const sooner = await sheet({ gameDay: FIRST_DAY });
    // Two with no known game, produced at one instant: the higher number first.
    const firstUnknown = await sheet();
    const secondUnknown = await sheet();
    await sheet({ status: 'closed', gameDay: FIRST_DAY });
    await sheet({ status: 'canceled', cancellationReason: 'all_events_dismissed' });

    await openBlock();

    expect(screen.getByRole('heading', { level: 2, name: 'Open alert sheets' })).toBeVisible();
    expect(linkedSheets()).toStrictEqual([sooner, later, secondUnknown, firstUnknown]);
  });

  it('[IHM-19] [ALE-15] writes on each line its number, player, types, verdict with its valid cases at issue, game in the owner zone and time remaining', async () => {
    const path = await sheet({ gameDay: FIRST_DAY });
    await sheet({ gameDay: SECOND_DAY, playerId: leaguePlayerId('p02') });
    await sheet();
    await setClockBeforeFirstGame(AHEAD_MS);

    await openBlock();

    const [first, second, unknown] = linesOf();
    assert.ok(first && second && unknown);
    const link = within(first).getByRole('link', { name: `Sheet no. ${path.slice(8)}` });
    expect(link).toHaveAttribute('href', path);
    expect(factsOf(first)).toStrictEqual([
      ['Player', 'Rowan Quill'],
      ['Type', 'Media storm'],
      ['Expected game', 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US'],
      ['Time remaining', 'in 3 h 20'],
    ]);
    expect(second).toHaveTextContent(
      'Verdictpossible, increaseProfile confidenceMedium7 valid cases',
    );
    expect([
      factOf(second, 'Player'),
      factOf(second, 'Time remaining'),
      factOf(unknown, 'Expected game unknown'),
      factOf(unknown, 'Time remaining'),
    ]).toStrictEqual(['Ansel Varga', 'in 3 days', 'Schedule not published', null]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[IHM-19] [ALE-15] writes the expected game and counts the time remaining in the owner zone', async () => {
    await sheet({ gameDay: FIRST_DAY });
    await sheet({ gameDay: SECOND_DAY, isStartTimeTbd: true });
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    // 1 h 20 before the first game: already Wednesday in Paris, still Tuesday in New York.
    await setClockBeforeFirstGame(HOUR_MS + HOUR_MS / 3);

    await openBlock();

    const [first, second] = linesOf();
    assert.ok(first && second);
    expect([
      factOf(first, 'Expected game'),
      factOf(first, 'Time remaining'),
      factOf(second, 'Time remaining'),
    ]).toStrictEqual(['Tuesday 10 November 2026, 19:30 New York time', 'in 1 h 20', 'in 3 days']);
  });

  it('[ALE-15] [CL-ALE-23] [CL-STA-14] counts a game whose time is to be determined in whole days to its US date, never in hours', async () => {
    await sheet({ gameDay: FIRST_DAY, isStartTimeTbd: true });
    await sheet({ gameDay: SECOND_DAY, isStartTimeTbd: true });
    await setClockBeforeFirstGame(AHEAD_MS);

    await openBlock();

    const [today, later] = linesOf();
    assert.ok(today && later);
    expect(factOf(today, 'Expected game')).toBe('Tuesday 10 November 2026, time TBD');
    expect(factOf(today, 'Time remaining')).toBe('today');
    expect(factOf(later, 'Time remaining')).toBe('in 3 days');
  });

  it('[IHM-19] [CL-ALE-23] shows a late open sheet first, its game started, without a time remaining', async () => {
    const upcoming = await sheet({ gameDay: SECOND_DAY });
    const started = await sheet({ gameDay: FIRST_DAY, isLate: true });
    await setClockBeforeFirstGame(-HOUR_MS);

    await openBlock();

    expect(linkedSheets()).toStrictEqual([started, upcoming]);
    const [first, second] = linesOf();
    assert.ok(first && second);
    expect(within(first).getByText('Late', { exact: true })).toBeVisible();
    expect(factOf(first, 'Expected game')).toContain('Wednesday 11 November 2026');
    expect(factOf(first, 'Time remaining')).toBeNull();
    expect(factOf(second, 'Time remaining')).toBe('in 2 days');
  });

  it('[CL-ALE-27] says of a sheet without a profile whether it is being computed or its type has no measured case', async () => {
    await sheet({ profile: 'pending', gameDay: FIRST_DAY });
    await sheet({ profile: 'none', gameDay: SECOND_DAY });

    await openBlock();

    const [pending, unmeasured] = linesOf();
    expect(pending).toHaveTextContent('Profile being computed');
    expect(unmeasured).toHaveTextContent('No measured case for this type yet');
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of a term at its first label in the block only, the verdict on the first line that shows one', async () => {
    await sheet({ profile: 'pending', gameDay: FIRST_DAY });
    await sheet({ gameDay: SECOND_DAY });
    await sheet();

    await openBlock();

    const [first, second] = linesOf();
    assert.ok(first && second);
    expect(termsOf(first)).toStrictEqual(['Player', 'Type']);
    expect(termsOf(second)).toStrictEqual(['Verdict', 'Profile confidence']);
    expect(screen.getAllByRole('button')).toHaveLength(4);
  });

  it('[IHM-19] reads with as many statements for four lines as for one', async () => {
    await sheet({ gameDay: FIRST_DAY });
    const OpenAlertsBlock = await blockOfLot('2');
    const forOne = await statementsOf(db, async () => OpenAlertsBlock());
    await sheet({ gameDay: SECOND_DAY });
    await sheet({ gameDay: FIRST_DAY });
    await sheet();

    const forFour = await statementsOf(db, async () => OpenAlertsBlock());

    expect(forOne).toBeGreaterThan(0);
    expect(forFour).toBe(forOne);
  });

  it('fails, for the error screen to show, when the database cannot be reached', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const OpenAlertsBlock = await blockOfLot('2');

    await expect(OpenAlertsBlock()).rejects.toThrow(
      'The open alert sheets cannot be read: database-not-configured.',
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with sheets of each kind', async () => {
    await sheet({ gameDay: FIRST_DAY, isLate: true });
    await sheet({ profile: 'pending', gameDay: SECOND_DAY, isStartTimeTbd: true });
    await sheet({ profile: 'none' });
    await setClockBeforeFirstGame(AHEAD_MS);

    const view = await openBlock();

    await expect(axe.run(view, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
