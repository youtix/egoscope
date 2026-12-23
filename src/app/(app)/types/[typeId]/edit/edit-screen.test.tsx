import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  setOwnerParam,
} from '@/lib/testing';
import { definition } from '@/lib/wording';

import { EditScreen } from './edit-screen';

import type { Database, getDb } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'bench-dispute';
const CRITERION = 'Criterion switched off';
const KNOWN_IN_ADVANCE = 'Known in advance';
const SAVE_PROPOSAL = 'Save the proposal';

/** The screen of `typeId`, rendered as the page renders it. */
async function renderScreen(typeId: string = TYPE_ID): Promise<void> {
  render(await EditScreen({ typeId }));
}

/** The names of the options of the criterion field. */
function criterionOptions(): string[] {
  return within(screen.getByRole('combobox', { name: CRITERION }))
    .getAllByRole('option')
    .map((option) => option.textContent);
}

/** The violations of the WCAG 2.2 A and AA rules that axe finds in the rendered screen (CL-IHM-08). */
async function violations(): Promise<axe.Result[]> {
  const { violations: found } = await axe.run(document.body, WCAG_22_AA);
  return found;
}

describe('the edit screen of a type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The proposal "Bench dispute", without a definition and with a criterion switched off. */
  async function benchDispute(): Promise<void> {
    await insertEventType(db, {
      id: TYPE_ID,
      name: 'Bench dispute',
      status: 'proposed',
      definition: null,
      switchedOffCriterion: 'injury_return',
    });
  }

  it('[TAX-20] [IHM-15] shows a proposal under its name, its lead terms opening their definitions', async () => {
    await benchDispute();

    await renderScreen();

    expect(screen.getByRole('heading', { name: 'Bench dispute' })).toBeInTheDocument();
    expect(
      screen.getByText('A proposal changes freely: saving it creates no version.'),
    ).toBeInTheDocument();
    expect(
      ['Type sheet', 'Dating rule'].map((name) => screen.getAllByRole('button', { name }).length),
    ).toStrictEqual([1, 1]);
    expect(screen.getAllByText(definition('typeSheet').text)).toHaveLength(1);
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[TAX-01] [CL-TAX-17] fills the form of a proposal with its sheet and its criterion, co-occurring cases not offered', async () => {
    await benchDispute();

    await renderScreen();

    expect(
      ['Name', 'Definition'].map(
        (name) => screen.getByRole<HTMLInputElement>('textbox', { name }).value,
      ),
    ).toStrictEqual(['Bench dispute', '']);
    expect(screen.getByRole('combobox', { name: CRITERION })).toHaveValue('injury_return');
    expect(criterionOptions()).not.toContain('Co-occurring');
    expect(screen.getByRole('checkbox', { name: KNOWN_IN_ADVANCE })).not.toBeChecked();
    expect(screen.getByRole('button', { name: SAVE_PROPOSAL })).toBeInTheDocument();
  });

  it('[CL-TAX-17] offers co-occurring cases while their parameter is on, or when the proposal holds them already', async () => {
    await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute', status: 'proposed' });
    await setOwnerParam(db, 'sensitivity.coOccurringCasesDoubtful', true);
    await renderScreen();
    expect(criterionOptions()).toContain('Co-occurring');
  });

  it('[CL-TAX-17] keeps co-occurring cases offered to a proposal that holds them, the parameter off', async () => {
    await insertEventType(db, {
      id: TYPE_ID,
      name: 'Bench dispute',
      status: 'proposed',
      switchedOffCriterion: 'co_occurring',
    });
    await renderScreen();
    expect(screen.getByRole('combobox', { name: CRITERION })).toHaveValue('co_occurring');
  });

  it('[TAX-21] [TAX-22] shows a validated sheet whole, without the criterion, and asks to qualify the change', async () => {
    await insertEventType(db);

    await renderScreen('media-storm');

    expect(
      screen.getByText(
        'Saving a change asks you to qualify it: only a substantive change creates a new version.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /^Definition/u })).toHaveValue(
      'Wide coverage of one player by the press in a short time.',
    );
    expect(screen.queryByRole('combobox', { name: CRITERION })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Qualify the change' })).toBeInTheDocument();
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[CL-TAX-20] leaves out the known-in-advance mark of a calendar-derived type', async () => {
    await insertCalendarType(db);

    await renderScreen('birthday');

    expect(screen.queryByRole('checkbox', { name: KNOWN_IN_ADVANCE })).not.toBeInTheDocument();
  });

  it.each([
    ['rejected', 'A rejected proposal keeps its sheet: reopen it to edit it again.'],
    ['withdrawn', 'A withdrawn type keeps its sheet: reactivate it to modify it again.'],
  ] as const)(
    '[TAX-13] [TAX-31] says why a %s type offers no edit, and leads back to its sheet',
    async (status, reason) => {
      await insertEventType(db, {
        id: TYPE_ID,
        name: 'Bench dispute',
        status,
        ...(status === 'rejected'
          ? { rejectionReason: 'not_clean' }
          : { withdrawalReasonKind: 'entered', withdrawalReason: 'Out of scope.' }),
      });

      await renderScreen();

      expect(screen.getByRole('heading', { name: 'This type cannot be edited' })).toBeVisible();
      expect(screen.getByText(reason)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open the type sheet' })).toHaveAttribute(
        'href',
        '/types/bench-dispute',
      );
      await expect(violations()).resolves.toStrictEqual([]);
    },
  );

  it('[CL-IHM-19] asks for a missing page when no type has the identifier', async () => {
    await expect(EditScreen({ typeId: 'no-such-type' })).rejects.toMatchObject({
      digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
    });
  });

  it('[TRV-14] fails, for the error screen, on a server without a database', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(EditScreen({ typeId: TYPE_ID })).rejects.toThrow(
      'The server cannot read the type to edit: database-not-configured.',
    );
  });
});
