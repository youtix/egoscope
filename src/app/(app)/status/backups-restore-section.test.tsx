import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { restoreSummary } from '@/lib/backups';
import {
  createTestDatabase,
  events,
  restoreReportEvents,
  restoreReports,
  serveTestDatabase,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { RestoreSection } from './backups-restore-section';

import type { Database } from '@/lib/db';

// The summary stays the real one: a test only times a withdrawal against its read.
vi.mock(import('@/lib/backups'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, restoreSummary: vi.fn(original.restoreSummary) };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Wednesday 25 November 2026, 05:00 in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
// Sunday 22 November 2026, 05:00 in New York: the horizon of eight weeks before it starts on
// Sunday 27 September 2026, 06:00 there.
const RESTORED_AT = new Date(Date.UTC(2026, 10, 22, 10));
// Monday 31 August 2026, 23:00 in New York, already the 1st of September in Paris.
const FILE_AT = new Date(Date.UTC(2026, 8, 1, 3));
const FILE_DATE = 'Mon 31 Aug 2026, 23:00';

// The rows of some tables that the restore loaded, by the name of each table.
const TABLE_COUNTS = Object.fromEntries([
  ['followed_players', 41],
  ['events', 1234],
  ['cases', 987],
  ['imports', 56],
  ['games', 7],
]);

const CHANGES_LOST = `Changes made after ${FILE_DATE} — imports, corrections, dismissals, requalifications, settings — are lost.`;
const LEDGER_LOST = `The withdrawal ledger could not be carried over: events withdrawn after ${FILE_DATE} may be back and must be withdrawn again.`;
const BEYOND_HORIZON = `This file is older than the fingerprint horizon: events withdrawn between ${FILE_DATE} and Sun 27 Sep 2026, 06:00 may be back.`;
const EVENTS_TO_CHECK =
  'Events to check: several events, or none on the day but some close to it, match a withdrawal.';
const CHECK_FAILED = 'Failed: the restore is kept, but its data does not match the file.';

/** The report of a consistent restore of a backup that calls for no warning but the lost changes, unless told otherwise. */
const report = (
  overrides: Partial<typeof restoreReports.$inferInsert> = {},
): typeof restoreReports.$inferInsert => ({
  restoredAt: RESTORED_AT,
  backupCreatedAt: FILE_AT,
  sourceKind: 'backup',
  tableCounts: TABLE_COUNTS,
  playersDeletedAgain: 2,
  eventsWithdrawnAgain: 3,
  ledgerCarriedOver: true,
  olderThanHorizon: false,
  consistencyCheckPassed: true,
  ...overrides,
});

/** The facts of the section, in order: each term, without the definition it opens, with the text of its value. */
function facts(): readonly (readonly [string | null, string | null])[] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [
      term.firstChild?.textContent ?? null,
      values[index]?.textContent ?? null,
    ]);
}

/** The warnings of the section, in order, by their whole text. */
const warnings = (): readonly (string | null)[] =>
  screen.getAllByRole('status').map((notice) => notice.textContent);

/** The links of the section, in order: the name and the address of each. */
const links = (): readonly (readonly [string | null, string | null])[] =>
  screen.queryAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);

/** Shows the section, and gives the element that holds it. */
async function show(): Promise<HTMLElement> {
  return render(await RestoreSection()).container;
}

/** The identifiers of the accessibility rules that the section breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('RestoreSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Records `values` as the last restore, with two events to check, whose identifiers it gives, in their order. */
  async function reportWithEvents(
    values: typeof restoreReports.$inferInsert,
  ): Promise<readonly [first: number, second: number]> {
    await insertEventType(db);
    const playerId = leaguePlayerId('p01');
    await insertPlayer(db, { overrides: { displayName: 'Marlo Vance' } });
    // 17 November 2026, 21:30 in New York, already the 18th in Paris.
    const referenceAt = new Date(Date.UTC(2026, 10, 18, 2, 30));
    const first = await insertDetectedEvent(db, { playerId, overrides: { referenceAt } });
    const second = await insertDetectedEvent(db, {
      playerId,
      overrides: { referenceDatePrecision: 'none' },
    });
    const created = await db
      .insert(restoreReports)
      .values(values)
      .returning({ id: restoreReports.id });
    await db
      .insert(restoreReportEvents)
      .values(
        created.flatMap(({ id }) =>
          [second.id, first.id].map((playerEventId) => ({ restoreReportId: id, playerEventId })),
        ),
      );
    return [first.id, second.id];
  }

  it('[TRV-53] [CA-TRV-16] [CL-TRV-06] [DSN-29] shows the last restore: its instant, its file, each count, the deletions and withdrawals applied again as numbers alone, and its consistency', async () => {
    await db
      .insert(restoreReports)
      .values([report({ restoredAt: new Date(FILE_AT), playersDeletedAgain: 9 }), report()]);

    await show();

    expect(screen.getByRole('heading', { level: 2, name: 'Last restore' })).toBeVisible();
    expect(facts()).toStrictEqual([
      ['Restored', 'Sun 22 Nov 2026, 05:003 days ago'],
      ['File restored', `Backup of ${FILE_DATE}`],
      ['Players', '41'],
      ['Events', '1,234'],
      ['Cases', '987'],
      ['Research results', '56'],
      ['Players deleted again', '2'],
      ['Events withdrawn again', '3'],
      ['Consistency check', 'Passed'],
    ]);
    expect(warnings()).toStrictEqual([CHANGES_LOST]);
    expect(links()).toStrictEqual([]);
    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[TRV-53] names a full export as the file restored', async () => {
    await db.insert(restoreReports).values(report({ sourceKind: 'full_export' }));

    await show();

    expect(facts()[1]).toStrictEqual(['File restored', `Full export of ${FILE_DATE}`]);
  });

  it('[IHM-15] opens the definition of a research result from its count', async () => {
    await db.insert(restoreReports).values(report());

    await show();

    const term = screen.getByRole('button', { name: 'Research results' });
    expect(term).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('researchResult').text).id,
    );
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of the followed players from their count, and writes it plain once the refetch form above labels the term first', async () => {
    await db.insert(restoreReports).values(report());

    const view = render(await RestoreSection());
    expect(screen.getByRole('button', { name: 'Players' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('followedPlayer').text).id,
    );
    view.unmount();

    await insertPlayer(db);
    await show();
    expect(screen.queryByRole('button', { name: 'Players' })).not.toBeInTheDocument();
    expect(screen.queryByText(definition('followedPlayer').text)).not.toBeInTheDocument();
    expect(facts()[2]).toStrictEqual(['Players', '41']);
  });

  it.each([
    ['the ledger was not carried over', { ledgerCarriedOver: false }, LEDGER_LOST],
    ['the file is older than the horizon', { olderThanHorizon: true }, BEYOND_HORIZON],
  ])('[CL-TRV-06] warns, beside the lost changes, when %s', async (_case, overrides, warning) => {
    await db.insert(restoreReports).values(report(overrides));

    await show();

    expect(warnings()).toStrictEqual([CHANGES_LOST, warning]);
  });

  it('[TRV-53] [CL-TRV-06] says as a warning that the consistency check failed, the restore kept', async () => {
    await db.insert(restoreReports).values(report({ consistencyCheckPassed: false }));

    await show();

    expect(warnings()).toStrictEqual([CHECK_FAILED, CHANGES_LOST]);
    expect(facts().at(-1)).toStrictEqual(['Consistency check', CHECK_FAILED]);
  });

  it('[CL-TRV-06] gives the four warnings together, then links each event to check by its name', async () => {
    const [first, second] = await reportWithEvents(
      report({ ledgerCarriedOver: false, olderThanHorizon: true }),
    );

    await show();

    expect(warnings()).toStrictEqual([CHANGES_LOST, LEDGER_LOST, BEYOND_HORIZON, EVENTS_TO_CHECK]);
    expect(links()).toStrictEqual([
      ['the Media storm event of Marlo Vance on Tue 17 Nov 2026', `/events/${String(first)}`],
      ['the undated Media storm event of Marlo Vance', `/events/${String(second)}`],
    ]);
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[TRV-64] [DSN-29] shows nothing else: no name of a file, no value of the configuration, no player deleted again nor event withdrawn again', async () => {
    await reportWithEvents(
      report({ ledgerCarriedOver: false, olderThanHorizon: true, consistencyCheckPassed: false }),
    );

    const section = await show();

    const shown = section.textContent;
    expect(shown).toBe(
      [
        'Last restore',
        'RestoredSun 22 Nov 2026, 05:003 days ago',
        `File restoredBackup of ${FILE_DATE}`,
        'Players41',
        `Events${definition('event').text}1,234`,
        `Cases${definition('case').text}987`,
        `Research results${definition('researchResult').text}56`,
        'Players deleted again2',
        'Events withdrawn again3',
        `Consistency check${CHECK_FAILED}`,
        CHANGES_LOST,
        LEDGER_LOST,
        BEYOND_HORIZON,
        EVENTS_TO_CHECK,
        'the Media storm event of Marlo Vance on Tue 17 Nov 2026',
        'the undated Media storm event of Marlo Vance',
      ].join(''),
    );
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[CL-TRV-06] [DSN-29] leaves out an event to check that was withdrawn since, then the warning with the last one', async () => {
    const [first, second] = await reportWithEvents(report());
    await db.delete(events).where(eq(events.id, first));

    const view = render(await RestoreSection());
    expect(warnings()).toStrictEqual([CHANGES_LOST, EVENTS_TO_CHECK]);
    expect(links()).toStrictEqual([
      ['the undated Media storm event of Marlo Vance', `/events/${String(second)}`],
    ]);
    view.unmount();

    await db.delete(events).where(eq(events.id, second));
    await show();
    expect(warnings()).toStrictEqual([CHANGES_LOST]);
    expect(links()).toStrictEqual([]);
  });

  it('[CL-TRV-06] [DSN-29] links to no event withdrawn between the read of the summary and that of the names', async () => {
    const [first, second] = await reportWithEvents(report());
    const summary = await restoreSummary(db);
    vi.mocked(restoreSummary).mockImplementationOnce(async () => {
      await db.delete(events).where(eq(events.id, first));
      return summary;
    });

    await show();

    expect(summary?.eventsToCheck).toStrictEqual([first, second]);
    expect(links()).toStrictEqual([
      ['the undated Media storm event of Marlo Vance', `/events/${String(second)}`],
    ]);
  });

  it('[IHM-56] says that no restore is on record, and what shows one', async () => {
    await show();

    expect(screen.getByRole('heading', { level: 3, name: 'No restore on record' })).toBeVisible();
    expect(
      screen.getByText(
        "A restore made with the restore command shows here until the journal's retention ends.",
      ),
    ).toBeVisible();
    expect(await accessibilityViolations()).toStrictEqual([]);
  });
});
