import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, eventCorrections, eventSources, parameterOverrides } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { EventBlock } from './event-block';

import type { Database, DatabaseResult, events, getDb } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
const PLAYER = 'Ansel Varga';
// 18:30 UTC on 20 November 2024: 19:30 in Paris, 13:30 in New York.
const TIMED_REFERENCE = new Date(Date.UTC(2024, 10, 20, 18, 30));
const NEW_YORK_OFFSET_MINUTES = -300;
// Two corrections of a historical event, at 10:00 and 11:15 Paris time on 21 November 2024.
const FIRST_CORRECTION = new Date(Date.UTC(2024, 10, 21, 9));
const SECOND_CORRECTION = new Date(Date.UTC(2024, 10, 21, 10, 15));
// The facts that every event of the first invented player opens with, and the ones that close a
// block whose event is in no case and was never corrected.
const IDENTITY_FACTS = [
  ['Player', PLAYER],
  ['Type', 'Media storm'],
  ['Sheet version', '1'],
] as const;
const NO_CASE_NO_CORRECTION = [
  ['Case', 'Not in a case yet'],
  ['Correction history', 'Never corrected'],
] as const;

/** A database of the test's own, which the block reaches through `getDb()`. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** A historical media storm of the first invented player, its columns as `overrides` give them. */
async function historicalEvent(db: Database, overrides: Partial<typeof events.$inferInsert> = {}) {
  const player = await insertPlayer(db);
  await insertEventType(db);
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  const event = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: { injuryReturn: 'yes', injuryReturnOrigin: 'research', ...overrides },
  });
  return { player, event };
}

/** The block of the event `eventId`, rendered. */
async function shown(eventId: number | string) {
  return render(await EventBlock({ eventId: String(eventId) }));
}

/** The block's terms or values, in their order, those of its sources left out. */
function outsideSources(role: 'term' | 'definition'): readonly HTMLElement[] {
  return screen.getAllByRole(role).filter((element) => element.closest('li') === null);
}

/** The block's facts, each its label and its value as read, in their order, those of its sources left out. */
function factsShown(): readonly (readonly [string, string])[] {
  const values = outsideSources('definition');
  return outsideSources('term').map((term, index) => [
    term.firstChild?.textContent ?? '',
    values[index]?.textContent ?? '',
  ]);
}

/** The labels of the block's facts, in their order. */
function factLabels(): readonly string[] {
  return factsShown().map(([label]) => label);
}

/** The value of the fact `label`, outside the sources. */
function fact(label: string): HTMLElement {
  const index = factLabels().indexOf(label);
  const value = outsideSources('definition')[index];
  if (value === undefined) {
    throw new Error(`The block shows no fact ${label}.`);
  }
  return value;
}

/** The entries of the correction history, as read. */
function historyEntries(): readonly (string | null)[] {
  return within(fact('Correction history'))
    .getAllByRole('listitem')
    .map((entry) => entry.textContent);
}

/** Every link of the block, its text and its target, in their order. */
function linksShown(): readonly (readonly [string | null, string | null])[] {
  return screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);
}

/**
 * Everything the block writes outside its list of facts, as read: its actions. A field that the
 * block shows in a paragraph, a notice or any other element beside the list is found here.
 */
function textOutsideFacts(container: HTMLElement): string {
  const copy = container.cloneNode(true);
  if (!(copy instanceof Element)) {
    throw new TypeError('The block was not copied.');
  }
  for (const list of copy.querySelectorAll('dl')) {
    list.remove();
  }
  return copy.textContent;
}

/** The events rows' writes of a test, its sources and corrections. */
const insertSources = (db: Database, values: (typeof eventSources.$inferInsert)[]) =>
  db.insert(eventSources).values(values);
const insertCorrections = (db: Database, values: (typeof eventCorrections.$inferInsert)[]) =>
  db.insert(eventCorrections).values(values);

describe('EventBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-67] [CA-VUE-04] shows a historical event: its one player, type, sheet version, date, description, sources, context, case and corrections', async () => {
    const db = await servedDatabase();
    const { player, event } = await historicalEvent(db);
    await insertSources(db, [
      {
        playerEventId: event.id,
        position: 1,
        url: 'https://news.example.com/herons/storm',
        cleanedUrl: 'https://news.example.com/herons/storm',
        outlet: 'Harbor Daily',
        title: 'Herons guard in every headline',
        publicationDateOn: '2024-11-20',
      },
      {
        playerEventId: event.id,
        position: 2,
        url: 'https://wire.example.org/a/1',
        cleanedUrl: 'https://wire.example.org/a/1',
        publicationDateOn: '2024-11-20',
        publicationAt: new Date(Date.UTC(2024, 10, 20, 20, 5)),
        publicationOffsetMinutes: 0,
      },
    ]);
    await insertCorrections(db, [
      { playerEventId: event.id, correctedAt: SECOND_CORRECTION, field: 'description' },
      { playerEventId: event.id, correctedAt: FIRST_CORRECTION, field: 'reference_date' },
    ]);

    await shown(event.id);

    const id = String(event.id);
    expect(factsShown()).toStrictEqual([
      ['Player', PLAYER],
      ['Type', 'Media storm'],
      ['Sheet version', '1'],
      ['Origin', 'Historical'],
      ['Reference date', 'Wednesday 20 November 2024'],
      ['Precision', 'Approximate'],
      ['Description', 'Every outlet covered the player on the same day.'],
      [
        'Sources',
        'Linkhttps://news.example.com/herons/stormOutletHarbor DailyTitleHerons guard in every headlinePublishedWed 20 Nov 2024' +
          'Linkhttps://wire.example.org/a/1PublishedWed 20 Nov 2024, 21:05',
      ],
      ['Return from injury', 'Yes (origin: Research)'],
      ['Game stakes', 'Unknown'],
      ['Case', 'Not in a case yet'],
      [
        'Correction history',
        'Thu 21 Nov 2024, 10:00 — Reference dateThu 21 Nov 2024, 11:15 — Description',
      ],
    ]);
    expect(linksShown()).toStrictEqual([
      [PLAYER, `/players/${player.id}`],
      ['Media storm', '/types/media-storm'],
      ['https://news.example.com/herons/storm', 'https://news.example.com/herons/storm'],
      ['https://wire.example.org/a/1', 'https://wire.example.org/a/1'],
      ['Correct the event', `/events/${id}/edit`],
      ['Withdraw and erase this event', `/events/${id}/withdraw`],
    ]);
    expect(historyEntries()).toStrictEqual([
      'Thu 21 Nov 2024, 10:00 — Reference date',
      'Thu 21 Nov 2024, 11:15 — Description',
    ]);
  });

  it('[IHM-67] [CL-DSN-15] [CA-VUE-04] lists the corrections of the event alone, never those of another event', async () => {
    const db = await servedDatabase();
    const { player, event } = await historicalEvent(db);
    const other = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: event.originImportId ?? 0,
      overrides: { referenceDateOn: '2024-12-05' },
    });
    await insertCorrections(db, [
      { playerEventId: event.id, correctedAt: FIRST_CORRECTION, field: 'description' },
      { playerEventId: other.id, correctedAt: SECOND_CORRECTION, field: 'sources' },
    ]);

    await shown(event.id);

    expect(historyEntries()).toStrictEqual(['Thu 21 Nov 2024, 10:00 — Description']);
  });

  it('[IHM-67] [TAX-23] [CL-TAX-08] names the sheet of another type that the event was qualified under, beside its version', async () => {
    const db = await servedDatabase();
    await insertCalendarType(db);
    const { event } = await historicalEvent(db, {
      sheetEventTypeId: BIRTHDAY,
      sheetVersionNumber: 1,
    });

    await shown(event.id);

    expect(fact('Type')).toHaveTextContent(/^Media storm$/u);
    expect(fact('Sheet version')).toHaveTextContent(/^1, sheet of Player's birthday$/u);
  });

  it('[IHM-67] [CL-IHM-04] dates a timed reference date in full in the owner’s zone, named, as exact', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db, {
      referenceAt: TIMED_REFERENCE,
      referenceOffsetMinutes: NEW_YORK_OFFSET_MINUTES,
      referenceDatePrecision: 'exact',
    });
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });

    await shown(event.id);

    expect(fact('Reference date')).toHaveTextContent(
      'Wednesday 20 November 2024, 13:30 New York time',
    );
    expect(fact('Precision')).toHaveTextContent('Exact');
  });

  it('[CA-DSN-03] [DSN-07] reads a return from injury as yes with its origin, and nothing about the injury, nor the unverified note, confidence or precedence of a historical event', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db, {
      gameStakes: 'high',
      gameStakesOrigin: 'user',
      unverifiedNote: 'ZZNOTE torn ligament',
      researchConfidence: 'low',
      precedence: 'to_verify',
    });

    const { container } = await shown(event.id);

    expect(factsShown()).toStrictEqual([
      ...IDENTITY_FACTS,
      ['Origin', 'Historical'],
      ['Reference date', 'Wednesday 20 November 2024'],
      ['Precision', 'Approximate'],
      ['Description', 'Every outlet covered the player on the same day.'],
      ['Return from injury', 'Yes (origin: Research)'],
      ['Game stakes', 'High (origin: You)'],
      ...NO_CASE_NO_CORRECTION,
    ]);
    expect(textOutsideFacts(container)).toBe('Correct the eventWithdraw and erase this event');
    expect([fact('Return from injury').textContent, fact('Game stakes').textContent]).toStrictEqual(
      ['Yes (origin: Research)', 'High (origin: You)'],
    );
    expect(screen.queryByText(/injur/iu, { ignore: 'dt, dt *' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('ZZNOTE');
  });

  it('[CA-DSN-03] [DSN-07] shows nothing of the dismissal or the detection confidence of a dismissed detected event', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);
    await insertEventType(db);
    const event = await insertDetectedEvent(db, {
      playerId: player.id,
      overrides: {
        detectedStatus: 'dismissed',
        dismissalReason: 'other',
        dismissalComment: 'ZZCOMMENT knee surgery',
        dismissedAt: new Date(AT),
        detectionConfidence: 87,
      },
    });

    const { container } = await shown(event.id);

    expect(factsShown()).toStrictEqual([
      ...IDENTITY_FACTS,
      ['Origin', 'Detected'],
      ['Reference date', 'Thursday 26 November 2026, 10:00 Paris time'],
      ['Precision', 'Exact'],
      ['Description', 'Every outlet covered the player on the same day.'],
      ['Return from injury', 'Unknown'],
      ['Game stakes', 'Unknown'],
      ...NO_CASE_NO_CORRECTION,
    ]);
    expect(textOutsideFacts(container)).toBe('Withdraw and erase this event');
    expect(screen.queryByText(/injur/iu, { ignore: 'dt, dt *' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('ZZCOMMENT');
    expect(document.body).not.toHaveTextContent('87');
  });

  it('[IHM-15] renders the first label of a defined term as the glossary term that opens its definition', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);

    await shown(event.id);

    const button = screen.getByRole('button', { name: 'Player' });
    const opened = screen.getByText('An NBA player you put on the follow list.', { exact: true });
    expect(button).toHaveAttribute('popovertarget', opened.id);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const db = await servedDatabase();
    const { event } = await historicalEvent(db);

    const { container } = await shown(event.id);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});

describe('EventBlock of a detected event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-67] [CA-VUE-04] [CL-DSN-15] shows a detected event with the values its structured corrections kept, offering only its withdrawal', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);
    await insertEventType(db);
    await insertCalendarType(db);
    const event = await insertDetectedEvent(db, {
      playerId: player.id,
      overrides: { referenceAt: TIMED_REFERENCE, referenceDatePrecision: 'approximate' },
    });
    const at = FIRST_CORRECTION;
    await insertCorrections(db, [
      {
        playerEventId: event.id,
        correctedAt: at,
        field: 'event_type',
        beforeValue: BIRTHDAY,
        afterValue: 'media-storm',
      },
      {
        playerEventId: event.id,
        correctedAt: at,
        field: 'player',
        beforeValue: player.id,
        afterValue: player.id,
      },
      {
        playerEventId: event.id,
        correctedAt: at,
        field: 'reference_date',
        beforeValue: '2024-11-21T18:30:00.000Z exact earliest_source',
        afterValue: '2024-11-20T18:30:00.000Z approximate earliest_source',
      },
      {
        playerEventId: event.id,
        correctedAt: at,
        field: 'game_stakes',
        beforeValue: 'normal',
        afterValue: 'high',
      },
      { playerEventId: event.id, correctedAt: at, field: 'article_detached' },
    ]);

    await shown(event.id);

    const id = String(event.id);
    expect(factsShown()).toStrictEqual([
      ['Player', PLAYER],
      ['Type', 'Media storm'],
      ['Sheet version', '1'],
      ['Origin', 'Detected'],
      ['Reference date', 'Wednesday 20 November 2024, 19:30 Paris time'],
      ['Precision', 'Approximate'],
      ['Description', 'Every outlet covered the player on the same day.'],
      ['Return from injury', 'Unknown'],
      ['Game stakes', 'Unknown'],
      ['Case', 'Not in a case yet'],
      ['Correction history', historyEntries().join('')],
    ]);
    expect(linksShown()).toStrictEqual([
      [PLAYER, `/players/${player.id}`],
      ['Media storm', '/types/media-storm'],
      ['Withdraw and erase this event', `/events/${id}/withdraw`],
    ]);
    expect(historyEntries()).toStrictEqual([
      "Thu 21 Nov 2024, 10:00 — Type, from Player's birthday to Media storm",
      `Thu 21 Nov 2024, 10:00 — Player, from ${PLAYER} to ${PLAYER}`,
      'Thu 21 Nov 2024, 10:00 — Reference date, from Thu 21 Nov 2024, 19:30 (Exact) to Wed 20 Nov 2024, 19:30 (Approximate)',
      'Thu 21 Nov 2024, 10:00 — Game stakes, from Normal to High',
      'Thu 21 Nov 2024, 10:00 — Article detached',
    ]);
  });
});

describe(
  'EventBlock of an identifier that matches no event',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it.each(['12', 'twelve', '0', '012', '2147483648', '1.5'])(
      '[CL-DSN-05] [CL-IHM-19] shows the generic page for %s',
      async (eventId) => {
        await servedDatabase();

        await expect(EventBlock({ eventId })).rejects.toHaveProperty('digest', NOT_FOUND);
      },
    );

    it('says the event cannot be read while the database cannot be reached', async () => {
      const unreachable: DatabaseResult = { ok: false, error: { kind: 'database-not-configured' } };
      harness.getDb.mockResolvedValue(unreachable);

      await shown(12);

      expect(
        screen.getByText('The app cannot read this event right now: try again in a few minutes.'),
      ).toBeVisible();
    });
  },
);
