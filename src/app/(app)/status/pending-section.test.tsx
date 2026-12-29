import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, statsSourceVersions, taskRuns, teamSourceRefs } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database, DatabaseResult } from '@/lib/db';
import type { RequestRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
/** An instant of November 2026 in UTC, an hour behind Paris and five ahead of New York. */
const nov = (day: number, hour: number, minute = 0): EpochMs =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// Sunday 8 November 2026, 16:30 in Paris, 10:30 in New York.
const AT = nov(8, 15, 30);
const PASS_ID = '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58';
const NEW_YORK = 'America/New_York';
const REQUEST_DEFINITION = 'A request to you to run a deep research for one player.';
const NO_REQUEST =
  "No request to doA request is born when you ask for a backtest on a player's page, or when a detection, a validated, reactivated or broadened type or an incomplete import calls for one.";

/** The section and the statistics module, loaded afresh over the fake source, in the configuration `variables`. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_status_pending');
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return { ...(await import('@/lib/games')), ...(await import('./pending-section')) };
}

/** Shows the section and gives its element. */
async function show(): Promise<HTMLElement> {
  const { PendingSection } = await load();
  return render(await PendingSection()).container;
}

/** What the update writes when it ends with `result`. */
const ended = (result: 'succeeded' | 'source_late' | 'failed') => ({
  result,
  finishedAt: new Date(nov(8, 15)),
});

/** The line of the update that the section shows, or null. */
const updateLine = (): string | null =>
  screen.queryByText(/waiting for the source|published by the source/u)?.textContent ?? null;

/** The progress that the section shows: each term with its value. */
const progressFacts = (): readonly (readonly [string | null, string | null])[] => {
  const values = screen.queryAllByRole('definition');
  return screen
    .queryAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? null]);
};

/** The whole text of `element`, the definitions that its terms open included. */
const textOf = (element: HTMLElement): string | null => element.textContent;

describe('PendingSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    vi.stubGlobal(Symbol.for('egoscope.runtime-cache.process-fake'), undefined);
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The player without a team, whose request is the older one, and a player with a game on 10 November, whose request was written first. */
  async function insertTwoRequests(): Promise<Readonly<{ first: RequestRow; second: RequestRow }>> {
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    const refs = await db.select().from(teamSourceRefs);
    const teamId = refs.find(({ sourceTeamRef }) => sourceTeamRef === '1')?.teamId;
    const onTeam = await insertPlayer(db, { source: 'p01', overrides: { currentTeamId: teamId } });
    const withoutTeam = await insertPlayer(db, { source: 'p03' });
    const second = await insertRequest(db, {
      playerId: onTeam.id,
      overrides: { createdAt: new Date(nov(6, 9)) },
    });
    const first = await insertRequest(db, {
      playerId: withoutTeam.id,
      overrides: { createdAt: new Date(nov(5, 9)) },
    });
    return { first, second };
  }

  /** Writes the files of the installation read of `seasons` as stored. */
  async function storeSeasons(...seasons: readonly string[]): Promise<void> {
    await db.insert(statsSourceVersions).values(
      seasons.flatMap((season) =>
        (['season_games', 'season_players'] as const).map((resource) => ({
          statsSource: 'sportsdataverse_espn' as const,
          resource,
          season,
          version: 'v1',
          fetchedAt: new Date(AT),
        })),
      ),
    );
  }

  /** Writes the scheduled run of the update that started on Sunday 8 November at 15:00 in Paris. */
  async function insertUpdate(values: Partial<typeof taskRuns.$inferInsert> = {}): Promise<void> {
    await db.insert(taskRuns).values({
      taskKey: 'statistics-update',
      passId: PASS_ID,
      trigger: 'scheduled',
      dueAt: new Date(nov(8, 14)),
      startedAt: new Date(nov(8, 14)),
      ...values,
    });
  }

  it('[TRV-46] shows the number of the requests to do, then each one in the order of the to-do list, with a link to it, its deadline and the time remaining', async () => {
    const { first, second } = await insertTwoRequests();

    await show();

    expect(screen.getByRole('heading', { level: 2, name: 'Pending work' })).toBeVisible();
    expect(screen.getByText('2 requests to do')).toBeVisible();
    // The order of the read is not that of the identifiers.
    expect(first.id).toBeGreaterThan(second.id);
    const entries = screen.getAllByRole('listitem');
    expect(entries.map((entry) => entry.textContent)).toStrictEqual([
      `Dario CastellReference${first.reference}DeadlineNo game scheduled: Player without a team`,
      `Ansel VargaReference${second.reference}DeadlineWednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the USTime remainingin 2 days`,
    ]);
    expect(
      entries.map((entry) => within(entry).getByRole('link').getAttribute('href')),
    ).toStrictEqual([`/backtests/${String(first.id)}`, `/backtests/${String(second.id)}`]);
  });

  it('[TRV-46] writes the number of a single request to do in the singular', async () => {
    await insertEventType(db);
    const player = await insertPlayer(db);
    await insertRequest(db, { playerId: player.id });

    await show();

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('1 request to do')).toBeVisible();
  });

  it('[IHM-15] opens the definition of a backtest request from the heading of the requests', async () => {
    await show();

    const term = within(screen.getByRole('heading', { level: 3 })).getByRole('button', {
      name: 'Backtest requests to do',
    });
    expect(term).toHaveAttribute('popovertarget', screen.getByText(REQUEST_DEFINITION).id);
  });

  it('[TRV-46] [IHM-56] says why there is no request to do and how one is born', async () => {
    const section = await show();

    expect(textOf(section)).toContain(NO_REQUEST);
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    expect(section).not.toHaveTextContent('0 requests');
  });

  it('[STA-41] shows the seasons read of the installation without an end while no quota gives one', async () => {
    await storeSeasons('2025-26');

    await show();

    expect(progressFacts()).toStrictEqual([['Statistics fetch', '1 of 3 seasons']]);
  });

  it('[STA-41] [CL-STA-15] shows the estimated end of the fetch, by its day in the zone of the owner', async () => {
    // Six files at 22 a day: read by the end of the UTC day, 01:00 on the 9th in Paris and
    // 19:00 on the 8th in New York.
    await setOwnerParam(db, 'quotas.statsSource.requestsPerDay', 25);
    const { PendingSection, requestInstallationRead } = await load();
    await requestInstallationRead(db);

    const { unmount } = render(await PendingSection());
    const inParis = progressFacts();
    unmount();
    await setOwnerParam(db, 'display.timeZone', NEW_YORK);
    render(await PendingSection());

    expect([inParis, progressFacts()]).toStrictEqual([
      [
        ['Statistics fetch', '0 of 3 seasons'],
        ['Estimated end', 'Mon 9 Nov 2026'],
      ],
      [
        ['Statistics fetch', '0 of 3 seasons'],
        ['Estimated end', 'Sun 8 Nov 2026'],
      ],
    ]);
  });

  it('[STA-41] [CL-STA-30] shows nothing of the fetch once it is finished', async () => {
    await storeSeasons('2024-25', '2025-26');

    const section = await show();

    expect(textOf(section)).toBe(
      `Pending workBacktest requests to do${REQUEST_DEFINITION}${NO_REQUEST}`,
    );
  });

  it('[TRV-64] [CL-STA-35] says in one sentence that the source is not set up, without a value of the configuration', async () => {
    const { PendingSection } = await load({
      STATS_SOURCE_BASE_URL: 'mirror.invalid/private-path',
    });

    const { container } = render(await PendingSection());

    expect(textOf(container)).toBe(
      `Pending workBacktest requests to do${REQUEST_DEFINITION}${NO_REQUEST}The stats source is not set up, so no statistics are read: set up its access first.`,
    );
  });

  it('[CL-TRV-23] shows the line of an update that waits for its source', async () => {
    await insertUpdate({ probeCount: 1, lastRefreshSeenAt: new Date(nov(7, 12, 30)) });

    await show();

    expect(updateLine()).toBe(
      "Statistics: waiting for the source's daily refresh (last refresh Sat 7 Nov 2026, 13:30, 1 probe); next probe about Sun 8 Nov 2026, 17:00; cut-off at Sun 8 Nov 2026, 20:00",
    );
  });

  it('[CL-TRV-23] [CL-TRV-02] writes the deadlines and the instants of the update in the zone that the owner set', async () => {
    await setOwnerParam(db, 'display.timeZone', NEW_YORK);
    await insertTwoRequests();
    await insertUpdate({ lastRefreshSeenAt: new Date(nov(7, 12, 30)) });

    await show();

    expect(screen.getByText('Tuesday 10 November 2026, 19:30 New York time')).toBeVisible();
    expect(updateLine()).toBe(
      "Statistics: waiting for the source's daily refresh (last refresh Sat 7 Nov 2026, 07:30, 0 probes); next probe about Sun 8 Nov 2026, 11:00; cut-off at Sun 8 Nov 2026, 20:00",
    );
  });

  it('[CL-TRV-23] shows the line of a run that ended "source late", with the start time that the owner set', async () => {
    await setOwnerParam(db, 'scheduler.statsUpdateTime', '14:30');
    await insertUpdate({
      ...ended('source_late'),
      lastRefreshSeenAt: new Date(nov(7, 12, 30)),
    });

    await show();

    expect(updateLine()).toBe(
      "Last night's games not yet published by the source (last refresh Sat 7 Nov 2026, 13:30); next attempt tomorrow at 14:30",
    );
  });

  it('[CL-TRV-23] shows no line of the update without any run, nor after one that succeeded or failed', async () => {
    const { PendingSection } = await load();
    const lines: (string | null)[] = [];
    const read = async (): Promise<void> => {
      const { unmount } = render(await PendingSection());
      lines.push(updateLine());
      unmount();
    };

    await read();
    await insertUpdate(ended('succeeded'));
    await read();
    await insertUpdate({ ...ended('failed'), startedAt: new Date(nov(8, 14, 30)) });
    await read();

    expect(lines).toStrictEqual([null, null, null]);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules without a request to do', async () => {
    await expect(axe.run(await show(), WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with requests to do and the line of the update', async () => {
    await insertTwoRequests();
    await insertUpdate();

    const container = await show();

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(updateLine()).not.toBeNull();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
