import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { setUiSetting } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { assertNoBettingWords } from '@/lib/wording';

import { FirstLaunch } from './first-launch';
import { hideGuideAction } from './first-launch-actions';

import type { Database, DatabaseResult } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The action proves itself in its own test: here the block owns what it hands to the form.
vi.mock(import('./first-launch-actions'), () => ({ hideGuideAction: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const FIRST_PLAYER = leaguePlayerId('p01');
const COPIED_AT = new Date(Date.UTC(2026, 10, 3, 9));
const NEVER_SAVED = 0;
const PROFILE_STEP = 'Look at the first profile';
const STEP_LABELS = [
  'Install the app on your phone (optional)',
  'Validate at least one event type',
  'Add at least one player',
  'Request a backtest and copy the prompt',
  'Paste and save the result',
  PROFILE_STEP,
];

/** A database of the test's own, which the block reaches through `getDb()`. */
async function servedDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The block as Home renders it. */
async function renderBlock() {
  // The device reports no installed app, as a browser tab does.
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  return render(await FirstLaunch());
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('FirstLaunch', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('[IHM-53] presents Egoscope in two sentences and lists the six steps in order, none checked, on an empty installation', async () => {
    await servedDatabase();

    const { container } = await renderBlock();

    expect(screen.getByRole('heading', { level: 2, name: 'Getting started' })).toBeVisible();
    expect(
      screen.getByText(
        'Egoscope measures how followed players played after public events. It does not predict games or give betting advice.',
      ),
    ).toBeVisible();
    const steps = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toStrictEqual([
      'To doInstall the app on your phone (optional)',
      'To doValidate at least one event type',
      'To doAdd at least one player',
      'To doRequest a backtest and copy the promptno validated type',
      'To doPaste and save the resultno request yet: request a backtest and copy the prompt first',
      'To doLook at the first profileno profile yet: paste and save the result first',
    ]);
    expect(() => {
      assertNoBettingWords(container.textContent);
    }).not.toThrow();
  });

  it('[IHM-53] lists "Link Telegram" and "Check the press sources" after the six others on a Lot 2 server', async () => {
    await servedDatabase();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    vi.resetModules();
    const { FirstLaunch: Lot2FirstLaunch } = await import('./first-launch');
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    render(await Lot2FirstLaunch());

    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      [STEP_LABELS[0], '/help'],
      [STEP_LABELS[1], '/types'],
      [STEP_LABELS[2], '/players/new'],
      ['Link Telegram', '/settings/notifications'],
      ['Check the press sources', '/collection/sources'],
    ]);
  });

  it('[IHM-53] leads each open step to its screen, with the first followed player and the request in progress', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    await insertPlayer(db);
    const request = await insertRequest(db, {
      playerId: FIRST_PLAYER,
      overrides: { lastCopiedAt: COPIED_AT },
    });

    await renderBlock();

    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      [STEP_LABELS[0], '/help'],
      [STEP_LABELS[1], '/types'],
      [STEP_LABELS[2], '/players/new'],
      [STEP_LABELS[3], `/players/${FIRST_PLAYER}`],
      [STEP_LABELS[4], `/backtests/${String(request.id)}`],
    ]);
    expect(
      screen.getAllByRole('listitem').map((step) => step.textContent.startsWith('Done')),
    ).toStrictEqual([false, true, true, true, false, false]);
    expect(screen.getByRole('button', { name: PROFILE_STEP })).toBeDisabled();
  });

  it('[CA-IHM-13] makes "Request a backtest and copy the prompt" inactive and says "no validated type" on an empty installation', async () => {
    await servedDatabase();

    await renderBlock();

    const request = screen.getByRole('button', { name: 'Request a backtest and copy the prompt' });
    expect(request).toBeDisabled();
    expect(request).toHaveAccessibleDescription('no validated type');
  });

  it('[IHM-53] shows no block once the guide is hidden, on any device', async () => {
    const db = await servedDatabase();
    await db.transaction(async (tx) =>
      setUiSetting(tx, { key: 'onboardingGuideHidden', value: true, expectedVersion: NEVER_SAVED }),
    );

    const { container } = await renderBlock();

    expect(container).toBeEmptyDOMElement();
  });

  it('reads the steps only for a guide that shows', async () => {
    const db = await servedDatabase();
    await db.transaction(async (tx) =>
      setUiSetting(tx, { key: 'onboardingGuideHidden', value: true, expectedVersion: NEVER_SAVED }),
    );
    const select = vi.spyOn(db, 'select');

    await renderBlock();

    expect(select).toHaveBeenCalledOnce();
  });

  it('[CL-IHM-18] hands the version of the settings that it read to "Hide the guide"', async () => {
    const user = userEvent.setup();
    const db = await servedDatabase();
    await db.transaction(async (tx) =>
      setUiSetting(tx, { key: 'firstProfileViewedAt', value: null, expectedVersion: NEVER_SAVED }),
    );
    vi.mocked(hideGuideAction).mockResolvedValue({});
    await renderBlock();

    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));

    await waitFor(() => {
      expect(hideGuideAction).toHaveBeenCalledOnce();
    });
    expect(hideGuideAction).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('fails, for the error screen, when no database is configured', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(FirstLaunch()).rejects.toThrow(
      'The getting-started guide cannot be read: database-not-configured.',
    );
  });

  it('[IHM-61] passes the accessibility rules with the guide', async () => {
    await servedDatabase();
    await renderBlock();

    expect(await accessibilityViolations()).toStrictEqual([]);
  });
});
