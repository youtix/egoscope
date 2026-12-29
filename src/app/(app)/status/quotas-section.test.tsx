import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, parameterOverrides, quotaUsage } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, everyQuotaLimitEntered, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { StatusPill } from '@/lib/ui';

import { QuotasSection } from './quotas-section';

import type { Database, DatabaseResult } from '@/lib/db';
import type { activeLot } from '@/lib/env';
import type { LimitKey } from '@/lib/quotas';
import type { Tone } from '@/lib/ui';

const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  activeLot: vi.fn<typeof activeLot>(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/env'), async (importOriginal) => ({
  ...(await importOriginal()),
  activeLot: harness.activeLot,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Tuesday 24 November 2026, 10:00 UTC: the UTC day ends at 19:00 in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 24, 10));
const TODAY = new Date(Date.UTC(2026, 10, 24));
const LIMITS = 'Quota limits per service —';
const REFERENCE = 'a reference value that the app does not enforce';
// The reference values of Lot 1 with every limit entered, in the order of the parameters.
const REFERENCE_LINES = [
  `${LIMITS} the database, transfer megabytes a month: 5,120 MB, ${REFERENCE}`,
  `${LIMITS} the host, invocations a month: 1,000,000 invocations, ${REFERENCE}`,
  `${LIMITS} the host, active CPU hours a month: 4 hours, ${REFERENCE}`,
  `${LIMITS} the host, memory GB-hours a month: 360 GB-hours, ${REFERENCE}`,
  `${LIMITS} the host, runtime cache reads a month: 1,000,000 reads, ${REFERENCE}`,
  `${LIMITS} the host, runtime cache writes a month: 200,000 writes, ${REFERENCE}`,
  `${LIMITS} the host, scheduled runs a month: 5,000 runs, ${REFERENCE}`,
  `${LIMITS} the backup storage, requests an hour: 5,000 requests, ${REFERENCE}`,
];
const NOT_ENTERED = 'Limits not entered yet';
const FOR_REFERENCE = 'For reference, not enforced by the app';
const NO_LIMIT = 'No limit is entered yet, so the app cannot show how much of each quota is used.';

/** The texts of the list named `name`, null when the section shows none. */
function linesOf(name: string): readonly (string | null)[] | null {
  const list = screen.queryByRole('list', { name });
  return list === null
    ? null
    : within(list)
        .getAllByRole('listitem')
        .map((line) => line.textContent);
}

/** Each link of the section, with its address. */
const links = (): readonly (readonly [string | null, string | null])[] =>
  screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);

/** The markup of a status pill, whose tone shows in no text. */
const pill = (label: string, tone: Tone): string =>
  renderToStaticMarkup(<StatusPill label={label} tone={tone} />);

describe('QuotasSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(AT)));
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    harness.activeLot.mockReturnValue(1);
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Counts `used` for the limit `limitKey` in its period that starts at `periodStartAt`. */
  const use = async (limitKey: LimitKey, used: number, periodStartAt = TODAY) =>
    db.insert(quotaUsage).values({ limitKey, used, periodStartAt });

  it('[TRV-46] [TRV-64] [CL-TRV-12] shows in Lot 1, with every limit entered, the two uses of the statistics source with their reset in the owner’s zone, then the reference values, and nothing else', async () => {
    await everyQuotaLimitEntered(db);
    await use('quotas.statsSource.requestsPerDay', 41);
    await use('quotas.statsSource.megabytesPerDay', 120_400_000);

    const { container } = render(await QuotasSection());

    const uses = [
      'Stats source: 41 of 200 requests today, resets at 19:00',
      'Stats source: 120 of 2,048 MB today, resets at 19:00',
    ];
    expect(linesOf('Quotas')).toStrictEqual(uses);
    expect(linesOf(FOR_REFERENCE)).toStrictEqual(REFERENCE_LINES);
    expect(screen.getByRole('heading', { level: 3, name: FOR_REFERENCE })).toBeVisible();
    // The whole text: no use of the month's compute, no limit of Lot 2, no other list, and no
    // value of the configuration.
    const shown = container.textContent;
    expect(shown).toBe(['Quotas', ...uses, FOR_REFERENCE, ...REFERENCE_LINES].join(''));
  });

  it('[TRV-46] [CL-TRV-12] adds in Lot 2 the use of a rolling window and that of a rate, without a reset nor a status', async () => {
    harness.activeLot.mockReturnValue(2);
    await everyQuotaLimitEntered(db);
    await use('quotas.groq.tokensPerDay', 1000, new Date(AT));
    await use('quotas.workersAi.requestsPerMinute', 300, new Date(AT));

    render(await QuotasSection());

    expect(linesOf('Quotas')).toStrictEqual(
      expect.arrayContaining([
        'Groq: 1,000 of 200,000 tokens over the last 24 hours',
        'Workers AI: 300 of 300 requests over the last minute',
      ]),
    );
  });

  it.each([
    ['nothing below its warning share', 159, ''],
    ['its warning from that share on', 160, pill('Quota warning', 'warning')],
    ['that it is reached at its limit', 200, pill('Quota reached', 'danger')],
  ])('[TRV-05] [TRV-46] says of a use %s', async (_case, used, status) => {
    await setOwnerParam(db, 'quotas.statsSource.requestsPerDay', 200);
    await use('quotas.statsSource.requestsPerDay', used);

    const text = `Stats source: ${String(used)} of 200 requests today, resets at 19:00`;
    expect(renderToStaticMarkup(await QuotasSection())).toContain(
      `<span>${text}</span>${status}</li>`,
    );
  });

  it('[TRV-46] [IHM-56] [CL-TRV-12] says that no limit is entered, lists each one and links once to the parameters', async () => {
    render(await QuotasSection());

    expect(screen.getByText(NO_LIMIT)).toBeVisible();
    expect(screen.getAllByRole('list')).toHaveLength(1);
    const missing = linesOf(NOT_ENTERED) ?? [];
    expect(missing.filter((line) => line?.endsWith(': not entered yet') === true)).toHaveLength(13);
    expect(missing).toContain(`${LIMITS} the database, compute-hours a month: not entered yet`);
    expect(links()).toStrictEqual([['Enter the limits', '/settings/parameters']]);
  });

  it.each([
    'quotas.database.capacityMegabytes',
    'quotas.backupStorage.maxFileMegabytes',
    'quotas.database.computeHoursPerMonth',
  ] as const)(
    '[TRV-46] no longer says that no limit is entered once %s is, whose use it does not show',
    async (key) => {
      await setOwnerParam(db, key, 100);

      render(await QuotasSection());

      expect(screen.queryByText(NO_LIMIT)).not.toBeInTheDocument();
      expect(linesOf('Quotas')).toBeNull();
      expect(linesOf(NOT_ENTERED)).toHaveLength(12);
    },
  );

  it('[TRV-46] [CL-TRV-12] lists the one limit left to enter, with the link', async () => {
    await everyQuotaLimitEntered(db);
    // The registry never unsets a limit: the row of its value goes.
    await db
      .delete(parameterOverrides)
      .where(eq(parameterOverrides.parameterKey, 'quotas.statsSource.megabytesPerDay'));

    render(await QuotasSection());

    expect(linesOf(NOT_ENTERED)).toStrictEqual([
      `${LIMITS} the stats source, megabytes a day: not entered yet`,
    ]);
    expect(linesOf('Quotas')).toStrictEqual([
      'Stats source: 0 of 200 requests today, resets at 19:00',
    ]);
    expect(links()).toStrictEqual([['Enter the limits', '/settings/parameters']]);
  });

  it('[IHM-61] breaks no accessibility rule, with every kind of line', async () => {
    await setOwnerParam(db, 'quotas.statsSource.requestsPerDay', 200);
    await setOwnerParam(db, 'quotas.hosting.invocationsPerMonth', 1_000_000);
    await use('quotas.statsSource.requestsPerDay', 200);

    render(await QuotasSection());

    expect(screen.getAllByRole('list')).toHaveLength(3);
    const results = await axe.run(document.body, WCAG_22_AA);
    expect(results.violations).toStrictEqual([]);
  });
});
