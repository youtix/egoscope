import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { exportAll, exportPartial, exportReminderDue } from '@/lib/backups';
import {
  createTestDatabase,
  exportDownloads,
  incidents,
  installation,
  serveTestDatabase,
} from '@/lib/db';
import { hide } from '@/lib/incidents';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { ExportsSection } from './exports-section';

import type { Download } from '@/lib/backups';
import type { Database, DatabaseError } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const DAY_MS = 86_400_000;
// Sunday 25 October 2026, 09:00 UTC, 05:00 in New York: the first start of the installation.
const FIRST_START = toEpochMs(Date.UTC(2026, 9, 25, 9));
const REMINDER =
  'Export reminder: your data has no recent full export. Download one below and keep it in a private place.';
const WARNING =
  'An export holds all your data: keep it in a private place. It also keeps an event that you withdraw later: delete your earlier exports yourself.';

const daysAfter = (start: EpochMs, days: number): EpochMs => toEpochMs(start + days * DAY_MS);

/** The facts of the section, in order: each term with the text of its value. */
function facts(): readonly (readonly [string | null, string | null])[] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? null]);
}

/** Shows the section. */
async function show(): Promise<void> {
  render(await ExportsSection());
}

/** What the section says when the screen is read now: its notices, then its facts. */
async function reading() {
  const view = render(await ExportsSection());
  const said = {
    notices: screen.queryAllByRole('status').map((notice) => notice.textContent),
    facts: facts(),
  };
  view.unmount();
  return said;
}

/** Reads the file of an export to its end, which records its download. */
async function readToEnd(started: Result<Download, DatabaseError>): Promise<void> {
  if (!started.ok) {
    throw new Error(`The export did not start: ${started.error.kind}.`);
  }
  await new Response(started.value.body).arrayBuffer();
}

/** The identifiers of the accessibility rules that the section breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('ExportsSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await db.insert(installation).values({ id: 1, firstStartedAt: new Date(FIRST_START) });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Sets the clock at `at`, at which the daily purge runs its step of the export reminder. */
  async function purgeAt(at: EpochMs): Promise<number | null> {
    onTestFinished(installFakeClock(fixedClock(at)));
    return db.transaction(async (tx) => exportReminderDue(tx, { now: at }));
  }

  const download = async (kind: 'full' | 'players' | 'cases', at: EpochMs) =>
    db.insert(exportDownloads).values({ kind, downloadedAt: new Date(at) });

  it('[CA-TRV-18] [TRV-54] reminds of the export 31 days after the first start when no full export was downloaded, a partial one or not, hidden on Home or not', async () => {
    const at = daysAfter(FIRST_START, 31);
    const reminder = await purgeAt(at);
    const neverExported = ['Last full export', 'No full export yet.'];

    await expect(reading()).resolves.toStrictEqual({
      notices: [REMINDER],
      facts: [neverExported, ['Last partial export', 'No partial export yet.']],
    });

    await readToEnd(await exportPartial('cases'));
    const afterPartial = {
      notices: [REMINDER],
      facts: [
        neverExported,
        ['Last partial export', 'CasesWed 25 Nov 2026, 04:00less than 1 min ago'],
      ],
    };
    await expect(reading()).resolves.toStrictEqual(afterPartial);

    await db.transaction(async (tx) => hide(tx, reminder ?? 0));
    const rows = await db.select({ hiddenAt: incidents.hiddenAt }).from(incidents);
    expect(rows).toStrictEqual([{ hiddenAt: new Date(at) }]);
    await expect(reading()).resolves.toStrictEqual(afterPartial);
  });

  it('[CA-TRV-18] [TRV-54] [CL-TRV-22] reminds of the export 31 days after the last full one, until another is downloaded whole', async () => {
    const exportedAt = daysAfter(FIRST_START, 10);
    await download('full', exportedAt);
    await purgeAt(daysAfter(exportedAt, 31));
    const noPartial = ['Last partial export', 'No partial export yet.'];

    await expect(reading()).resolves.toStrictEqual({
      notices: [REMINDER],
      facts: [['Last full export', 'Wed 4 Nov 2026, 04:0031 days ago'], noPartial],
    });

    await readToEnd(await exportAll());
    await expect(reading()).resolves.toStrictEqual({
      notices: [],
      facts: [['Last full export', 'Sat 5 Dec 2026, 04:00less than 1 min ago'], noPartial],
    });
  });

  it('[IHM-61] passes the accessibility rules while it reminds', async () => {
    await purgeAt(daysAfter(FIRST_START, 31));

    await show();

    expect(screen.getByRole('status')).toHaveTextContent(REMINDER);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[TRV-54] shows no reminder one day before the delay ends', async () => {
    await expect(purgeAt(daysAfter(FIRST_START, 29))).resolves.toBeNull();

    await show();

    expect(screen.queryByText(REMINDER)).not.toBeInTheDocument();
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[TRV-46] [TRV-52] shows the last full export and the last partial one with its kind, each at its instant in the owner’s zone', async () => {
    await download('full', daysAfter(FIRST_START, 3));
    await download('cases', daysAfter(FIRST_START, 12));
    await download('players', daysAfter(FIRST_START, 20));
    await purgeAt(daysAfter(FIRST_START, 25));

    await show();

    expect(screen.getByRole('heading', { level: 2, name: 'Exports' })).toBeVisible();
    expect(facts()).toStrictEqual([
      ['Last full export', 'Wed 28 Oct 2026, 05:0022 days ago'],
      ['Last partial export', 'PlayersSat 14 Nov 2026, 04:005 days ago'],
    ]);
  });

  it('[TRV-56] warns whole, before the five links, that an export holds all the data, belongs in a private place and keeps an event withdrawn later', async () => {
    await purgeAt(daysAfter(FIRST_START, 1));

    await show();

    const warning = screen.getByText(WARNING);
    expect(warning).toBeVisible();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(5);
    for (const link of links) {
      expect(warning.compareDocumentPosition(link)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    expect(
      screen.getByText(
        'The full export can rebuild the app. The four others open in a spreadsheet.',
      ),
    ).toBeVisible();
    assertNoBettingWords(document.body.textContent);
  });
});
