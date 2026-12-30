import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { acceptSupplement } from '@/lib/backtests';
import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { ValidationScreen } from './validation-screen';

import type { acceptAllTypeSupplements } from './accept-all-actions';
import type { acceptTypeSupplement, validateType } from './actions';
import type { Database, DatabaseResult } from '@/lib/db';
import type { LeaguePlayer } from '@/lib/testing';

// The database that `getDb()` serves the screen: each test's own. The Server Actions that the
// screen hands its forms: actions.test.ts and accept-all-actions.test.ts prove them.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  validateType: vi.fn<typeof validateType>(),
  acceptTypeSupplement: vi.fn<typeof acceptTypeSupplement>(),
  acceptAllTypeSupplements: vi.fn<typeof acceptAllTypeSupplements>(),
}));
vi.mock(import('./actions'), () => ({
  validateType: harness.validateType,
  acceptTypeSupplement: harness.acceptTypeSupplement,
}));
vi.mock(import('./accept-all-actions'), () => ({
  acceptAllTypeSupplements: harness.acceptAllTypeSupplements,
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// 10:00 UTC on 11 November 2026, the 11th in Paris, the owner's zone by default.
const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10));
const PROPOSAL = 'contract-dispute';
const CHECKLIST = 'Clean and datable checklist';
const VALIDATE = 'Validate this type';
const ACCEPT = 'Accept the supplement';
const ACCEPT_ALL = 'Accept all the supplements';
const WAITS = 'Available once the current request is imported or canceled.';
const OPEN_SHEET = 'Open the type sheet';
const INCOMPLETE = 'This proposal cannot be validated until its sheet is complete. Missing:';
const TO_FILL = 'Edit the type sheet to complete it.';
const PRESS_DATING =
  'The dating rule gives a single reference date, established by a dated press source.';
const SCHEDULE_DATING =
  'The dating rule gives a single reference date, established by the schedule.';
const POINTS_AROUND_DATING = [
  'The type is recognized by a public, observable fact.',
  'The criteria allow a yes-or-no decision.',
  'No fact belongs both to this type and to another validated type.',
  'The fact targets a player by name.',
  'No criterion depends on the measured game.',
];
const LAST_POINTS = ['The documentation difficulty is given.', 'The example names no real person.'];
const byName = (left: string | null, right: string | null) =>
  (left ?? '').localeCompare(right ?? '', 'en');

/** Whether the boxes of the checklist are those named `names`, in this order. */
function hasPoints(names: readonly string[]): boolean {
  const group = within(screen.getByRole('group', { name: CHECKLIST }));
  const boxes = group.getAllByRole('checkbox');
  return (
    boxes.length === names.length &&
    names.every((name, index) => group.getByRole('checkbox', { name }) === boxes[index])
  );
}

/** The screen of the type `typeId`, as the page renders it. */
async function renderScreen(typeId = PROPOSAL) {
  return render(await ValidationScreen({ typeId }));
}

describe('ValidationScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockReset().mockResolvedValue({ ok: true, db });
    harness.validateType.mockReset().mockResolvedValue({ status: 'succeeded' });
    harness.acceptTypeSupplement.mockReset().mockResolvedValue({ status: 'succeeded' });
    harness.acceptAllTypeSupplements.mockReset().mockResolvedValue({ status: 'succeeded' });
    await insertEventType(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The proposal of a research type, its sheet complete, with `overrides`. */
  async function proposal(overrides: Parameters<typeof insertEventType>[1] = {}) {
    return insertEventType(db, {
      id: PROPOSAL,
      name: 'Contract dispute',
      status: 'proposed',
      ...overrides,
    });
  }

  it('[CA-TAX-01] [TAX-01] names the missing dating rule of a proposal, offers the editing of its sheet, and no checklist', async () => {
    await proposal({ datingRule: null });

    const { container } = await renderScreen();

    expect(screen.getByRole('status')).toHaveTextContent(`${INCOMPLETE} Dating rule. ${TO_FILL}`);
    expect(screen.getByRole('link', { name: 'Edit the type sheet' })).toHaveAttribute(
      'href',
      '/types/contract-dispute/edit',
    );
    expect([
      screen.queryByRole('group', { name: CHECKLIST }),
      screen.queryByRole('button', { name: VALIDATE }),
    ]).toStrictEqual([null, null]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CA-TAX-01] [CL-DET-18] names every missing element, the name first while it is still the mention "text not kept"', async () => {
    await proposal({
      name: 'text not kept',
      definition: null,
      inclusionCriteria: null,
      exclusionCriteria: null,
      datingRule: null,
      genericExample: null,
      documentationDifficulty: null,
    });

    await renderScreen();

    expect(screen.getByRole('status')).toHaveTextContent(
      `${INCOMPLETE} Name, Definition, Inclusion criteria, Exclusion criteria, Dating rule, Example, Documentation difficulty. ${TO_FILL}`,
    );
  });

  it('[CA-TAX-02] [TAX-12] [IHM-15] shows a complete proposal with its sheet and the eight points of its checklist, the dating point by a press source', async () => {
    await proposal();

    const { container } = await renderScreen();

    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toStrictEqual([
      'Validation',
      'Sheet to validate',
    ]);
    expect(screen.getAllByRole('button', { name: 'Dating rule' })).toHaveLength(1);
    expect(hasPoints([...POINTS_AROUND_DATING, PRESS_DATING, ...LAST_POINTS])).toBe(true);
    expect(screen.getByRole('button', { name: VALIDATE })).toHaveAttribute('type', 'submit');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-18] hands the form of its checklist the proposal at the version that it shows', async () => {
    await proposal({ rowVersion: 3 });
    await renderScreen();

    await userEvent.setup().click(screen.getByRole('button', { name: VALIDATE }));

    await waitFor(() => {
      expect(harness.validateType.mock.calls.map(([target]) => target)).toStrictEqual([
        { typeId: PROPOSAL, expectedVersion: 3 },
      ]);
    });
  });

  it('[CA-TAX-02] [CL-TAX-20] reads the dating point of a calendar-derived proposal as established by the schedule', async () => {
    await insertCalendarType(db, { status: 'proposed' });

    await renderScreen('birthday');

    expect(hasPoints([...POINTS_AROUND_DATING, SCHEDULE_DATING, ...LAST_POINTS])).toBe(true);
  });

  it('[CA-TAX-11] [TAX-20] lists, for a validated research type, a supplementary request to accept for each of the three players whose backtest was imported, then leads to its sheet', async () => {
    const names: string[] = [];
    for (const source of ['p01', 'p02', 'p03'] satisfies LeaguePlayer[]) {
      const player = await insertPlayer(db, { source });
      await insertImport(db, { request: await insertRequest(db, { playerId: player.id }) });
      names.push(player.displayName);
    }
    await insertPlayer(db, { source: 'p04' });
    await proposal({ status: 'validated' });
    // Another research type that these players lack too, whose supplements this screen leaves out.
    await insertEventType(db, { id: 'public-feud', name: 'Public feud', status: 'validated' });

    const { container } = await renderScreen();

    expect(screen.getByText('This type is validated.')).toBeVisible();
    const lines = screen.getAllByRole('listitem').map((line) => line.textContent);
    expect(lines.toSorted(byName)).toStrictEqual(
      names.map((name) => `${name}${ACCEPT}`).toSorted(byName),
    );
    expect(screen.queryByRole('group', { name: CHECKLIST })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: OPEN_SHEET })).toHaveAttribute(
      'href',
      '/types/contract-dispute',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CA-TAX-11] [BKT-05] hands the acceptance of a line the validated type and the player of the line', async () => {
    const player = await insertPlayer(db, { source: 'p01' });
    await insertImport(db, { request: await insertRequest(db, { playerId: player.id }) });
    await proposal({ status: 'validated' });
    await renderScreen();

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT }));

    await waitFor(() => {
      expect(harness.acceptTypeSupplement.mock.calls.map(([target]) => target)).toStrictEqual([
        { typeId: PROPOSAL, playerId: player.id },
      ]);
    });
  });

  it('[BKT-05] [CL-BKT-25] hands the control for all the validated type, and shows in each line served its request once the screen is read again', async () => {
    for (const source of ['p01', 'p02'] satisfies LeaguePlayer[]) {
      const player = await insertPlayer(db, { source });
      await insertImport(db, { request: await insertRequest(db, { playerId: player.id }) });
    }
    await proposal({ status: 'validated' });
    harness.acceptAllTypeSupplements.mockImplementation(async (typeId) => {
      await db.transaction(async (tx) =>
        acceptSupplement(tx, { proposal: 'type_for_all', eventTypeId: typeId }),
      );
      return { status: 'succeeded' };
    });
    const { rerender } = await renderScreen();

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));
    await screen.findByText(/^The first NBA game of the players left/u);
    rerender(await ValidationScreen({ typeId: PROPOSAL }));

    expect(harness.acceptAllTypeSupplements).toHaveBeenCalledExactlyOnceWith(PROPOSAL);
    const lines = screen.getAllByRole('listitem');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(within(line).getByRole('link', { name: /^REQ-/u })).toHaveAttribute(
        'href',
        expect.stringMatching(/^\/backtests\/\d+$/u),
      );
      expect(line).toHaveTextContent(WAITS);
    }
    expect(screen.queryByRole('button', { name: /^Accept/u })).not.toBeInTheDocument();
  });

  it('[CL-TAX-20] [CL-TAX-19] says that a validated calendar-derived type started its derivation, proposes no supplement, and leads to its sheet', async () => {
    const player = await insertPlayer(db, { source: 'p01' });
    await insertImport(db, { request: await insertRequest(db, { playerId: player.id }) });
    await insertCalendarType(db);

    const { container } = await renderScreen('birthday');

    expect(screen.getAllByRole('status').map((status) => status.textContent)).toStrictEqual([
      'This type is validated.',
      'Its events are derived from the schedule: their derivation for the followed players started at its validation.',
    ]);
    expect(screen.queryByRole('button', { name: ACCEPT })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: OPEN_SHEET })).toHaveAttribute(
      'href',
      '/types/birthday',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it.each([
    ['rejected', 'Rejected', { rejectionReason: 'not_clean' }],
    ['withdrawn', 'Withdrawn', { withdrawalReasonKind: 'entered', withdrawalReason: 'Too rare.' }],
  ] as const)(
    '[TAX-12] [TAX-14] says that a %s type is no longer a proposal, with its status',
    async (status, written, columns) => {
      await proposal({ status, ...columns });

      const { container } = await renderScreen();

      expect(screen.getByText('Contract dispute')).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent(
        `This type is no longer a proposal, so it cannot be validated here. Its status: ${written}.`,
      );
      expect([
        screen.queryByRole('group', { name: CHECKLIST }),
        screen.queryByRole('button', { name: ACCEPT }),
      ]).toStrictEqual([null, null]);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});

describe('the reading of the type to validate', () => {
  it(
    '[CL-IHM-19] answers with the not-found screen for a type that does not exist',
    async () => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      harness.getDb.mockReset().mockResolvedValue({ ok: true, db: database.db });

      await expect(ValidationScreen({ typeId: 'no-such-type' })).rejects.toMatchObject({
        digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
      });
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  it('[TAX-12] fails, for the error screen to show, when the server has no database', async () => {
    harness.getDb
      .mockReset()
      .mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(ValidationScreen({ typeId: PROPOSAL })).rejects.toThrow(
      'The server cannot read the type to validate: database-not-configured.',
    );
  });
});
