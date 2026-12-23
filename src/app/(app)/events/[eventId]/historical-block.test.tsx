import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { createTestDatabase, eventImportWarnings, events, tallyExits } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { getType } from '@/lib/taxonomy';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { HistoricalBlock } from './historical-block';
import { deleteHistoricalEvent } from './historical-block-actions';

import type { DeletionState } from './historical-block-actions';
import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the block and the action, and what `redirect()` throws
// in these tests: the address it sends the device to.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<typeof getDb>(),
  Redirected: class Redirected extends Error {
    readonly to: string;

    constructor(to: string) {
      super(`Redirected to ${to}`);
      this.to = to;
    }
  },
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new harness.Redirected(to);
  },
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/events'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, getEvent: vi.fn(original.getEvent) };
});
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn<typeof requestRun>(),
}));
vi.mock(import('@/lib/taxonomy'), async (importOriginal) => {
  const taxonomy = await importOriginal();
  return { ...taxonomy, getType: vi.fn(taxonomy.getType) };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
// What the deletion's transaction and the run request did, in order.
const steps: string[] = [];
const IDLE: DeletionState = { status: 'idle' };
const NOTE = 'The day of the first report could not be checked.';
const OPEN_SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;

// The reasons of IMP-33, each with its label, in the order of the closed list.
const REASONS = [
  ['inaccurate_fact_or_false_source', 'Inaccurate fact or false source'],
  ['outside_type_criteria', "Outside the type's criteria"],
  ['duplicate', 'Duplicate'],
  ['other', 'Other'],
] as const;

/**
 * The type of each read of a type, without the database it was read from: a failed
 * comparison then writes a few numbers, never the whole PGlite database.
 */
function typesRead(): readonly string[] {
  return vi.mocked(getType).mock.calls.map(([, typeId]) => typeId);
}

/** A database of the test's own, which the block and the action reach through `getDb()`, and an open session. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  steps.length = 0;
  const transaction = database.db.transaction.bind(database.db);
  vi.spyOn(database.db, 'transaction').mockImplementation(async (callback, config) => {
    const committed = await transaction(callback, config);
    steps.push('committed');
    return committed;
  });
  vi.mocked(requestRun).mockImplementation(async () => {
    steps.push('run requested');
    await Promise.resolve();
    return { ok: true, deferred: false };
  });
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  vi.mocked(requireSession).mockResolvedValue(OPEN_SESSION);
  return database.db;
}

/**
 * A historical media storm of the first invented player, brought by his first import, with
 * an unverified note and a source; a second import added a second source.
 */
async function historicalEvent(db: Database) {
  const player = await insertPlayer(db);
  await insertEventType(db);
  const origin = await insertImport(db, {
    request: await insertRequest(db, { playerId: player.id }),
  });
  const event = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: origin.id,
    overrides: { researchConfidence: 'medium', unverifiedNote: NOTE, precedence: 'uncertain' },
  });
  await insertEventSource(db, {
    playerEventId: event.id,
    overrides: { addedByImportId: origin.id, spotCheckVerdict: 'inconsistent' },
  });
  return { player, origin, event };
}

/** The block of the event `eventId`, rendered. */
async function shown(eventId: number | string) {
  return render(await HistoricalBlock({ eventId: String(eventId) }));
}

/** A submission of the deletion form. */
function form(reason: string, detail = ''): FormData {
  const data = new FormData();
  data.set('reason', reason);
  data.set('detail', detail);
  return data;
}

/** The answer of the action to a deletion of `eventId` at `expectedVersion`. */
async function deletion(eventId: number, expectedVersion: number, data: FormData) {
  return deleteHistoricalEvent({ eventId, expectedVersion }, IDLE, data);
}

describe('HistoricalBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IMP-19] [IMP-31] [IMP-17] [IMP-23] shows what the imports traced of a historical event, its warnings with their labels, and its deletion', async () => {
    const db = await servedDatabase();
    const { player, origin, event } = await historicalEvent(db);
    const added = await insertImport(db, {
      request: await insertRequest(db, { playerId: player.id }),
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: {
        position: 2,
        url: 'https://news.example.com/second-report',
        cleanedUrl: 'https://news.example.com/second-report',
        addedByImportId: added.id,
        linkStatus: 'not_found',
      },
    });
    await db.insert(eventImportWarnings).values([
      { playerEventId: event.id, importId: origin.id, kind: 'attached_to_surviving_type' },
      {
        playerEventId: event.id,
        importId: origin.id,
        kind: 'text_too_long_ignored',
        field: 'unverified_note',
      },
      {
        playerEventId: event.id,
        importId: origin.id,
        kind: 'source_dropped',
        sourceDropCause: 'home_page',
        relatedPosition: 3,
      },
      {
        playerEventId: event.id,
        importId: origin.id,
        kind: 'possible_citation_marker',
        field: 'detail',
      },
    ]);

    const { container } = await shown(event.id);
    const block = within(container);
    const values = block.getAllByRole('definition');
    const facts = block
      .getAllByRole('term')
      .map((term, index) => [term.firstChild?.textContent, values[index]?.textContent]);

    expect(facts).toStrictEqual([
      ['Research confidence', 'Medium'],
      ['Not verified', NOTE],
      ['Precedence', 'Uncertain'],
      [
        'Import warnings',
        [
          'Attached to the surviving type Media storm',
          'Unverified note too long, ignored',
          'Source 3 dropped: Home page',
          'Possible citation marker in context detail',
        ].join(''),
      ],
      ['Origin import', `Import no. ${String(origin.sequenceNumber)}`],
      ['Imports that added sources', `Import no. ${String(added.sequenceNumber)}`],
      ['Link check', 'Source 2: Not found'],
      ['Spot check', 'Source 1: Inconsistent'],
    ]);
    expect(typesRead()).toStrictEqual([event.eventTypeId]);
  });

  it('[CA-IMP-20] [DSN-26] titles the block, offers the deletion and leaves withdrawal to the event page', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);

    const { container } = await shown(event.id);
    const block = within(container);

    expect(block.getByRole('heading', { level: 2 })).toHaveTextContent('Import details');
    expect(block.getByRole('radiogroup', { name: 'Reason' })).toBeInTheDocument();
    expect(block.getByRole('button', { name: 'Delete' })).toBeEnabled();
    expect(block.queryByRole('link', { name: /withdraw|correct/iu })).not.toBeInTheDocument();

    const results = await axe.run(container, WCAG_22_AA);

    expect(results.violations).toStrictEqual([]);
  });

  it('[CA-IMP-20] [IMP-33] offers the reasons of the closed list, in its order, each with its label', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);

    await shown(event.id);
    const reasons = within(screen.getByRole('radiogroup', { name: 'Reason' }));
    const radios = reasons.getAllByRole('radio');

    expect(radios.map((radio) => radio.getAttribute('value'))).toStrictEqual(
      REASONS.map(([value]) => value),
    );
    expect(REASONS.map(([, name]) => reasons.getByRole('radio', { name }))).toStrictEqual(radios);
  });

  it('reads the type of the event only when a warning names it', async () => {
    const db = await servedDatabase();
    const { origin, event } = await historicalEvent(db);

    await shown(event.id);

    expect(screen.getAllByRole('term').map((term) => term.firstChild?.textContent)).toStrictEqual([
      'Research confidence',
      'Not verified',
      'Precedence',
      'Origin import',
      'Spot check',
    ]);
    expect(screen.getByText(`Import no. ${String(origin.sequenceNumber)}`)).toBeInTheDocument();
    expect(typesRead()).toStrictEqual([]);
  });

  it('[IMP-17] [IMP-33] links a shared link to the other event, and drops it once that event is deleted', async () => {
    const db = await servedDatabase();
    const { player, origin, event } = await historicalEvent(db);
    const other = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: origin.id,
    });
    await db.insert(eventImportWarnings).values({
      playerEventId: event.id,
      importId: origin.id,
      kind: 'shared_link',
      relatedPlayerEventId: other.id,
    });

    const { container: before, unmount } = await shown(event.id);

    expect(
      within(before)
        .getAllByRole('definition')
        .map((value) => value.textContent),
    ).toStrictEqual([
      'Medium',
      NOTE,
      'Uncertain',
      'Same link as another event',
      `Import no. ${String(origin.sequenceNumber)}`,
      'Source 1: Inconsistent',
    ]);
    expect(within(before).getByRole('link', { name: 'another event' })).toHaveAttribute(
      'href',
      `/events/${String(other.id)}`,
    );

    unmount();
    await expect(deletion(other.id, other.rowVersion, form('duplicate'))).rejects.toStrictEqual(
      new harness.Redirected(`/players/${player.id}`),
    );
    const { container: after } = await shown(event.id);

    expect(within(after).queryAllByRole('link')).toStrictEqual([]);
    expect(
      within(after)
        .getAllByRole('term')
        .map((term) => term.firstChild?.textContent),
    ).toStrictEqual([
      'Research confidence',
      'Not verified',
      'Precedence',
      'Origin import',
      'Spot check',
    ]);
  });

  it('[DSN-26] [IHM-67] renders nothing for a calendar-derived or a detected event', async () => {
    const db = await servedDatabase();
    const calendar = await birthdayOnNextGameDay(db);
    await insertEventType(db);
    const detected = await insertDetectedEvent(db, { playerId: calendar.player.id });

    for (const id of [calendar.event.id, detected.id]) {
      const { container, unmount } = await shown(id);

      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('[CL-DSN-05] renders nothing for an identifier that names no event, and leaves the answer to the event block', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);

    for (const id of [String(event.id + 1), 'storm', '0', '2147483648']) {
      const { container, unmount } = await shown(id);

      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('renders nothing when the database is not configured', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    const { container } = await shown(1);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('deleteHistoricalEvent', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SEN-16] starts the recalculation that the deletion recorded once its transaction has committed', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);
    steps.length = 0;

    await expect(deletion(event.id, event.rowVersion, form('duplicate'))).rejects.toBeInstanceOf(
      harness.Redirected,
    );

    expect(steps).toStrictEqual(['committed', 'run requested']);
    expect(
      vi.mocked(requestRun).mock.calls.map(([database, tasks, task]) => ({
        served: database === db,
        tasks,
        task,
      })),
    ).toStrictEqual([{ served: true, tasks: registry(), task: 'recalculation' }]);
  });

  it('[CA-IMP-20] [IMP-33] deletes the event for the chosen reason, with the precision of Other, then leads to the player page', async () => {
    const db = await servedDatabase();
    const { player, event } = await historicalEvent(db);

    await expect(
      deletion(event.id, event.rowVersion, form('other', ' Reported twice by one outlet ')),
    ).rejects.toStrictEqual(new harness.Redirected(`/players/${player.id}`));

    expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/events/${String(event.id)}`);
    await expect(getEvent(db, event.id)).resolves.toBeNull();
    expect(
      await db
        .select({ reason: tallyExits.deletionReason, detail: tallyExits.deletionDetail })
        .from(tallyExits)
        .where(eq(tallyExits.playerId, player.id)),
    ).toStrictEqual([{ reason: 'other', detail: 'Reported twice by one outlet' }]);
  });

  it('[TRV-58] [IHM-10] sends a device without a session to the login page and deletes nothing', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);
    const login = `/log-in?next=%2Fevents%2F${String(event.id)}`;
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: login, ended: null },
    });

    await expect(deletion(event.id, event.rowVersion, form('duplicate'))).rejects.toStrictEqual(
      new harness.Redirected(login),
    );
    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(getEvent(db, event.id)).resolves.not.toBeNull();
  });

  it('[IMP-33] says that the server cannot delete now when the session or the database cannot be read', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);
    const unavailable = {
      status: 'failed',
      message: 'The event cannot be deleted right now: try again in a few minutes.',
      fieldErrors: {},
    };
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(deletion(event.id, event.rowVersion, form('duplicate'))).resolves.toStrictEqual(
      unavailable,
    );

    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(deletion(event.id, event.rowVersion, form('duplicate'))).resolves.toStrictEqual(
      unavailable,
    );
    await expect(getEvent(db, event.id)).resolves.not.toBeNull();
  });

  it('[CA-IMP-20] [IMP-33] refuses a deletion without a reason of the closed list, on the reason field', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);
    const message = 'Choose a reason for the deletion from the list.';
    const refused = { status: 'failed', message, fieldErrors: { reason: [message] } };

    await expect(deletion(event.id, event.rowVersion, new FormData())).resolves.toStrictEqual(
      refused,
    );
    await expect(
      deletion(event.id, event.rowVersion, form('the game went badly')),
    ).resolves.toStrictEqual(refused);
    await expect(getEvent(db, event.id)).resolves.not.toBeNull();
  });

  it('[CA-IMP-20] [IMP-33] [DSN-20] [DSN-21] refuses Other without a precision, or with one that breaks the wording rules, on the precision field', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);
    const missing = 'Write a short precision: the reason Other requires one.';
    const quoted = 'The precision contains a quotation mark ("): remove it.';
    const tooLong = 'The precision has 201 characters, more than the maximum of 200: shorten it.';

    await expect(deletion(event.id, event.rowVersion, form('other', '  '))).resolves.toStrictEqual({
      status: 'failed',
      message: missing,
      fieldErrors: { detail: [missing] },
    });
    await expect(
      deletion(event.id, event.rowVersion, form('other', 'He said "enough"')),
    ).resolves.toStrictEqual({
      status: 'failed',
      message: quoted,
      fieldErrors: { detail: [quoted] },
    });
    // One character over the maximum of `events.maxDescriptionLength`, 200 by default.
    const long = 'The player stopped answering the press. '.repeat(5).trim().padEnd(201, '.');

    await expect(deletion(event.id, event.rowVersion, form('other', long))).resolves.toStrictEqual({
      status: 'failed',
      message: tooLong,
      fieldErrors: { detail: [tooLong] },
    });
    // As long, and opening with a quotation mark: both rules broken, in the order of their check.
    const quotedAndLong = form('other', `"${long.slice(1)}`);

    await expect(deletion(event.id, event.rowVersion, quotedAndLong)).resolves.toStrictEqual({
      status: 'failed',
      message: `${tooLong} ${quoted}`,
      fieldErrors: { detail: [tooLong, quoted] },
    });
    await expect(getEvent(db, event.id)).resolves.not.toBeNull();
  });

  it('[IMP-33] refuses an event that no longer exists, or that the form never named', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);
    const gone = {
      status: 'failed',
      message:
        "This event no longer exists: it was deleted or withdrawn elsewhere. Open the player's page to see his events.",
      fieldErrors: {},
    };

    await expect(deletion(999, 1, form('duplicate'))).resolves.toStrictEqual(gone);
    await expect(deletion(0, 1, form('duplicate'))).resolves.toStrictEqual(gone);
    expect(requireSession).toHaveBeenCalledOnce();

    // Gone between the refusal of a stale version and the read of the event as it now stands.
    vi.mocked(getEvent).mockResolvedValueOnce(null);

    await expect(
      deletion(event.id, event.rowVersion + 1, form('duplicate')),
    ).resolves.toStrictEqual(gone);
    expect(requestRun).toHaveBeenCalledTimes(0);
  });

  it('[IMP-33] refuses a calendar-derived event, which only a withdrawal removes, at any version', async () => {
    const db = await servedDatabase();
    const { event } = await birthdayOnNextGameDay(db);
    const refused = {
      status: 'failed',
      message:
        'Only an event that an import brought can be deleted here: open the event page again to see what it offers.',
      fieldErrors: {},
    };

    await expect(deletion(event.id, event.rowVersion, form('duplicate'))).resolves.toStrictEqual(
      refused,
    );
    await expect(
      deletion(event.id, event.rowVersion + 1, form('duplicate')),
    ).resolves.toStrictEqual(refused);
    await expect(getEvent(db, event.id)).resolves.not.toBeNull();
  });

  it('[CL-IHM-18] refuses a version the page no longer shows, with the event as it now stands', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);
    await db
      .update(events)
      .set({ researchConfidence: 'low', rowVersion: event.rowVersion + 1 })
      .where(eq(events.id, event.id));

    await expect(deletion(event.id, event.rowVersion, form('duplicate'))).resolves.toStrictEqual({
      status: 'changed_elsewhere',
      message:
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      current: {
        version: event.rowVersion + 1,
        facts: [
          ['Description', event.description],
          ['Research confidence', 'Low'],
          ['Precedence', 'Uncertain'],
        ],
      },
    });
    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(getEvent(db, event.id)).resolves.not.toBeNull();
  });

  it.each([
    { ok: true, deferred: true },
    { ok: false, error: { kind: 'inactive_task' } },
  ] as const)(
    '[CL-SEN-16] leads to the player page whatever the run request answers',
    async (run) => {
      const db = await servedDatabase();
      const { player, event } = await historicalEvent(db);
      vi.mocked(requestRun).mockResolvedValue(run);

      await expect(deletion(event.id, event.rowVersion, form('duplicate'))).rejects.toStrictEqual(
        new harness.Redirected(`/players/${player.id}`),
      );
      await expect(getEvent(db, event.id)).resolves.toBeNull();
    },
  );
});
