import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { recordPromptCopied } from '@/lib/backtests';
import { backtestRequests, createTestDatabase, getDb, transaction } from '@/lib/db';
import { getUiSetting } from '@/lib/params';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { InProgressBanner } from './in-progress-banner';

import type { Database } from '@/lib/db';
import type { LeaguePlayer } from '@/lib/testing';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The session check, the database behind `getDb()` and `transaction()` (which opens the
// process database, so a test runs it on its own) and the refresh that a save asks for: the
// banner and its action are the code under test.
vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock(import('@/lib/log'), () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  revalidatePath: vi.fn(),
}));

// Monday 23 November 2026, 10:00 in Paris, and a minute.
const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));
const MINUTE = 60_000;
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

describe('InProgressBanner', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let restoreClock: () => void;

  beforeEach(async () => {
    vi.clearAllMocks();
    const database = await createTestDatabase();
    db = database.db;
    vi.mocked(getDb).mockResolvedValue({ ok: true, db });
    vi.mocked(transaction).mockImplementation(async (work) =>
      db.transaction(async (tx) => work(tx)),
    );
    vi.mocked(requireSession).mockResolvedValue(
      ok({ id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' }),
    );
    await insertEventType(db);
    restoreClock = installFakeClock(fixedClock(NOW));
    return async () => {
      restoreClock();
      vi.restoreAllMocks();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes a request to do for the invented player, whose prompt was copied `minutes` ago. */
  async function copied(
    source: LeaguePlayer,
    minutes: number,
    overrides: Parameters<typeof insertRequest>[1]['overrides'] = {},
  ) {
    await insertPlayer(db, { source });
    const request = await insertRequest(db, { playerId: leaguePlayerId(source), overrides });
    await db
      .update(backtestRequests)
      .set({ lastCopiedAt: new Date(NOW - minutes * MINUTE) })
      .where(eq(backtestRequests.id, request.id));
    return request;
  }

  it('[IHM-40] [CL-IHM-13] [IMP-01] shows the request copied last, how long ago, the number of the others and a link to paste its result', async () => {
    await copied('p04', 30);
    const latest = await copied('p09', 12);

    render(await InProgressBanner());

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(
      'Backtest in progress: Soren Vail — prompt copied 12 min ago — 1 other request in progress',
    );
    expect(within(banner).getByRole('link', { name: 'Paste result' })).toHaveAttribute(
      'href',
      `/backtests/${String(latest.id)}/import`,
    );
    expect(within(banner).getByRole('button', { name: 'Later' })).toBeEnabled();
  });

  it('[IHM-40] [CL-IHM-13] counts several other requests in the plural, and none when the request is alone', async () => {
    await copied('p04', 30);
    await copied('p05', 20);
    await copied('p09', 12);
    const { unmount } = render(await InProgressBanner());
    expect(screen.getByRole('status')).toHaveTextContent(
      'prompt copied 12 min ago — 2 other requests in progress',
    );
    unmount();
    await db
      .update(backtestRequests)
      .set({ status: 'canceled', canceledAt: new Date(NOW) })
      .where(eq(backtestRequests.status, 'to_do'));
    await copied('p10', 5);

    render(await InProgressBanner());

    expect(screen.getByRole('status')).toHaveTextContent(
      'Backtest in progress: Elio Marsh — prompt copied 5 min ago',
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('other request');
  });

  it('[IHM-40] [CL-IHM-13] shows nothing for a request that is imported or canceled, or whose prompt was never copied', async () => {
    await copied('p04', 30, { status: 'imported', importedAt: new Date(NOW - 20 * MINUTE) });
    await copied('p05', 12, { status: 'canceled', canceledAt: new Date(NOW - 10 * MINUTE) });
    await insertPlayer(db, { source: 'p09' });
    await insertRequest(db, { playerId: leaguePlayerId('p09') });

    const { container } = render(await InProgressBanner());

    expect(container).toBeEmptyDOMElement();
  });

  it('[IHM-40] [CL-IHM-13] hides the banner on every device with "Later", until the next copy of any request', async () => {
    const user = userEvent.setup();
    const request = await copied('p04', 12);
    const { unmount } = render(await InProgressBanner());

    await user.click(screen.getByRole('button', { name: 'Later' }));

    await waitFor(async () => {
      await expect(getUiSetting(db, 'inProgressBannerHiddenAt')).resolves.toMatchObject({
        value: NOW,
      });
    });
    unmount();
    // Another browser session reads the same stored state.
    const view = render(await InProgressBanner());
    expect(view.container).toBeEmptyDOMElement();
    view.unmount();
    // The next copy, a minute later, shows it again.
    restoreClock();
    restoreClock = installFakeClock(fixedClock(toEpochMs(NOW + MINUTE)));
    await db.transaction(async (tx) => recordPromptCopied(tx, request.id, 'copied'));

    render(await InProgressBanner());

    expect(screen.getByRole('status')).toHaveTextContent(
      'Backtest in progress: Corwin Ashgrove — prompt copied less than 1 min ago',
    );
  });

  it('[IHM-58] [IHM-40] disables "Later" offline and says why, hiding nothing', async () => {
    const user = userEvent.setup();
    await copied('p04', 12);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    render(await InProgressBanner());

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });
    await user.click(screen.getByRole('button', { name: 'Later' }));

    expect(screen.getByRole('button', { name: 'Later' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Later' })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    expect(requireSession).not.toHaveBeenCalled();
    await expect(getUiSetting(db, 'inProgressBannerHiddenAt')).resolves.toMatchObject({
      value: null,
    });
  });

  it('[IHM-61] [IHM-40] passes axe and writes no betting word', async () => {
    await copied('p04', 30);
    await copied('p09', 12);

    const { container } = render(await InProgressBanner());

    assertNoBettingWords(container.textContent);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-40] fails the block, for the error screen to show, on a server without a database', async () => {
    vi.mocked(getDb).mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(InProgressBanner()).rejects.toThrow(
      'The server cannot read the request in progress: database-not-configured.',
    );
  });
});
