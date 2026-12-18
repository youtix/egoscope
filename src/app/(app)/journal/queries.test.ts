import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { record } from '@/lib/journal';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { itemsOf, readJournalScreen } from './queries';
import { cursorParam } from './schema';

import type { JournalListScreen, JournalScreen } from './queries';
import type { Database } from '@/lib/db';
import type { JournalEntryInput, JournalEntryView } from '@/lib/journal';

const MINUTE_MS = 60_000;
// The default of display.listPageSize, the entries of a page (IHM-18).
const PAGE_SIZE = 50;
// 20 November 2026 at 09:00 UTC, when the first of a run of refused logins came.
const MORNING = Date.UTC(2026, 10, 20, 9);
// Around the owner's 18 November 2026 in Paris, one hour ahead of UTC: its last minute
// before, its first, its last and the first of the next day.
const LAST_OF_17TH = toEpochMs(Date.UTC(2026, 10, 17, 22, 59));
const FIRST_OF_18TH = toEpochMs(Date.UTC(2026, 10, 17, 23));
const LAST_OF_18TH = toEpochMs(Date.UTC(2026, 10, 18, 22, 59));
const FIRST_OF_19TH = toEpochMs(Date.UTC(2026, 10, 18, 23));

/** A database of its own, closed when the test ends, holding `entries`. */
async function journalWith(entries: readonly JournalEntryInput[]): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  await database.db.transaction(async (tx) => {
    for (const entry of entries) {
      await record(tx, entry);
    }
  });
  return database.db;
}

/** The list that `screen` is; a test that expects one fails on anything else. */
function asList(screen: JournalScreen): JournalListScreen {
  if (screen.kind !== 'list') {
    throw new Error(`Expected the list, got ${screen.kind}.`);
  }
  return screen;
}

/** The instants of the entries of a list, in its order. */
const instantsOf = (screen: JournalScreen): readonly number[] =>
  asList(screen).items.flatMap((item) =>
    item.kind === 'entry' ? item.entry.occurredAt : item.runs.map((run) => run.occurredAt),
  );

/** The technical details of the entries of a list. */
const detailsOf = (screen: JournalScreen): readonly unknown[] =>
  asList(screen).items.map((item) => item.kind === 'entry' && item.entry.technicalDetails);

/** An entry as a page gives it, of the pass `passId`. */
function view(id: number, passId: string | null): JournalEntryView {
  return {
    id,
    occurredAt: toEpochMs(MORNING + id * MINUTE_MS),
    category: 'task_pass',
    level: 'info',
    messageKey: 'task_run_succeeded',
    text: `Run ${String(id)}`,
    objectRef: { kind: 'taskRun', id },
    passId,
    importRequestId: null,
    technicalDetails: null,
  };
}

describe('the activity journal screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-38] lists the entries newest first in pages of display.listPageSize, the next page after the cursor of the last', async () => {
    const db = await journalWith(
      Array.from({ length: PAGE_SIZE + 1 }, (_, minute) => ({
        messageKey: 'login_refused',
        occurredAt: toEpochMs(MORNING + minute * MINUTE_MS),
      })),
    );

    const first = asList(await readJournalScreen(db, {}, 1));
    const next = first.next ?? { occurredAt: toEpochMs(0), id: 0 };
    const second = asList(await readJournalScreen(db, { after: cursorParam(next) }, 1));

    expect([first.shownCount, instantsOf(first)[0], instantsOf(first).at(-1)]).toStrictEqual([
      PAGE_SIZE,
      MORNING + PAGE_SIZE * MINUTE_MS,
      MORNING + MINUTE_MS,
    ]);
    expect(first.next).toStrictEqual({ occurredAt: MORNING + MINUTE_MS, id: 2 });
    expect([instantsOf(second), second.next, second.zone]).toStrictEqual([
      [MORNING],
      null,
      'Europe/Paris',
    ]);
  });

  it("[IHM-38] filters by category and by the owner's days of the period, both included, in display.timeZone", async () => {
    const db = await journalWith([
      { messageKey: 'login_refused', occurredAt: LAST_OF_17TH },
      { messageKey: 'trigger_refused', occurredAt: FIRST_OF_18TH },
      { messageKey: 'login_refused', occurredAt: LAST_OF_18TH },
      { messageKey: 'login_refused', occurredAt: FIRST_OF_19TH },
    ]);
    const the18th = { from: '2026-11-18', to: '2026-11-18' };

    const day = await readJournalScreen(db, the18th, 1);
    const refusedLogins = await readJournalScreen(db, { ...the18th, category: 'login_refused' }, 1);
    const fromThe18th = await readJournalScreen(db, { from: '2026-11-18' }, 1);

    expect(instantsOf(day)).toStrictEqual([LAST_OF_18TH, FIRST_OF_18TH]);
    expect(instantsOf(refusedLogins)).toStrictEqual([LAST_OF_18TH]);
    expect(instantsOf(fromThe18th)).toStrictEqual([FIRST_OF_19TH, LAST_OF_18TH, FIRST_OF_18TH]);
  });

  it('[IHM-38] [TEL-34] refuses the Telegram category outside Lot 2 and lists every entry then, and filters by it in Lot 2', async () => {
    const db = await journalWith([
      { messageKey: 'login_refused', occurredAt: FIRST_OF_18TH },
      {
        messageKey: 'telegram_message_sent',
        notificationMessageId: 8,
        params: { category: 'alerts' },
        occurredAt: LAST_OF_18TH,
      },
    ]);

    const lot1 = asList(await readJournalScreen(db, { category: 'telegram_message' }, 1));
    const lot2 = asList(await readJournalScreen(db, { category: 'telegram_message' }, 2));

    expect([lot1.address.errors, instantsOf(lot1)]).toStrictEqual([
      { category: 'This category is not in the list: choose one in the field.' },
      [LAST_OF_18TH, FIRST_OF_18TH],
    ]);
    expect(lot1.categories).not.toContain('telegram_message');
    expect([lot2.address.errors, instantsOf(lot2)]).toStrictEqual([{}, [LAST_OF_18TH]]);
  });

  it('[TRV-44] gives the technical details only when their mark is ticked', async () => {
    const details = { service: 'stats_source', httpStatus: 503 } as const;
    const db = await journalWith([
      {
        messageKey: 'service_call_failed',
        params: { service: 'stats_source' },
        occurredAt: FIRST_OF_18TH,
        technicalDetails: details,
      },
    ]);

    expect(detailsOf(await readJournalScreen(db, {}, 1))).toStrictEqual([null]);
    expect(detailsOf(await readJournalScreen(db, { details: 'on' }, 1))).toStrictEqual([details]);
  });

  it('[IHM-51] [CL-IHM-19] opens the entry that the address names, its details when asked, and answers not found for an identifier that names no entry', async () => {
    const db = await journalWith([
      {
        messageKey: 'service_call_failed',
        params: { service: 'stats_source' },
        occurredAt: FIRST_OF_18TH,
        technicalDetails: { httpStatus: 503 },
      },
    ]);

    const shown = await readJournalScreen(db, { entry: '1' }, 1);
    const withDetails = await readJournalScreen(db, { entry: '1', details: 'on' }, 1);

    expect(shown).toMatchObject({
      kind: 'entry',
      zone: 'Europe/Paris',
      details: false,
      entry: { id: 1, technicalDetails: null },
    });
    expect(withDetails).toMatchObject({
      details: true,
      entry: { technicalDetails: { httpStatus: 503 } },
    });
    for (const entry of ['2', 'abc', '0', ['1', '1']]) {
      await expect(readJournalScreen(db, { entry }, 1)).rejects.toMatchObject({
        digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
      });
    }
  });

  it('[TRV-26] shows the runs of one pass together, at the place of its newest run and in the order they ran, and every other entry on its own', () => {
    const items = itemsOf([
      view(5, 'pass-a'),
      view(4, null),
      view(3, 'pass-b'),
      view(2, 'pass-a'),
      view(1, 'pass-a'),
    ]);

    expect(
      items.map((item) =>
        item.kind === 'entry' ? item.entry.id : [item.passId, item.runs.map((run) => run.id)],
      ),
    ).toStrictEqual([['pass-a', [1, 2, 5]], 4, ['pass-b', [3]]]);
  });
});
