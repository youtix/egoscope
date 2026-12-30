import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { notFound } from 'next/navigation';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { proposedSupplements } from '@/lib/backtests';
import { createTestDatabase, eventTypeStatusChanges, typeIllustrationSources } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertRequest,
  insertUnmappedPlayer,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { SheetBlock, sheetZoneStatement } from './sheet-block';

import type { DecisionState, DecisionTarget } from './decision-run';
import type { Database, DatabaseResult } from '@/lib/db';

/** The fields that a form sent, by name. */
type Sent = Readonly<Record<string, FormDataEntryValue>>;

const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  // Which decision was sent, with what the block and its form gave it.
  sent: [] as (readonly [decision: string, target: DecisionTarget, fields: Sent])[],
  accept: vi.fn(),
  acceptAll: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
/** An action that keeps what `decision` was sent with, and answers nothing yet. */
const actionOf = vi.hoisted(
  () =>
    (decision: string) =>
    async (target: DecisionTarget, formData?: FormData): Promise<DecisionState> => {
      harness.sent.push([decision, target, Object.fromEntries(formData ?? new FormData())]);
      await Promise.resolve();
      return { status: 'idle' };
    },
);
// The Server Actions, whose own tests are beside them: these see which one a decision calls.
vi.mock(import('./sheet-block-actions'), () => ({
  rejectType: actionOf('reject'),
  reopenType: actionOf('reopen'),
}));
vi.mock(import('./reactivation-actions'), () => ({
  reactivateTypeAction: actionOf('reactivate'),
}));
vi.mock(import('./withdrawal-actions'), () => ({ withdrawTypeAction: actionOf('withdraw') }));
vi.mock(import('./supplement-actions'), () => ({ acceptSheetSupplement: harness.accept }));
vi.mock(import('./supplement-accept-all-actions'), () => ({
  acceptAllSheetSupplements: harness.acceptAll,
}));
// The real read of the proposals, watched, so that a test sees which sheets read them.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, proposedSupplements: vi.fn(original.proposedSupplements) };
});
// What `notFound()` throws, so that a test sees the block give up on an address.
const NOT_FOUND = new Error('not found');
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  notFound: vi.fn(() => {
    throw NOT_FOUND;
  }),
}));

// Wednesday 25 November 2026, 10:30 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PROPOSAL = 'sideline-dispute';
// The version of the type that the block reads, which its decision sends (CL-IHM-18).
const VERSION = 4;
// The buttons of the facts of every sheet: the terms that open their definitions (IHM-15).
const TERMS = ['Type sheet', 'Dating rule'];
const REACTIVATE = 'Reactivate this type';
const SUPPLEMENTS = 'Supplementary requests';
const VALIDATED = [{ fromStatus: 'proposed', toStatus: 'validated' }] as const;
const REACTIVATED = [
  ...VALIDATED,
  { fromStatus: 'validated', toStatus: 'withdrawn' },
  { fromStatus: 'withdrawn', toStatus: 'validated' },
] as const;
const DERIVATION_STARTED =
  'Its full calendar derivation started when it was reactivated: it adds the events missed while the type was withdrawn.';

/** A database of the test's own, which `getDb()` gives the block, read at a fixed instant. */
async function served(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(installFakeClock(fixedClock(AT)));
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** A research proposal of an exploration, with one illustration source dated alone when `hasSource`. */
async function proposal(db: Database, hasSource: boolean) {
  await insertEventType(db, {
    id: PROPOSAL,
    name: 'Sideline dispute',
    status: 'proposed',
    origin: 'exploration',
    rowVersion: VERSION,
  });
  if (hasSource) {
    await db.insert(typeIllustrationSources).values({
      eventTypeId: PROPOSAL,
      position: 1,
      url: 'https://news.example.org/sideline',
      outlet: 'Example Daily',
      publicationDateOn: '2026-10-14',
    });
  }
}

/** Renders the block of `typeId`. */
async function shown(typeId: string) {
  return render(await SheetBlock({ typeId }));
}

/** The links to the screens of the app, each as its text and address: the links of the decisions here. */
function decisionLinks(): readonly (readonly [string | null, string | null])[] {
  return screen
    .queryAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')] as const)
    .filter(([, href]) => href?.startsWith('/') === true);
}

/** The text of every button of the block, in order: the terms of its facts, then its decisions. */
function buttons(): readonly (string | null)[] {
  return screen.getAllByRole('button').map((button) => button.textContent);
}

/** Asks for the rejection of the proposal shown and agrees to its first question. */
async function agreeToReject(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Reject this proposal' }));
  const question = await screen.findByRole('alertdialog', { name: 'Reject this proposal?' });
  await user.click(within(question).getByRole('button', { name: 'Reject the proposal' }));
}

describe('SheetBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    harness.sent.length = 0;
    harness.accept.mockReset().mockResolvedValue({ status: 'succeeded' });
    vi.mocked(proposedSupplements).mockClear();
  });

  it('[CL-IHM-04] states the zone of its times, the owner zone', async () => {
    await served();

    await expect(sheetZoneStatement()).resolves.toBe('Times in Paris time');
  });

  it('[CL-IHM-04] writes the times of the sheet and of its sources in the zone that the owner chose', async () => {
    const db = await served();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await insertEventType(db, {
      id: PROPOSAL,
      name: 'Sideline dispute',
      status: 'proposed',
      createdAt: new Date(AT),
    });
    await db.insert(typeIllustrationSources).values({
      eventTypeId: PROPOSAL,
      position: 1,
      url: 'https://news.example.org/sideline',
      publicationDateOn: '2026-10-15',
      publicationAt: new Date(Date.UTC(2026, 9, 15, 18, 30)),
      publicationOffsetMinutes: 120,
    });

    await shown(PROPOSAL);

    await expect(sheetZoneStatement()).resolves.toBe('Times in New York time');
    expect(screen.getByText('Wed 25 Nov 2026, 04:30')).toBeVisible();
    expect(screen.getByText('Thu 15 Oct 2026, 14:30')).toBeVisible();
  });

  it('[IHM-15] [TAX-03] [CL-TAX-16] shows a proposal: its sheet under the term that opens its definition, and its sources', async () => {
    const db = await served();
    await proposal(db, true);

    const { container } = await shown(PROPOSAL);

    expect(screen.getByRole('button', { name: 'Type sheet' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Illustration sources' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Real articles that the exploration cited for this proposal. They are erased once it is validated or rejected.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'https://news.example.org/sideline' })).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it('[TAX-10] [TAX-13] offers a proposal its rejection and the links to validate and edit it, and no other decision', async () => {
    const db = await served();
    await proposal(db, true);

    await shown(PROPOSAL);

    expect(buttons()).toStrictEqual([...TERMS, 'Reject this proposal']);
    expect(screen.getByRole('button', { name: 'Reject this proposal' })).toBeEnabled();
    expect(decisionLinks()).toStrictEqual([
      ['Validate this type', `/types/${PROPOSAL}/validate`],
      ['Edit the type sheet', `/types/${PROPOSAL}/edit`],
    ]);
  });

  it('[TAX-13] offers the reasons of the closed list of a rejection, in its order', async () => {
    const db = await served();
    await proposal(db, false);

    await shown(PROPOSAL);

    const reasons = within(screen.getByRole('radiogroup', { name: 'Reason' }));
    const labeled = [
      ['Not clean', 'not_clean'],
      ['Not datable', 'not_datable'],
      ['Duplicate of an existing type', 'duplicate_of_existing_type'],
      ['Out of scope', 'out_of_scope'],
      ['Other', 'other'],
    ] as const;
    expect(reasons.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual(
      labeled.map(([, value]) => value),
    );
    expect(
      labeled.map(([name]) => reasons.getByRole('radio', { name }).getAttribute('value')),
    ).toStrictEqual(labeled.map(([, value]) => value));
  });

  it('[TAX-03] [CL-TAX-16] shows no sources card for a proposal without sources, and rejects it after one question, at the version read', async () => {
    const user = userEvent.setup();
    const db = await served();
    await proposal(db, false);

    await shown(PROPOSAL);

    expect(screen.queryByRole('heading', { name: 'Illustration sources' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Out of scope' }));
    await agreeToReject(user);

    await waitFor(() => {
      expect(harness.sent).toStrictEqual([
        [
          'reject',
          { typeId: PROPOSAL, expectedVersion: VERSION },
          { reason: 'out_of_scope', comment: '' },
        ],
      ]);
    });
    expect(
      screen.queryByRole('alertdialog', { name: 'Erase its illustration sources?' }),
    ).not.toBeInTheDocument();
  });

  it('[CL-TAX-16] asks a second question before it rejects a proposal with a source', async () => {
    const user = userEvent.setup();
    const db = await served();
    await proposal(db, true);
    await shown(PROPOSAL);

    await agreeToReject(user);

    expect(
      await screen.findByRole('alertdialog', { name: 'Erase its illustration sources?' }),
    ).toBeVisible();
    expect(harness.sent).toStrictEqual([]);
  });

  it('[TAX-14] [CL-IHM-18] offers a rejected type its reopening alone, at the version read', async () => {
    const user = userEvent.setup();
    const db = await served();
    await insertEventType(db, {
      id: PROPOSAL,
      name: 'Sideline dispute',
      status: 'rejected',
      rejectionReason: 'out_of_scope',
      rowVersion: VERSION,
    });

    await shown(PROPOSAL);

    expect(buttons()).toStrictEqual([...TERMS, 'Reopen this type']);
    expect(decisionLinks()).toStrictEqual([]);
    expect(screen.getByText('Out of scope')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Reopen this type' }));

    await waitFor(() => {
      expect(harness.sent).toStrictEqual([
        ['reopen', { typeId: PROPOSAL, expectedVersion: VERSION }, {}],
      ]);
    });
  });

  it('[TAX-10] [TAX-31] [CL-IHM-18] offers a validated type its withdrawal alone, at the version read, and the links to edit, review its events, its trend and split it', async () => {
    const user = userEvent.setup();
    const db = await served();
    await insertEventType(db, { rowVersion: VERSION });

    await shown(MEDIA_STORM);

    expect(buttons()).toStrictEqual([...TERMS, 'Withdraw this type', SUPPLEMENTS]);
    expect(decisionLinks()).toStrictEqual([
      ['Edit the type sheet', `/types/${MEDIA_STORM}/edit`],
      ['Review the events of this type', `/types/${MEDIA_STORM}/review-events`],
      ['Open the general trend', `/types/${MEDIA_STORM}/trend`],
      ['Split this type', `/types/${MEDIA_STORM}/split`],
    ]);

    await user.type(screen.getByRole('textbox', { name: 'Reason' }), 'Covered by another type.');
    await user.click(screen.getByRole('button', { name: 'Withdraw this type' }));

    await waitFor(() => {
      expect(harness.sent).toStrictEqual([
        [
          'withdraw',
          { typeId: MEDIA_STORM, expectedVersion: VERSION },
          { reason: 'Covered by another type.' },
        ],
      ]);
    });
  });

  it('[CL-TAX-20] never offers to split a calendar-derived type, and marks its dating rule', async () => {
    const db = await served();
    const type = await insertCalendarType(db);

    await shown(type.id);

    expect(decisionLinks().map(([text]) => text)).toStrictEqual([
      'Edit the type sheet',
      'Review the events of this type',
      'Open the general trend',
    ]);
    expect(screen.getByText('derived from the calendar')).toBeVisible();
    expect(screen.getByText('Known in advance')).toBeVisible();
  });

  it('[TAX-31] [SEN-19] shows a withdrawn type archived with its reason, and its reactivation as its only decision', async () => {
    const db = await served();
    await insertEventType(db, {
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'Covered by another type.',
    });

    const { container } = await shown(MEDIA_STORM);

    expect(screen.getByText('Archived')).toBeVisible();
    expect(screen.getByText('Covered by another type.')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Decisions' })).toBeInTheDocument();
    expect([buttons(), decisionLinks()]).toStrictEqual([[...TERMS, REACTIVATE], []]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it.each([
    [
      'research',
      insertEventType,
      'The dating rule gives a single reference date, established by a dated press source.',
    ],
    [
      'calendar-derived',
      insertCalendarType,
      'The dating rule gives a single reference date, established by the schedule.',
    ],
  ])(
    '[TAX-32] [CL-TAX-20] [CL-IHM-18] offers a %s type that the owner withdrew the points of its own checklist, and sends them at the version read',
    async (_case, insert, datingPoint) => {
      const user = userEvent.setup();
      const db = await served();
      const type = await insert(db, {
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Covered by another type.',
        rowVersion: VERSION,
      });

      await shown(type.id);

      const points = within(screen.getByRole('group', { name: 'Clean and datable checklist' }));
      expect(points.getAllByRole('checkbox')).toStrictEqual(
        [
          'The type is recognized by a public, observable fact.',
          'The criteria allow a yes-or-no decision.',
          'No fact belongs both to this type and to another validated type.',
          'The fact targets a player by name.',
          'No criterion depends on the measured game.',
          datingPoint,
          'The documentation difficulty is given.',
          'The example names no real person.',
        ].map((name) => points.getByRole('checkbox', { name })),
      );

      await user.click(
        points.getByRole('checkbox', { name: 'The fact targets a player by name.' }),
      );
      await user.click(screen.getByRole('button', { name: REACTIVATE }));

      await waitFor(() => {
        expect(harness.sent).toStrictEqual([
          [
            'reactivate',
            { typeId: type.id, expectedVersion: VERSION },
            { 'confirmed-player_by_name': 'on' },
          ],
        ]);
      });
    },
  );

  it.each([
    [
      'absorbed by a merge',
      'merged_into',
      'This type was merged into another one and cannot be reactivated: use the type that replaced it.',
    ],
    [
      'withdrawn by a split',
      'split_into',
      'This type was split into new types and cannot be reactivated: use the types that replaced it.',
    ],
  ] as const)(
    '[TAX-32] shows the reactivation of a type %s unavailable, with its reason and no checklist',
    async (_case, withdrawalReasonKind, reason) => {
      const db = await served();
      await insertEventType(db, { status: 'withdrawn', withdrawalReasonKind });

      const { container } = await shown(MEDIA_STORM);

      const button = screen.getByRole('button', { name: REACTIVATE });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(reason);
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
    },
  );

  it.each([
    {
      shows: 'says that the full derivation started for a reactivated calendar-derived type',
      insert: insertCalendarType,
      history: REACTIVATED,
      notices: 1,
    },
    {
      shows: 'says nothing of a derivation for a calendar-derived type never withdrawn',
      insert: insertCalendarType,
      history: VALIDATED,
      notices: 0,
    },
    {
      shows: 'says nothing of a derivation for a reactivated research type',
      insert: insertEventType,
      history: REACTIVATED,
      notices: 0,
    },
  ] as const)('[TAX-32] [CL-TAX-20] $shows', async ({ insert, history, notices }) => {
    const db = await served();
    const { id } = await insert(db);
    await db
      .insert(eventTypeStatusChanges)
      .values(history.map((transition) => ({ eventTypeId: id, ...transition })));

    const { container } = await shown(id);

    expect(screen.queryAllByText(DERIVATION_STARTED)).toHaveLength(notices);
    expect(screen.getByRole('button', { name: 'Withdraw this type' })).toBeEnabled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it('[BKT-05] [IHM-31] lists under a validated research type the players whose coverage lacks it, and sends the acceptance of one', async () => {
    const db = await served();
    await insertEventType(db);
    const { id } = await insertEventType(db, { id: PROPOSAL, name: 'Sideline dispute' });
    // Both players are profiled on the media storm; the second one covers the type too.
    const storm = { eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2026-11-08' };
    const lacking = await insertUnmappedPlayer(db, { displayName: 'Abel Quinto' });
    await insertImport(db, { request: await insertRequest(db, { playerId: lacking.id }) });
    const covering = await insertUnmappedPlayer(db, { displayName: 'Dario Penn' });
    const covered = [storm, { ...storm, eventTypeId: id }];
    const request = await insertRequest(db, { playerId: covering.id, types: covered });
    await insertImport(db, { request, covered });

    await shown(id);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Accept the supplement' }));

    expect(screen.getAllByRole('listitem').map((line) => line.textContent)).toStrictEqual([
      'Abel QuintoAccept the supplement',
    ]);
    await waitFor(() => {
      expect(harness.accept).toHaveBeenCalledExactlyOnceWith({
        typeId: id,
        playerId: lacking.id,
      });
    });
  });

  it.each([
    ['a calendar-derived type', insertCalendarType, {}],
    ['a proposal', insertEventType, { status: 'proposed' }],
    ['a rejected type', insertEventType, { status: 'rejected', rejectionReason: 'out_of_scope' }],
    [
      'a withdrawn type',
      insertEventType,
      { status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Covered.' },
    ],
  ] as const)(
    '[BKT-05] [IHM-31] shows no supplements for %s, and reads none',
    async (_case, insert, overrides) => {
      const db = await served();
      const { id } = await insert(db, overrides);

      await shown(id);

      expect(screen.queryByRole('button', { name: SUPPLEMENTS })).not.toBeInTheDocument();
      expect(proposedSupplements).not.toHaveBeenCalled();
    },
  );

  it('fails, for the error screen, when the database cannot be reached', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(SheetBlock({ typeId: MEDIA_STORM })).rejects.toThrow(
      'The type sheet cannot reach the database: database-not-configured.',
    );
  });

  it('[CL-IHM-19] gives up on a type that does not exist', async () => {
    await served();

    await expect(SheetBlock({ typeId: 'no-such-type' })).rejects.toBe(NOT_FOUND);
    expect(notFound).toHaveBeenCalledOnce();
  });
});
