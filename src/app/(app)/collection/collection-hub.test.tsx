import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCollectionRun,
  insertDetectionRun,
  insertPlayer,
  insertPressSource,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { CollectionHub } from './collection-hub';

import type { Database, DatabaseResult, getDb } from '@/lib/db';

// The database that `getDb()` gives the hub: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOW = toEpochMs(Date.UTC(2026, 10, 24, 9, 30));
const HOUR_MS = 3_600_000;
// The six entries of IHM-71, in order, with the address each opens.
const ENTRIES = [
  ['Press sources', '/collection/sources'],
  ['Collection journal', '/collection/runs'],
  ['Classification queue', '/collection/queue'],
  ['Not-relevant articles', '/collection/not-relevant'],
  ['Detection journal', '/collection/detection-journal'],
  ['Model instructions', '/collection/instructions'],
] as const;
const INSTRUCTIONS_LINE =
  "These instructions cannot be changed in the app: they change only with the app's versions.";

/** A database of its own, which the hub reaches through `getDb()`, at a fixed instant. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** Each entry of the page as it reads: its link's name and address, then its status line. */
function entriesShown(): readonly (readonly string[])[] {
  return screen.getAllByRole('listitem').map((item) => {
    const link = within(item).getByRole('link');
    return [
      link.textContent,
      link.getAttribute('href') ?? '',
      within(item).getByRole('paragraph').textContent,
    ];
  });
}

/** An installation where every entry has something to say, in the owner's zone, Paris. */
async function activeInstallation(db: Database): Promise<void> {
  await insertPressSource(db, { overrides: { healthStatus: 'working' } });
  await insertPressSource(db, { overrides: { healthStatus: 'down' } });
  await insertPressSource(db, { overrides: { healthStatus: 'silent' } });
  await insertPressSource(db, {
    overrides: { activationStatus: 'deactivated', healthStatus: 'down' },
  });
  await insertCollectionRun(db, {
    overrides: { startedAt: new Date(NOW - 2 * HOUR_MS), result: 'failed' },
  });
  const detection = await insertCollectionRun(db, {
    overrides: { taskKey: 'detection', startedAt: new Date(NOW - HOUR_MS) },
  });
  await insertDetectionRun(db, { taskRunId: detection.id, overrides: { eventsCreated: 1 } });
  const { id: pressSourceId } = await insertPressSource(db);
  const player = await insertPlayer(db);
  for (const overrides of [{}, {}, { classificationFailedAt: new Date(NOW) }]) {
    const article = await insertArticle(db, { pressSourceId });
    await insertArticlePart(db, { articleId: article.id, playerId: player.id, overrides });
  }
  // Two articles keep a reason of not being relevant: one attached for another player.
  await insertArticle(db, { pressSourceId, overrides: { notRelevantReasons: ['no_fact'] } });
  await insertArticle(db, {
    pressSourceId,
    overrides: { processingStatus: 'attached', notRelevantReasons: ['old_fact'] },
  });
}

describe('CollectionHub', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-71] [IHM-56] gives the six entries with a link to each, and says what an installation without a run or a source lacks', async () => {
    await servedDatabase();

    render(await CollectionHub());

    expect(
      screen.getByRole('heading', { level: 1, name: 'Collection and detection' }),
    ).toBeVisible();
    expect(entriesShown()).toStrictEqual([
      [
        'Press sources',
        '/collection/sources',
        'No press source is active, so detection cannot work: add one in the press sources.',
      ],
      [
        'Collection journal',
        '/collection/runs',
        'No collection run yet: the first one starts at the next scheduled pass.',
      ],
      [
        'Classification queue',
        '/collection/queue',
        '0 articles waiting for classification, 0 failed.',
      ],
      ['Not-relevant articles', '/collection/not-relevant', '0 articles kept as not relevant.'],
      [
        'Detection journal',
        '/collection/detection-journal',
        'No detection run yet: the first one starts at the next scheduled pass.',
      ],
      ['Model instructions', '/collection/instructions', INSTRUCTIONS_LINE],
    ]);
  });

  it('[IHM-71] [CL-IHM-04] writes the status of each entry, its instants in the zone that the page states once', async () => {
    const db = await servedDatabase();
    await activeInstallation(db);

    render(await CollectionHub());

    expect(screen.getByText('Times in Paris time')).toBeVisible();
    expect(entriesShown()).toStrictEqual([
      ['Press sources', '/collection/sources', '4 sources active, 1 down, 1 silent.'],
      ['Collection journal', '/collection/runs', 'Last run on Tue 24 Nov 2026, 08:30: Failed.'],
      [
        'Classification queue',
        '/collection/queue',
        '2 articles waiting for classification, 1 failed.',
      ],
      ['Not-relevant articles', '/collection/not-relevant', '2 articles kept as not relevant.'],
      [
        'Detection journal',
        '/collection/detection-journal',
        'Last run on Tue 24 Nov 2026, 09:30: 1 event created.',
      ],
      ['Model instructions', '/collection/instructions', INSTRUCTIONS_LINE],
    ]);
  });

  it('[IHM-71] [IHM-56] says why and what to do when sources exist but none is active', async () => {
    const db = await servedDatabase();
    await insertPressSource(db, {
      overrides: { activationStatus: 'withdrawn', withdrawnAt: new Date(NOW) },
    });
    await insertPressSource(db, { overrides: { activationStatus: 'deactivated' } });

    render(await CollectionHub());

    expect(entriesShown()[0]).toStrictEqual([
      'Press sources',
      '/collection/sources',
      'No press source is active, so detection cannot work: add one in the press sources.',
    ]);
  });

  it('[IHM-71] writes a run that has not finished as still running', async () => {
    const db = await servedDatabase();
    await insertCollectionRun(db, {
      overrides: { startedAt: new Date(NOW - HOUR_MS), finishedAt: null, result: null },
    });

    render(await CollectionHub());

    expect(entriesShown()[1]).toStrictEqual([
      'Collection journal',
      '/collection/runs',
      'Last run on Tue 24 Nov 2026, 09:30: still running.',
    ]);
    expect(screen.getByText('Times in Paris time')).toBeVisible();
  });

  it('[IHM-71] [CL-IHM-04] states the zone when only a detection run shows an instant', async () => {
    const db = await servedDatabase();
    const detection = await insertCollectionRun(db, {
      overrides: { taskKey: 'detection', startedAt: new Date(NOW - HOUR_MS) },
    });
    await insertDetectionRun(db, { taskRunId: detection.id, overrides: { eventsCreated: 2 } });

    render(await CollectionHub());

    expect(screen.getByText('Times in Paris time')).toBeVisible();
    expect(entriesShown()[4]).toStrictEqual([
      'Detection journal',
      '/collection/detection-journal',
      'Last run on Tue 24 Nov 2026, 09:30: 2 events created.',
    ]);
  });

  it('[IHM-71] states no zone while no instant is shown', async () => {
    await servedDatabase();

    render(await CollectionHub());

    expect(screen.queryByText(/^Times in /u)).not.toBeInTheDocument();
  });

  it('[IHM-71] offers nothing to edit: only links, and no field or button but the definitions of terms', async () => {
    const db = await servedDatabase();
    await activeInstallation(db);

    render(await CollectionHub());

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toStrictEqual(
      ENTRIES.map(([name]) => name),
    );
    expect(screen.queryAllByRole('button')).toStrictEqual([]);
    expect(screen.queryAllByRole('textbox')).toStrictEqual([]);
  });

  it('[IHM-71] tells in words that the status could not be read, and keeps the six links', async () => {
    const unreadable: DatabaseResult = { ok: false, error: { kind: 'database-not-configured' } };
    harness.getDb.mockResolvedValue(unreadable);

    render(await CollectionHub());

    expect(
      screen.getByRole('heading', { level: 1, name: 'Collection and detection' }),
    ).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The collection and detection status could not be read: try again in a moment.',
    );
    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual(ENTRIES.map(([name, href]) => [name, href]));
    expect(
      screen.getAllByRole('listitem').flatMap((item) => within(item).queryAllByRole('paragraph')),
    ).toStrictEqual([]);
  });

  it('[IHM-61] passes the accessibility rules, on an installation that has run and on one that has not', async () => {
    const db = await servedDatabase();
    const { container: empty } = render(await CollectionHub());
    await expect(axe.run(empty, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await activeInstallation(db);
    const { container: busy } = render(await CollectionHub());
    await expect(axe.run(busy, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
