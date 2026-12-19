import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { classificationInstructions, INSTRUCTIONS_VERSION } from '@/lib/ai-exchange';
import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';

import { ModelInstructions } from './model-instructions';

import type { DatabaseResult, getDb } from '@/lib/db';

// The database that `getDb()` gives the screen: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Values of the two parameters that the text is written with, other than their defaults
// (200 characters, 72 hours).
const DESCRIPTION_LENGTH = 150;
const WINDOW_HOURS = 48;
const FIXED_SENTENCE =
  "These instructions cannot be changed in the app: they change only with the app's versions.";

/** A database of its own that the screen reaches through `getDb()`, with the two parameters set. */
async function servedDatabase(): Promise<void> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  await setOwnerParam(database.db, 'events.maxDescriptionLength', DESCRIPTION_LENGTH);
  await setOwnerParam(database.db, 'detection.groupingWindowHours', WINDOW_HOURS);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
}

describe('ModelInstructions', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DET-23] [IHM-63] shows the text of the instructions as written with the current parameters, whole and in a region of its own', async () => {
    await servedDatabase();

    render(await ModelInstructions());

    expect(screen.getByRole('heading', { level: 1, name: 'Model instructions' })).toBeVisible();
    const text = screen.getByRole('region', { name: 'Instructions given to the model' });
    expect(text).toHaveTextContent(
      classificationInstructions({
        maxDescriptionLength: DESCRIPTION_LENGTH,
        groupingWindowHours: WINDOW_HOURS,
      }),
      { normalizeWhitespace: false },
    );
  });

  it('[DET-23] shows the version of the instructions under its label', async () => {
    await servedDatabase();

    render(await ModelInstructions());

    expect(screen.getByRole('term')).toHaveTextContent('Instructions version');
    expect(screen.getByRole('definition')).toHaveTextContent(INSTRUCTIONS_VERSION);
    expect(INSTRUCTIONS_VERSION).toBe('1.0');
  });

  it('[DET-23] [H-DET-03] says that the instructions change only with the versions of the app, and offers no way to edit them', async () => {
    await servedDatabase();

    render(await ModelInstructions());

    expect(screen.getByText(FIXED_SENTENCE)).toBeVisible();
    expect(screen.queryAllByRole('textbox')).toStrictEqual([]);
    expect(screen.queryAllByRole('button')).toStrictEqual([]);
    expect(screen.queryAllByRole('link')).toStrictEqual([]);
  });

  it('[IHM-16] tells in words that the instructions could not be read, with no text to show', async () => {
    const unreadable: DatabaseResult = { ok: false, error: { kind: 'database-not-configured' } };
    harness.getDb.mockResolvedValue(unreadable);

    render(await ModelInstructions());

    expect(screen.getByRole('heading', { level: 1, name: 'Model instructions' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The model instructions could not be read: try again in a moment.',
    );
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('[IHM-61] passes the accessibility rules', async () => {
    await servedDatabase();

    const { container } = render(await ModelInstructions());

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
