import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, eventTypes, serveTestDatabase, typeSheetChanges } from '@/lib/db';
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

// The saves of the screen run for real, on the database of the test, but for the session
// and the refresh, which need a request: a test renders the screen again in its place.
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn().mockResolvedValue({
    ok: true,
    value: { id: 4, device: 'Phone', openedAt: 0, passwordStatus: 'chosen' },
  }),
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
// The run that an accepted switch asks for uses `after()`, which needs a request.
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'inactive_task' } }),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'bench-dispute';
const CRITERION = 'Criterion switched off';
const KNOWN_IN_ADVANCE = 'Known in advance';
const SAVE_PROPOSAL = 'Save the proposal';
const QUALIFY = 'Qualify the change';
const SAVE_CHANGE = 'Save the change';
const TYPED = 'A player and his coach argue in front of the bench during a game.';
const ELSEWHERE = 'A player and an assistant coach argue on the bench.';
const SHEET_LINK = 'Open the type sheet';
const SHEET = '/types/bench-dispute';
const SWITCH_FORM = 'Switch off a doubtful-case criterion';
const SAVE_CRITERION = 'Save the criterion';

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

/** The definition, the difficulty and both versions of the type. */
async function stored(db: Database) {
  const [row] = await db
    .select({
      definition: eventTypes.definition,
      difficulty: eventTypes.documentationDifficulty,
      version: eventTypes.currentVersionNumber,
      rowVersion: eventTypes.rowVersion,
    })
    .from(eventTypes)
    .where(eq(eventTypes.id, TYPE_ID));
  return row;
}

/** Another device's save of the type at version 1, which changes two of its elements. */
async function saveElsewhere(db: Database): Promise<void> {
  await db
    .update(eventTypes)
    .set({ definition: ELSEWHERE, documentationDifficulty: 'hard', rowVersion: 2 })
    .where(eq(eventTypes.id, TYPE_ID));
}

/** Switches unusual stakes off through the confirmation. */
async function switchOff(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.selectOptions(screen.getByRole('combobox', { name: CRITERION }), 'unusual_stakes');
  await user.click(screen.getByRole('button', { name: SAVE_CRITERION }));
  await user.click(await screen.findByRole('button', { name: 'Save and recalculate' }));
}

/** The text field named `name`. */
const field = (name: RegExp) => screen.getByRole('textbox', { name });

/** Empties the field `name`, then types `text` in it. */
async function retype(
  user: ReturnType<typeof userEvent.setup>,
  name: RegExp,
  text: string,
): Promise<void> {
  await user.clear(field(name));
  await user.type(field(name), text);
}

describe('the edit screen of a type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    const putBack = serveTestDatabase(database);
    return async () => {
      putBack();
      await database.close();
    };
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

  /**
   * The screen of the type "Bench dispute", already saved six times, its definition
   * retyped: its row is at version 7, which is the number of no version of its sheet.
   */
  async function savedBefore(
    user: ReturnType<typeof userEvent.setup>,
    status: 'proposed' | 'validated',
  ): Promise<void> {
    await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute', status, rowVersion: 7 });
    await renderScreen();
    await retype(user, /^Definition/u, TYPED);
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

  it('[TAX-21] [TAX-22] shows a validated sheet whole, the criterion apart, and asks to qualify the change', async () => {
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
    expect([
      screen.queryAllByRole('checkbox', { name: KNOWN_IN_ADVANCE }).length,
      screen.queryAllByRole('combobox', { name: CRITERION }).length,
      screen.queryAllByRole('button', { name: QUALIFY }).length,
    ]).toStrictEqual([1, 1, 1]);
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[CL-TAX-17] puts the switch below the sheet of a validated type, the value in force chosen, co-occurring cases not offered', async () => {
    await insertEventType(db);

    await renderScreen('media-storm');

    const form = screen.getByRole('region', { name: SWITCH_FORM });
    expect(within(form).getByRole('combobox', { name: CRITERION })).toHaveValue('');
    expect(screen.getByRole('button', { name: QUALIFY }).compareDocumentPosition(form)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(criterionOptions()).not.toContain('Co-occurring');
  });

  it.each([
    { state: 'the parameter is on', isDoubtful: true, held: null, chosen: '' },
    {
      state: 'the type holds them',
      isDoubtful: false,
      held: 'co_occurring',
      chosen: 'co_occurring',
    } as const,
  ])(
    '[CL-TAX-17] offers co-occurring cases to a validated type while $state',
    async ({ isDoubtful, held, chosen }) => {
      await insertEventType(db, {
        id: TYPE_ID,
        name: 'Bench dispute',
        switchedOffCriterion: held,
      });
      await setOwnerParam(db, 'sensitivity.coOccurringCasesDoubtful', isDoubtful);

      await renderScreen();

      expect(criterionOptions()).toContain('Co-occurring');
      expect(screen.getByRole('combobox', { name: CRITERION })).toHaveValue(chosen);
    },
  );

  it.each(['proposed', 'validated'] as const)(
    '[CL-TAX-14] names the bounds of the coverage threshold in the form of a %s type',
    async (status) => {
      await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute', status });

      await renderScreen();

      expect(field(/^Coverage threshold, outlets/u)).toHaveAccessibleDescription(
        /2 to 10 distinct outlets within 1 to 7 days/u,
      );
    },
  );

  it.each([
    ['validated', {}],
    ['proposed', { status: 'proposed' }],
  ] as const)(
    '[CL-TAX-20] leaves out the known-in-advance mark of a %s calendar-derived type',
    async (_case, overrides) => {
      await insertCalendarType(db, overrides);

      await renderScreen('birthday');

      expect(screen.queryByRole('checkbox', { name: KNOWN_IN_ADVANCE })).not.toBeInTheDocument();
    },
  );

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
      expect(screen.queryByRole('combobox', { name: CRITERION })).not.toBeInTheDocument();
      expect(screen.getByText(reason)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: SHEET_LINK })).toHaveAttribute('href', SHEET);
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

  describe('its saves', () => {
    it.each([
      ['proposed', [['button', SAVE_PROPOSAL]]],
      [
        'validated',
        [
          ['button', QUALIFY],
          ['radio', 'Formal change'],
          ['button', SAVE_CHANGE],
        ],
      ],
    ] as const)(
      '[CL-IHM-18] shows a %s type as changed elsewhere though the screen was rendered again around the typed text, and overwrites nothing',
      async (status, clicks) => {
        const user = userEvent.setup();
        await insertEventType(db, {
          id: TYPE_ID,
          name: 'Bench dispute',
          status,
          documentationDifficulty: 'easy',
        });
        const { rerender } = render(await EditScreen({ typeId: TYPE_ID }));
        await retype(user, /^Definition/u, TYPED);
        await saveElsewhere(db);
        // The owner returns to the app, which renders the screen again around his input.
        rerender(await EditScreen({ typeId: TYPE_ID }));

        for (const [role, name] of clicks) {
          await user.click(await screen.findByRole(role, { name }));
        }

        expect(await screen.findByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
        expect(screen.getByRole('alert')).toHaveTextContent(ELSEWHERE);
        expect(field(/^Definition/u)).toHaveValue(TYPED);
        await expect(stored(db)).resolves.toMatchObject({
          definition: ELSEWHERE,
          difficulty: 'hard',
          rowVersion: 2,
        });
      },
    );

    it('[CL-IHM-18] modifies the sheet from the new version after a switch, which mounts that form again', async () => {
      const user = userEvent.setup();
      await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute' });
      const { rerender } = render(await EditScreen({ typeId: TYPE_ID }));
      await switchOff(user);
      await screen.findByText('Criterion saved.');
      // The refresh of the action renders the screen again.
      rerender(await EditScreen({ typeId: TYPE_ID }));

      await retype(user, /^Example/u, 'A player shouts at his coach.');
      await user.click(screen.getByRole('button', { name: QUALIFY }));
      await user.type(
        await screen.findByRole('textbox', { name: /^Reason for the change/u }),
        'A clearer sheet.',
      );
      await user.click(screen.getByRole('button', { name: SAVE_CHANGE }));

      expect(await screen.findByText('Formal change saved, without a new version.')).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Changed elsewhere' })).not.toBeInTheDocument();
      expect(screen.getByText('Criterion saved.')).toBeVisible();
      await expect(stored(db)).resolves.toMatchObject({ rowVersion: 3 });
    });

    it('[CL-IHM-18] switches the criterion at once after a modification saved above', async () => {
      const user = userEvent.setup();
      await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute' });
      const { rerender } = render(await EditScreen({ typeId: TYPE_ID }));
      await retype(user, /^Example/u, 'A player shouts at his coach.');
      await user.click(screen.getByRole('button', { name: QUALIFY }));
      await user.type(
        await screen.findByRole('textbox', { name: /^Reason for the change/u }),
        'A clearer sheet.',
      );
      await user.click(screen.getByRole('button', { name: SAVE_CHANGE }));
      await screen.findByText('Formal change saved, without a new version.');
      rerender(await EditScreen({ typeId: TYPE_ID }));

      await switchOff(user);

      expect(await screen.findByText('Criterion saved.')).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Changed elsewhere' })).not.toBeInTheDocument();
      await expect(stored(db)).resolves.toMatchObject({ rowVersion: 3 });
    });

    it('[CL-IHM-18] [IHM-56] saves a proposal from the version that the screen read, and leads to its sheet', async () => {
      const user = userEvent.setup();
      await savedBefore(user, 'proposed');

      await user.click(screen.getByRole('button', { name: SAVE_PROPOSAL }));

      expect(await screen.findByText('Proposal saved. It still has no version.')).toBeVisible();
      expect(screen.getByRole('link', { name: SHEET_LINK })).toHaveAttribute('href', SHEET);
      await expect(stored(db)).resolves.toMatchObject({ definition: TYPED, rowVersion: 8 });
    });

    it('[CL-IHM-18] [IHM-56] modifies a validated sheet from the version that the screen read, and leads to it', async () => {
      const user = userEvent.setup();
      await savedBefore(user, 'validated');

      await user.click(screen.getByRole('button', { name: QUALIFY }));
      await user.click(await screen.findByRole('radio', { name: 'Broadens the type' }));
      await user.type(field(/^Reason for the change/u), 'The coach is part of it.');
      await user.click(screen.getByRole('button', { name: SAVE_CHANGE }));

      expect(await screen.findByText('Substantive change saved as version 2.')).toBeVisible();
      expect(screen.getByRole('link', { name: SHEET_LINK })).toHaveAttribute('href', SHEET);
      await expect(stored(db)).resolves.toMatchObject({
        definition: TYPED,
        version: 2,
        rowVersion: 8,
      });
    });

    it('[CL-IHM-18] saves twice in a row without a new rendering, the second save sending the version of the first', async () => {
      const user = userEvent.setup();
      await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute', status: 'proposed' });
      await renderScreen();
      await retype(user, /^Definition/u, TYPED);
      await user.click(screen.getByRole('button', { name: SAVE_PROPOSAL }));
      await screen.findByText('Proposal saved. It still has no version.');

      await retype(user, /^Example/u, 'A player shouts at his coach.');
      await user.click(screen.getByRole('button', { name: SAVE_PROPOSAL }));

      await vi.waitFor(async () => {
        await expect(stored(db)).resolves.toMatchObject({ definition: TYPED, rowVersion: 3 });
      });
      expect(screen.queryByRole('heading', { name: 'Changed elsewhere' })).not.toBeInTheDocument();
    });

    /** The validated type, its example retyped, preset as formal, with the reason typed. */
    async function presetFormal(user: ReturnType<typeof userEvent.setup>): Promise<void> {
      await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute' });
      await renderScreen();
      await retype(user, /^Example/u, 'A player shouts at his coach.');
      await user.click(screen.getByRole('button', { name: QUALIFY }));
      expect(await screen.findByRole('radio', { name: 'Formal change' })).toBeChecked();
      await user.type(field(/^Reason for the change/u), 'A clearer sheet.');
    }

    it('[TAX-22] [H-TAX-08] presets again a sheet whose definition changed after a formal preset, before it saves anything', async () => {
      const user = userEvent.setup();
      await presetFormal(user);
      await retype(user, /^Definition/u, TYPED);

      await user.click(screen.getByRole('button', { name: SAVE_CHANGE }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The sheet changed since the kind of change was preset, so nothing was saved',
      );
      expect(screen.getByRole('radio', { name: 'Substantive change' })).toBeChecked();
      await expect(stored(db)).resolves.toMatchObject({ version: 1, rowVersion: 1 });

      await user.click(screen.getByRole('radio', { name: 'Narrows the type' }));
      await user.click(screen.getByRole('button', { name: SAVE_CHANGE }));

      expect(
        await screen.findByRole('link', { name: 'Review the events to requalify' }),
      ).toHaveAttribute('href', '/types/bench-dispute/review-events');
      await expect(stored(db)).resolves.toMatchObject({ definition: TYPED, version: 2 });
    });

    it('[CL-IHM-18] [TAX-22] presets the sheet again against the definition that another device saved, which no formal change then puts back', async () => {
      const user = userEvent.setup();
      await presetFormal(user);
      await saveElsewhere(db);

      await user.click(screen.getByRole('button', { name: SAVE_CHANGE }));

      expect(await screen.findByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
      expect(screen.getByRole('radio', { name: 'Substantive change' })).toBeChecked();
      await user.click(screen.getByRole('button', { name: SAVE_CHANGE }));

      // The scope is on screen since the first step: only the answer describes its error.
      await waitFor(() => {
        expect(
          screen.getByRole('radiogroup', { name: 'Scope of the change' }),
        ).toHaveAccessibleDescription(/Choose whether the substantive change broadens the type/u);
      });
      expect(screen.getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
      await expect(
        Promise.all([stored(db), db.select().from(typeSheetChanges)]),
      ).resolves.toMatchObject([{ definition: ELSEWHERE, rowVersion: 2 }, []]);
    });
  });
});
