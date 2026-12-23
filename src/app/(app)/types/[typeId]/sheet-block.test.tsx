import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { notFound } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, typeIllustrationSources } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { SheetBlock, sheetZoneStatement } from './sheet-block';

import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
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

describe('SheetBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-IHM-04] states the zone of its times, the owner zone', async () => {
    await served();

    await expect(sheetZoneStatement()).resolves.toBe('Times in Paris time');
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

  it('[TAX-10] [TAX-13] offers a proposal its rejection and the links to validate and edit it, never its withdrawal', async () => {
    const db = await served();
    await proposal(db, true);

    await shown(PROPOSAL);

    expect(screen.getByRole('button', { name: 'Reject this proposal' })).toBeEnabled();
    expect(decisionLinks()).toStrictEqual([
      ['Validate this type', `/types/${PROPOSAL}/validate`],
      ['Edit the type sheet', `/types/${PROPOSAL}/edit`],
    ]);
    expect(screen.queryByRole('button', { name: 'Withdraw this type' })).not.toBeInTheDocument();
  });

  it('[TAX-03] shows no sources card for a proposal without sources', async () => {
    const db = await served();
    await proposal(db, false);

    await shown(PROPOSAL);

    expect(screen.queryByRole('heading', { name: 'Illustration sources' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reject this proposal' })).toBeEnabled();
  });

  it('[TAX-14] offers a rejected type its reopening alone', async () => {
    const db = await served();
    await insertEventType(db, {
      id: PROPOSAL,
      name: 'Sideline dispute',
      status: 'rejected',
      rejectionReason: 'out_of_scope',
    });

    await shown(PROPOSAL);

    expect(screen.getByRole('button', { name: 'Reopen this type' })).toBeEnabled();
    expect(decisionLinks()).toStrictEqual([]);
    expect(screen.getByText('Out of scope')).toBeVisible();
  });

  it('[TAX-10] [TAX-31] offers a validated type its withdrawal and the links to edit, review its events, its trend and split it', async () => {
    const db = await served();
    await insertEventType(db);

    await shown(MEDIA_STORM);

    expect(screen.getByRole('button', { name: 'Withdraw this type' })).toBeEnabled();
    expect(decisionLinks()).toStrictEqual([
      ['Edit the type sheet', `/types/${MEDIA_STORM}/edit`],
      ['Review the events of this type', `/types/${MEDIA_STORM}/review-events`],
      ['Open the general trend', `/types/${MEDIA_STORM}/trend`],
      ['Split this type', `/types/${MEDIA_STORM}/split`],
    ]);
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

  it('[TAX-31] [SEN-19] shows a withdrawn type archived with its reason, and no decision at all', async () => {
    const db = await served();
    await insertEventType(db, {
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'Covered by another type.',
    });

    const { container } = await shown(MEDIA_STORM);

    expect(screen.getByText('Archived')).toBeVisible();
    expect(screen.getByText('Covered by another type.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Decisions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /type|proposal/u })).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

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
