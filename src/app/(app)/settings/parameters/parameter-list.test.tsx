import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { listRegistry, setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, formatInstant, installFakeClock, toEpochMs } from '@/lib/time';

import { ParameterList } from './parameter-list';
import { parametersScreen } from './queries';

import type { SaveState } from './schema';
import type { Database } from '@/lib/db';
import type { Lot, OverridableKey, ParamValue } from '@/lib/params';

// The two Server Actions stand in for the real ones, which actions.test.ts proves.
const harness = vi.hoisted(() => ({
  saveParameter: vi.fn<(previous: SaveState, formData: FormData) => Promise<SaveState>>(),
  restoreDefault: vi.fn<(previous: SaveState, formData: FormData) => Promise<SaveState>>(),
}));
vi.mock(import('./actions'), () => harness);

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Wednesday 18 November 2026, 09:30 UTC: 04:30 in New York.
const SAVED_AT = toEpochMs(Date.UTC(2026, 10, 18, 9, 30));
const NEW_YORK = 'America/New_York';
// The date of SAVED_AT as the owner in New York reads it.
const LAST_CHANGE = formatInstant(SAVED_AT, NEW_YORK, 'full');
const POSSIBLE = 'Verdict thresholds — signal-to-noise for "possible"';
const STATS_REQUESTS = 'Quota limits per service — the stats source, requests a day';
const MARK = 'Influences calculations';

/**
 * Whether an accessible name starts with `label`: a label that is a glossary term reads its
 * definition after it.
 */
const startsWith = (label: string) => (name: string) =>
  name === label || name.startsWith(`${label} `);

/** The item of the list that shows the parameter named `label`. */
function rowOf(label: string): HTMLElement {
  const [item, ...others] = screen
    .getAllByRole('listitem')
    .filter(
      (candidate) =>
        within(candidate).queryByRole('heading', { level: 3, name: startsWith(label) }) !== null,
    );
  if (item === undefined || others.length > 0) {
    throw new Error(`Not one item of the list holds ${label}.`);
  }
  return item;
}

/** The order of two texts, in English. */
const byText = (left: string, right: string): number => left.localeCompare(right, 'en');

/** The facts of the parameter named `label`, term then details. */
function factsOf(label: string): readonly (readonly [string, string])[] {
  const row = within(rowOf(label));
  const details = row.getAllByRole('definition').map((item) => item.textContent);
  return row.getAllByRole('term').map((term, index) => [term.textContent, details[index] ?? '']);
}

describe('ParameterList', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves `value` as the value of `key` over version 0, at `SAVED_AT`. */
  async function save<K extends OverridableKey>(key: K, value: ParamValue<K>): Promise<void> {
    const restoreClock = installFakeClock(fixedClock(SAVED_AT));
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key, value, expectedVersion: 0 }),
    );
    restoreClock();
    expect(saved.ok).toBe(true);
  }

  /** The list of the parameters that `lot` reads, as the screen reads it. */
  async function showList(lot: Lot = 1): Promise<HTMLElement> {
    const { container } = render(<ParameterList screen={await parametersScreen(db, lot)} />);
    return container;
  }

  it('[TRV-34] [CA-TRV-28] [CL-IHM-23] lists every parameter of Lot 1 under its owning file, and none of Lot 2', async () => {
    const container = await showList();

    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      '01 Followed players',
      '02 Event taxonomy',
      '05 Backtest request and prompt',
      '06 Research-result import',
      '07 Game statistics',
      '08 Sensitivity and verdict',
      '12 Interface and access',
      '13 Sensitive data',
      '14 Cross-cutting',
    ]);
    const rows = await listRegistry(db, 1);
    expect(
      screen
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)
        .toSorted(byText),
    ).toStrictEqual(rows.map((row) => row.label).toSorted(byText));
    expect(screen.queryByRole('heading', { name: 'Quiet hours' })).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TRV-34] [CA-TRV-28] gives each parameter its sentence and its facts', async () => {
    await showList();
    const row = within(rowOf('Maximum active players'));

    expect(
      row.getByText(
        'How many followed players can be active at once; adding or reactivating one more is refused.',
      ),
    ).toBeVisible();
    expect(factsOf('Maximum active players')).toStrictEqual([
      ['Unit', 'active players'],
      ['Current value', '30 active players'],
      ['Default', '30 active players'],
      ['Allowed values', '1 to 100 active players, at least the indicative minimum'],
      ['Owning file', '01 Followed players'],
      ['Defining requirement', 'JOU-04'],
      ['Origin', 'Local hypothesis, to be confirmed'],
      ['Source of the default', 'H-JOU-01'],
      ['Last change', 'Never changed'],
    ]);
    expect(row.queryByText(MARK)).not.toBeInTheDocument();
  });

  it('[TRV-34] [TRV-35] gives a parameter set here its editor, filled with the value in force', async () => {
    await showList();
    const row = within(rowOf('Maximum active players'));

    expect(row.getByRole('textbox', { name: 'Maximum active players' })).toHaveValue('30');
    expect(row.getByRole('button', { name: 'Save the value' })).toBeVisible();
    expect(row.getByRole('button', { name: 'Restore default' })).toBeDisabled();
    expect(row.queryByRole('link')).not.toBeInTheDocument();
  });

  it("[TRV-34] [TRV-35] dates the last change in the owner's zone, and offers to restore a value that is not the default", async () => {
    await save('display.timeZone', NEW_YORK);
    await save('sensitivity.possibleSignalToNoise', 3);
    await showList();
    const row = within(rowOf(POSSIBLE));

    expect(factsOf(POSSIBLE)).toStrictEqual([
      ['Unit', 'multiples of the expected noise'],
      ['Current value', '3 times the expected noise'],
      ['Default', '2 times the expected noise'],
      [
        'Allowed values',
        '0.5 to 10 times the expected noise, step 0.1; at most the "probable" value',
      ],
      ['Owning file', '08 Sensitivity and verdict'],
      ['Defining requirement', 'SEN-23'],
      ['Origin', 'Decision'],
      ['Source of the default', 'ADR 0021'],
      ['Last change', LAST_CHANGE],
    ]);
    expect(row.getByText(MARK)).toBeVisible();
    expect(row.getByRole('button', { name: 'Restore default' })).toBeEnabled();
  });

  it('[IHM-37] [CL-IHM-12] [CL-TRV-17] asks a calculation parameter of files 07 and 08 to confirm that all profiles will be recalculated', async () => {
    const user = userEvent.setup();
    await showList();

    await user.click(within(rowOf(POSSIBLE)).getByRole('button', { name: 'Save the value' }));

    expect(
      await screen.findByRole('alertdialog', { name: `Save the new value of ${POSSIBLE}?` }),
    ).toHaveAccessibleDescription('After this change, all profiles will be recalculated.');
  });

  it('[IHM-37] [CL-IHM-12] asks a calculation parameter of file 10 to confirm that the validation table will be recalculated', async () => {
    const user = userEvent.setup();
    await showList(2);

    await user.click(
      within(rowOf('Category threshold')).getByRole('button', { name: 'Save the value' }),
    );

    expect(
      await screen.findByRole('alertdialog', { name: 'Save the new value of Category threshold?' }),
    ).toHaveAccessibleDescription('After this change, the validation table will be recalculated.');
  });

  it('[TRV-35] sends at once a parameter without effect on the calculations, with no confirmation', async () => {
    const user = userEvent.setup();
    harness.saveParameter.mockResolvedValue({ saved: true });
    await showList();

    await user.click(
      within(rowOf('Maximum active players')).getByRole('button', { name: 'Save the value' }),
    );

    expect(await screen.findByText('Value saved: it applies from its next use.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('[CL-TRV-12] [TRV-39] reads a quota limit "not entered yet", with no default, until the owner enters it', async () => {
    await showList();

    expect(factsOf(STATS_REQUESTS).slice(1, 3)).toStrictEqual([
      ['Current value', `${STATS_REQUESTS}: not entered yet`],
      ['Default', "No default: enter it from the service's checked terms"],
    ]);
    expect(
      within(rowOf(STATS_REQUESTS)).getByRole('button', { name: 'Restore default' }),
    ).toBeDisabled();
  });

  it('[CL-TRV-12] shows a quota limit once entered, with the restore that empties it again', async () => {
    await save('quotas.statsSource.requestsPerDay', 1000);
    await showList();

    expect(factsOf(STATS_REQUESTS)[1]).toStrictEqual(['Current value', '1,000 requests']);
    expect(
      within(rowOf(STATS_REQUESTS)).getByRole('button', { name: 'Restore default' }),
    ).toBeEnabled();
  });

  it('[CL-IHM-23] lists the time zone read only, with a link to Display where it is set', async () => {
    await showList();
    const row = within(rowOf('Time zone'));

    expect(
      row.getByRole('link', { name: 'Read only here — change it in Display' }),
    ).toHaveAttribute('href', '/settings/display');
    expect(row.queryByRole('button')).not.toBeInTheDocument();
    expect(factsOf('Time zone')[1]).toStrictEqual(['Current value', 'Paris time']);
  });

  it('[CL-TRV-17] [CL-IHM-23] lists the valueless criterion switch read only, with its mark and a link to the types', async () => {
    await showList();
    const row = within(rowOf('Criterion switched off'));

    expect(row.getByText(MARK)).toBeVisible();
    expect(row.getByRole('link', { name: 'Read only here — change it in Types' })).toHaveAttribute(
      'href',
      '/types',
    );
    expect(row.queryByRole('button')).not.toBeInTheDocument();
    expect(factsOf('Criterion switched off').map(([term]) => term)).toStrictEqual([
      'Unit',
      'Allowed values',
      'Owning file',
      'Defining requirement',
      'Origin',
      'Source of the default',
    ]);
  });

  it('[IHM-15] [CL-IHM-23] once Lot 2 runs, lists its parameters, the label of a glossary term opening its definition', async () => {
    await showList(2);

    expect(screen.getByRole('button', { name: 'Quiet hours' })).toBeVisible();
    expect(
      within(rowOf('Quiet hours')).getByRole('textbox', { name: 'Start of Quiet hours' }),
    ).toHaveValue('23:00');
    expect(screen.getByRole('heading', { level: 2, name: '11 Telegram' })).toBeVisible();
    // The whole list of Lot 1 is checked above; here the group of the glossary term and of the
    // time range, which only Lot 2 shows.
    await expect(
      axe.run(screen.getByRole('region', { name: '11 Telegram' }), WCAG_22_AA),
    ).resolves.toHaveProperty('violations', []);
  });
});
