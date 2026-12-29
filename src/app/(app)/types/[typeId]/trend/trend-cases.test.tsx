import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  DEFAULT_PARAMS,
  insertDetectedTrackedCase,
  insertEventType,
  insertPlayer,
  insertTrend,
  insertVerdictChange,
  MEDIA_STORM,
  playerWithEveryStatus,
  profiledPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { TrendCases } from './trend-cases';

import type { ReactNode } from 'react';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The parameters before the change of the trend's verdict, under which one player was enough
// for a verdict and a weaker signal possible, and the change, 3 July 2025 at noon in Paris.
const PARAMS_BEFORE = {
  ...DEFAULT_PARAMS,
  sensitivity: { ...DEFAULT_PARAMS.sensitivity, possibleSignalToNoise: 0.1, trendMinPlayers: 1 },
};
const CHANGED_AT = toEpochMs(Date.UTC(2025, 6, 3, 10));
const ANSEL = 'Ansel Varga';
const ILIAS = 'Ilias Brenner';

/**
 * A database of its own, which the screen reads and the test closes, with the media storms of
 * two players: Ansel Varga's seven valid ones, one excluded, one not measurable and one
 * awaiting its game, all historical, and a tracked one of Ilias Brenner, who has no profile;
 * beside a birthday case, of another type, and the change of Ansel's own profile. The trend
 * has a change of its own.
 */
async function trendDatabase() {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { db } = database;
  getDb.mockResolvedValue({ ok: true, db });
  const world = await playerWithEveryStatus(db, await profiledPlayer(db));
  const ilias = await insertPlayer(db, { source: 'p05' });
  const { caseId: tracked } = await insertDetectedTrackedCase(db, { playerId: ilias.id });
  const trend = await insertTrend(db);
  await insertVerdictChange(db, {
    subject: { trendId: trend.id },
    paramsBefore: PARAMS_BEFORE,
    cause: 'taxonomy_changed',
    changedAt: CHANGED_AT,
  });
  return { db, world, tracked };
}

/** The block of the trend at the address of `typeId`, with `params`. */
async function blockOf(
  params: Readonly<Record<string, string | string[]>> = {},
  typeId: string = MEDIA_STORM,
): Promise<ReactNode> {
  return TrendCases({ typeId, searchParams: Promise.resolve(params) });
}

/** The group of the list, a region named by its heading, whose name starts with `name`. */
const groupNamed = (name: string): HTMLElement =>
  screen.getByRole('region', { name: new RegExp(`^${name}`, 'u') });

/** The addresses of the links that open a case, in a group. */
const caseLinks = (group: HTMLElement): readonly (string | null)[] =>
  within(group)
    .queryAllByRole('link', { name: 'Open the case' })
    .map((link) => link.getAttribute('href'));

/** How many times each text shows, whole, in `group`. */
const countsIn = (group: HTMLElement | undefined, texts: readonly string[]): readonly number[] =>
  group === undefined ? [] : texts.map((text) => within(group).queryAllByText(text).length);

/** How many cases each group lists, in the order of the screen. */
const groupSizes = (): readonly number[] =>
  ['Valid cases', 'Excluded cases', 'Cases not measurable', 'Cases awaiting their game'].map(
    (name) => caseLinks(groupNamed(name)).length,
  );

describe('TrendCases', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it("[SEN-28] [SEN-40] [IHM-46] [IHM-48] lists every player's cases of the type by status, each opening its page", async () => {
    const { world, tracked } = await trendDatabase();

    render(await blockOf());

    expect(groupSizes()).toStrictEqual([7, 1, 1, 2]);
    expect(caseLinks(groupNamed('Excluded cases'))).toStrictEqual([
      `/cases/${String(world.excluded.id)}`,
    ]);
    expect(caseLinks(groupNamed('Cases not measurable'))).toStrictEqual([
      `/cases/${String(world.notMeasurable.id)}`,
    ]);
    const awaiting = caseLinks(groupNamed('Cases awaiting their game'));
    expect(new Set(awaiting)).toStrictEqual(
      new Set([`/cases/${String(world.awaiting.id)}`, `/cases/${String(tracked)}`]),
    );
  });

  it('[IHM-46] [IHM-48] [SEN-28] gives each case its player, its origin in full and why it does not count', async () => {
    await trendDatabase();

    render(await blockOf());

    const [valid, excluded, notMeasurable, awaiting] = [
      'Valid cases',
      'Excluded cases',
      'Cases not measurable',
      'Cases awaiting their game',
    ].map((name) => groupNamed(name));
    expect(countsIn(valid, [ANSEL, 'Historical', 'Tracked'])).toStrictEqual([7, 7, 0]);
    expect(countsIn(excluded, [ANSEL, 'Unusual stakes'])).toStrictEqual([1, 1]);
    expect(countsIn(notMeasurable, [ANSEL, 'Season not covered by the source'])).toStrictEqual([
      1, 1,
    ]);
    expect(countsIn(awaiting, ['Historical', 'Tracked', 'Precedence to verify'])).toStrictEqual([
      1, 1, 1,
    ]);
  });

  it('[SEN-40] names the player of a case who has no profile of the type yet', async () => {
    await trendDatabase();

    render(await blockOf());

    expect(countsIn(groupNamed('Cases awaiting their game'), [ANSEL, ILIAS])).toStrictEqual([1, 1]);
  });

  it('[IHM-46] [IHM-49] keeps the tracked case alone under its filter, against the total of every origin, and the link that clears it stays on this trend', async () => {
    const { tracked } = await trendDatabase();

    render(await blockOf({ origin: 'tracked' }));

    expect(screen.getByText('1 "Tracked" case of 11')).toBeVisible();
    expect(groupSizes()).toStrictEqual([0, 0, 0, 1]);
    expect(caseLinks(groupNamed('Cases awaiting their game'))).toStrictEqual([
      `/cases/${String(tracked)}`,
    ]);
    expect(within(groupNamed('Valid cases')).getByText('No case in this group.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
      'href',
      `/types/${MEDIA_STORM}/trend`,
    );
  });

  it('[IHM-46] applies no filter for an origin that is unknown or repeated', async () => {
    await trendDatabase();

    const { unmount } = render(await blockOf({ origin: 'imaginary' }));
    expect(groupSizes()).toStrictEqual([7, 1, 1, 2]);
    unmount();
    render(await blockOf({ origin: ['tracked', 'tracked'] }));

    expect(groupSizes()).toStrictEqual([7, 1, 1, 2]);
    expect(screen.queryByRole('link', { name: 'Clear the filters' })).not.toBeInTheDocument();
  });

  it("[SEN-40] [CL-TRV-02] [CL-IHM-07] dates the event and the game of a case in the owner's zone, with the US day of the game when it differs", async () => {
    const { db } = await trendDatabase();
    await setOwnerParam(db, 'display.timeZone', 'Asia/Tokyo');

    render(await blockOf());

    expect(
      countsIn(groupNamed('Excluded cases'), [
        'Tue 12 Nov 2024, 17:00',
        'Wed 13 Nov 2024, 09:30 — Tuesday evening in the US',
      ]),
    ).toStrictEqual([1, 1]);
  });

  it('[SEN-28] [SEN-37] shows the cases, then the verdict history', async () => {
    await trendDatabase();

    render(await blockOf());

    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toStrictEqual([expect.stringMatching(/^Cases/u), 'Verdict history']);
  });

  it("[SEN-37] [CL-TRV-02] lists the changes of the trend's own verdict, dated in the owner's zone, with their cause", async () => {
    const { db } = await trendDatabase();
    await setOwnerParam(db, 'display.timeZone', 'Asia/Tokyo');

    render(await blockOf());

    const history = screen.getByRole('list', { name: 'Verdict history' });
    expect(within(history).getAllByRole('listitem')).toHaveLength(1);
    expect(within(history).getByText('Thu 3 Jul 2025, 19:00')).toBeVisible();
    expect(
      within(history)
        .getAllByRole('definition')
        .map((details) => details.textContent),
    ).toStrictEqual([
      'Before possible, increaseAfter inconclusive',
      expect.stringMatching(/^Before (?:Low|Medium|High)After Low$/u),
      'Taxonomy changed',
    ]);
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of each term from its first label in the block only', async () => {
    await trendDatabase();

    render(await blockOf());

    expect(
      ['Player', 'Cases', 'Valid cases', 'Measured game', 'Verdict'].map(
        (name) => screen.getAllByRole('button', { name }).length,
      ),
    ).toStrictEqual([1, 1, 1, 1, 1]);
    expect(screen.getAllByText('Player')).toHaveLength(11);
  });

  it('[CL-IHM-19] [IHM-56] shows nothing for an unknown type and for a type without a trend, which the summary answers', async () => {
    const { db } = await trendDatabase();
    await insertEventType(db, { id: 'bereavement', name: 'Bereavement' });

    expect(
      await Promise.all([blockOf({}, 'no-such-type'), blockOf({}, 'bereavement')]),
    ).toStrictEqual([null, null]);
  });

  it('[IHM-61] [IHM-50] passes the WCAG 2.2 AA rules and writes no betting word', async () => {
    await trendDatabase();

    const { container } = render(await blockOf());

    assertNoBettingWords(container.textContent);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
