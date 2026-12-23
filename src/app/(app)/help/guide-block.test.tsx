import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { setUiSetting } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { assertNoBettingWords } from '@/lib/wording';

import { GuideBlock } from './guide-block';

import type { DatabaseResult } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The action proves itself in its own test: here the block owns what it hands to the form.
const reopenAction = vi.hoisted(() => ({ reopenGuideAction: vi.fn() }));
vi.mock(import('./actions'), () => reopenAction);

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NEVER_SAVED = 0;

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

/** A database of the test's own that the block reaches through `getDb()`, its guide hidden or not. */
async function servedDatabase(isGuideHidden: boolean) {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  if (isGuideHidden) {
    await database.db.transaction(async (tx) =>
      setUiSetting(tx, {
        key: 'onboardingGuideHidden',
        value: true,
        expectedVersion: NEVER_SAVED,
      }),
    );
  }
  return database.db;
}

describe('GuideBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-53] enables "Reopen the guide" when the guide is hidden', async () => {
    await servedDatabase(true);

    render(await GuideBlock());

    expect(screen.getByRole('heading', { level: 2, name: 'Getting started' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reopen the guide' })).toBeEnabled();
  });

  it('[IHM-53] disables "Reopen the guide", with its reason, when the guide shows', async () => {
    await servedDatabase(false);

    render(await GuideBlock());

    const button = screen.getByRole('button', { name: 'Reopen the guide' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('The guide already shows on Home.');
  });

  it('[CL-IHM-18] hands the form the version of the interface settings that it read', async () => {
    await servedDatabase(true);
    reopenAction.reopenGuideAction.mockResolvedValue({ reopened: { version: 2 } });

    render(await GuideBlock());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reopen the guide' }));

    expect(reopenAction.reopenGuideAction).toHaveBeenCalledExactlyOnceWith(1);
    expect(await screen.findByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/');
  });

  it('[IHM-61] passes the accessibility rules and says no betting word with the guide hidden', async () => {
    await servedDatabase(true);

    const { container } = render(await GuideBlock());

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(container.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word with the guide shown', async () => {
    await servedDatabase(false);

    const { container } = render(await GuideBlock());

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(container.textContent);
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(GuideBlock()).rejects.toThrow(
      'The server cannot read the guide: database-not-configured.',
    );
  });
});
