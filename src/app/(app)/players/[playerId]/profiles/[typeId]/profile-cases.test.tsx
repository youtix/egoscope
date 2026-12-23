import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { boxScores, cases, caseTriggeredCriteria, createTestDatabase, games } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedTrackedCase,
  insertHistoricalEvent,
  insertPlayer,
  insertValidCase,
  MEDIA_STORM,
  playerWithEveryStatus,
  profiledPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { formatGameTime, gameDay, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { ProfileCases } from './profile-cases';
import { ProfileSummaryView } from './profile-summary';
import { profileScreen } from './queries';

import type { Database } from '@/lib/db';
import type { ProfiledPlayer } from '@/lib/testing';
import type { ReactNode } from 'react';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
// The summary beside the block records the first view of a profile, which no test here reads.
vi.mock(import('./first-view-actions'), () => ({ recordFirstProfileView: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The season of the profiled player's games, and the place of the game of the second
// excluded case among them, after his seven valid cases and the world's excluded one.
const MEASURED_SEASON = '2024-25';
const SECOND_EXCLUDED_GAME = 8;
const DAY_MS = 86_400_000;
// A uuid that names no player.
const UNKNOWN_PLAYER = '0b6f3c1e-2d4a-4e5f-9a8b-7c6d5e4f3a2b';
// An owner's zone that is neither UTC nor the default one, Paris.
const TOKYO = 'Asia/Tokyo';

/** A case of the profiled player excluded by the owner, on his game after the world's excluded one, with its event and that game's tip-off. */
async function insertManuallyExcludedCase(
  db: Database,
  profiled: ProfiledPlayer,
): Promise<Readonly<{ id: number; tipOff: Date }>> {
  const { player, imported } = profiled;
  const [game] = await db
    .select({ id: games.id, tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, player.id), eq(games.season, MEASURED_SEASON)))
    .orderBy(asc(games.scheduledStartAt))
    .offset(SECOND_EXCLUDED_GAME)
    .limit(1);
  if (game === undefined) {
    throw new Error('The profiled player has no game for a second excluded case.');
  }
  const eventOn = gameDay(toEpochMs(game.tipOff.getTime() - DAY_MS));
  const excluded = await insertValidCase(db, {
    playerId: player.id,
    measuredGameId: game.id,
    eventOn,
    overrides: { status: 'excluded' },
  });
  await db
    .insert(caseTriggeredCriteria)
    .values({ caseId: excluded.id, criterion: 'manual', condition: null, triggeringValues: {} });
  await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: { referenceDateOn: eventOn, caseId: excluded.id },
  });
  return { id: excluded.id, tipOff: game.tipOff };
}

/**
 * A database of its own, which the screen reads and the test closes, with the world of
 * a player with cases of every status: seven valid media storms, two excluded, one of
 * them by the owner, one not measurable, one awaiting its game, and a tracked birthday.
 */
async function everyStatusDatabase() {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  getDb.mockResolvedValue({ ok: true, db: database.db });
  const profiled = await profiledPlayer(database.db);
  const { id: manuallyExcluded, tipOff } = await insertManuallyExcludedCase(database.db, profiled);
  const world = await playerWithEveryStatus(database.db, profiled);
  return { db: database.db, playerId: profiled.player.id, world, manuallyExcluded, tipOff };
}

/** The block of the profile at the address of `playerId` and `typeId`, with `params`. */
async function blockOf(
  playerId: string,
  typeId: string,
  params: Readonly<Record<string, string>> = {},
): Promise<ReactNode> {
  return ProfileCases({ playerId, typeId, searchParams: Promise.resolve(params) });
}

/** The fact of the excluded cases that the summary beside the block shows on `db`, and its reasons, each with its count. */
async function summaryExcluded(
  db: Database,
  playerId: string,
): Promise<Readonly<{ fact: string | null; reasons: readonly (string | null)[] }>> {
  const shown = await profileScreen(db, playerId, MEDIA_STORM);
  if (shown === null) {
    throw new Error('The profiled player has no media storm profile.');
  }
  const view = render(<ProfileSummaryView screen={shown} zone="Europe/Paris" />);
  const labels = within(view.container)
    .getAllByRole('term')
    .map((term) => within(term).queryByRole('button')?.textContent ?? term.textContent);
  const fact = within(view.container).getAllByRole('definition')[
    labels.indexOf('Excluded (doubtful case)')
  ];
  const result = {
    fact: fact?.textContent ?? null,
    reasons:
      fact === undefined
        ? []
        : within(fact)
            .getAllByRole('listitem')
            .map((item) => item.textContent),
  };
  view.unmount();
  return result;
}

/** The group of the list, a region named by its heading, whose name starts with `name`. */
const groupNamed = (name: string): HTMLElement =>
  screen.getByRole('region', { name: new RegExp(`^${name}`, 'u') });

/** The addresses of the links that open a case, in a group. */
const caseLinks = (group: HTMLElement): readonly (string | null)[] =>
  within(group)
    .getAllByRole('link', { name: 'Open the case' })
    .map((link) => link.getAttribute('href'));

/** How many times each text shows, whole, in `group`. */
const countsIn = (group: HTMLElement, texts: readonly string[]): readonly number[] =>
  texts.map((text) => within(group).queryAllByText(text).length);

describe('ProfileCases', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-24] [SEN-40] [IHM-48] [IHM-46] lists the valid cases of the profile, each with its origin in full, each opening its page', async () => {
    const { db, playerId } = await everyStatusDatabase();
    const measured = await db
      .select({ id: cases.id })
      .from(cases)
      .where(
        and(
          eq(cases.playerId, playerId),
          eq(cases.eventTypeId, MEDIA_STORM),
          eq(cases.status, 'measured'),
        ),
      );

    render(await blockOf(playerId, MEDIA_STORM));

    const valid = groupNamed('Valid cases');
    expect(valid).toHaveAccessibleName(/^Valid cases\s?7$/u);
    expect(countsIn(valid, ['Historical', 'Tracked'])).toStrictEqual([7, 0]);
    expect(caseLinks(valid)).toHaveLength(7);
    expect(new Set(caseLinks(valid))).toStrictEqual(
      new Set(measured.map(({ id }) => `/cases/${String(id)}`)),
    );
    expect(screen.getAllByText('The source rounds minutes to the nearest minute.')).toHaveLength(1);
  });

  it('[IHM-24] lists the cases of the player of the address alone, not those of another player of the same type', async () => {
    const { db, playerId, world } = await everyStatusDatabase();
    const other = await insertPlayer(db, { source: 'p05' });
    await insertDetectedTrackedCase(db, { playerId: other.id });

    render(await blockOf(playerId, MEDIA_STORM));

    expect(
      ['Valid cases', 'Excluded cases', 'Cases not measurable', 'Cases awaiting their game'].map(
        (name) => caseLinks(groupNamed(name)).length,
      ),
    ).toStrictEqual([7, 2, 1, 1]);
    expect(caseLinks(groupNamed('Cases awaiting their game'))).toStrictEqual([
      `/cases/${String(world.awaiting.id)}`,
    ]);
  });

  it('[CA-IHM-11] [IHM-24] [IHM-48] lists the two excluded cases of a profile under "Excluded cases", each with its criteria, and the summary beside it counts them', async () => {
    const { db, playerId, world, manuallyExcluded } = await everyStatusDatabase();
    const summary = await summaryExcluded(db, playerId);
    expect(summary.fact).toMatch(/^2 /u);
    expect(summary.reasons).toStrictEqual(['Unusual stakes 1', 'Excluded by you 1']);

    render(await blockOf(playerId, MEDIA_STORM));

    const excluded = groupNamed('Excluded cases');
    expect(excluded).toHaveAccessibleName(/^Excluded cases\s?2$/u);
    expect(caseLinks(excluded)).toStrictEqual([
      `/cases/${String(world.excluded.id)}`,
      `/cases/${String(manuallyExcluded)}`,
    ]);
    expect(countsIn(excluded, ['Criteria met', 'Unusual stakes', 'Excluded by you'])).toStrictEqual(
      [2, 1, 1],
    );
  });

  it('[SEN-40] [IHM-48] lists the case not measurable and the one awaiting its game, each with its reason', async () => {
    const { playerId, world } = await everyStatusDatabase();

    render(await blockOf(playerId, MEDIA_STORM));

    const notMeasurable = groupNamed('Cases not measurable');
    expect(caseLinks(notMeasurable)).toStrictEqual([`/cases/${String(world.notMeasurable.id)}`]);
    expect(
      countsIn(notMeasurable, ['Season not covered by the source', 'No measured game']),
    ).toStrictEqual([1, 1]);
    const awaiting = groupNamed('Cases awaiting their game');
    expect(caseLinks(awaiting)).toStrictEqual([`/cases/${String(world.awaiting.id)}`]);
    expect(countsIn(awaiting, ['Precedence to verify'])).toStrictEqual([1]);
  });

  it('[SEN-37] lists the change of the verdict of the profile, from a possible increase to inconclusive, with its cause', async () => {
    const { playerId } = await everyStatusDatabase();

    render(await blockOf(playerId, MEDIA_STORM));

    const history = screen.getByRole('list', { name: 'Verdict history' });
    const entries = within(history).getAllByRole('listitem');
    expect(entries).toHaveLength(1);
    expect(
      within(history)
        .getAllByRole('definition')
        .map((details) => details.textContent),
    ).toStrictEqual([
      'Before possible, increaseAfter inconclusive',
      expect.stringMatching(/^Before (?:Low|Medium|High)After Low$/u),
      'Parameter change',
    ]);
  });

  it('[IHM-46] [CL-VUE-13] [CL-SEN-02] keeps the tracked calendar-derived case under its filter, awaiting its game without a reference instant, against the total', async () => {
    const { world } = await everyStatusDatabase();

    render(await blockOf(world.birthday.player.id, BIRTHDAY, { origin: 'tracked' }));

    expect(screen.getByText('1 "Tracked" case of 1')).toBeVisible();
    const awaiting = groupNamed('Cases awaiting their game');
    expect(caseLinks(awaiting)).toStrictEqual([`/cases/${String(world.birthday.tracked.id)}`]);
    expect(
      countsIn(awaiting, [
        'Tracked',
        'Game not played yet',
        'The player plays on his birthday.',
        'Reference instant',
      ]),
    ).toStrictEqual([1, 1, 1, 0]);
    expect(screen.getByRole('heading', { level: 3, name: 'No change recorded yet' })).toBeVisible();
  });

  it('[IHM-46] [IHM-56] [IHM-48] says why a filter that leaves no case empties the list, against the total of every origin, above the four groups counted and said empty', async () => {
    const { playerId } = await everyStatusDatabase();

    render(await blockOf(playerId, MEDIA_STORM, { origin: 'tracked' }));

    expect(screen.getByText('0 "Tracked" cases of 11')).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'No case of this origin' })).toBeVisible();
    // Both ways back, the filter's and the empty state's, stay on this profile.
    const ownAddress = `/players/${playerId}/profiles/${MEDIA_STORM}`;
    expect(
      screen
        .getAllByRole('link', { name: 'Clear the filters' })
        .map((link) => link.getAttribute('href')),
    ).toStrictEqual([ownAddress, ownAddress]);
    const groups = [
      'Valid cases',
      'Excluded cases',
      'Cases not measurable',
      'Cases awaiting their game',
    ].map((name) => groupNamed(name));
    expect(groups.map((group) => group.textContent)).toStrictEqual([
      expect.stringMatching(/^Valid cases.*0No case in this group\.$/u),
      'Excluded cases0No case in this group.',
      'Cases not measurable0No case in this group.',
      'Cases awaiting their game0No case in this group.',
    ]);
  });

  it("[CL-TRV-02] [CL-IHM-07] writes the dates of the list and of the history in the owner's zone", async () => {
    const { db, playerId, tipOff } = await everyStatusDatabase();
    await setOwnerParam(db, 'display.timeZone', TOKYO);

    render(await blockOf(playerId, MEDIA_STORM));

    const history = screen.getByRole('list', { name: 'Verdict history' });
    expect(within(history).getByText('Tue 1 Jul 2025, 13:00')).toBeVisible();
    const gameTime = formatGameTime(
      { scheduledStartAt: toEpochMs(tipOff.getTime()), isStartTimeTbd: false },
      TOKYO,
      'short',
    );
    expect(within(groupNamed('Excluded cases')).getByText(gameTime)).toBeVisible();
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of each term from its first label in the block only', async () => {
    const { playerId } = await everyStatusDatabase();

    render(await blockOf(playerId, MEDIA_STORM));

    expect(
      ['Cases', 'Valid cases', 'Measured game', 'Gap', 'Verdict', 'Profile confidence'].map(
        (name) => screen.getAllByRole('button', { name }).length,
      ),
    ).toStrictEqual([1, 1, 1, 1, 1, 1]);
    expect(screen.getAllByText('Measured game').length).toBeGreaterThan(1);
  });

  it('[CL-IHM-19] shows nothing for an address that names no profile, a malformed player identifier included', async () => {
    const { playerId } = await everyStatusDatabase();

    expect(
      await Promise.all([
        blockOf('not-a-uuid', MEDIA_STORM),
        blockOf(UNKNOWN_PLAYER, MEDIA_STORM),
        blockOf(playerId, 'no-such-type'),
      ]),
    ).toStrictEqual([null, null, null]);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules and writes no betting word', async () => {
    const { playerId } = await everyStatusDatabase();

    const { container } = render(await blockOf(playerId, MEDIA_STORM));

    assertNoBettingWords(container.textContent);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
