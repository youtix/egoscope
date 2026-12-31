import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { InstallationCheckSection } from './installation-check-section';

import type { InstallationCheckAnswer } from './installation-check-actions';
import type { InstallationCheckSectionProps } from './installation-check-section';
import type { InstallationCheck, ServiceCheck } from '@/lib/tasks';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'America/New_York';
// Wednesday 25 November 2026, 10:00 UTC, then an hour later: 05:00 and 06:00 in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const LATER = toEpochMs(Date.UTC(2026, 10, 25, 11));
const DATED = 'Checked on Wed 25 Nov 2026, 05:00';
const DATED_LATER = 'Checked on Wed 25 Nov 2026, 06:00';

const BUTTON = 'Check installation';
const ALL_PASSED = 'Every service passed the check.';
const ONE_FAILED = '1 service failed the check: read what to do under each.';
const TWO_FAILED = '2 services failed the check: read what to do under each.';
const NOT_CHECKED = 'The installation was not checked';
const REFUSAL = 'The app cannot check the installation right now: try again in a few minutes.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

const HOST_VARIABLES =
  'The host does not give VERCEL_ENV, VERCEL_DEPLOYMENT_ID: turn on "Enable access to System Environment Variables" in the Vercel project settings, then deploy again.';
const TOKEN_REFUSED =
  'The token of the backup storage is missing, refused or expired: create a new one in GitHub for the backup repository alone, with read and write access to its contents, set it as BACKUP_GITHUB_TOKEN, check BACKUP_GITHUB_REPOSITORY, then deploy again.';
const LIMITS_NOT_ENTERED =
  'These limits have no value yet: Backup storage, requests per hour. Enter them in the parameters, with the values that the backup-storage sheet gives.';

const SERVICES: readonly ServiceCheck['service'][] = [
  'database',
  'runtime_cache',
  'hosting',
  'stats_source',
  'backup_storage',
  'trigger_service',
];

// The services of Lot 2 come after those of Lot 1.
const LOT_2_SERVICES: readonly ServiceCheck['service'][] = [
  ...SERVICES,
  'language_model',
  'news_feeds',
  'notifications',
];

type Failure = readonly [ServiceCheck['service'], ...string[]];

/** The answer of a check of `checkedServices` at `checkedAt`, every one passing but those of `failures`. */
function answerOf(
  checkedServices: readonly ServiceCheck['service'][],
  checkedAt: InstallationCheck['checkedAt'],
  failures: readonly Failure[],
): InstallationCheckAnswer {
  const services = checkedServices.map((service): ServiceCheck => {
    const [, ...problems] = failures.find(([failed]) => failed === service) ?? [service];
    return { service, result: problems.length === 0 ? 'success' : 'failure', problems };
  });
  return { ok: true, check: { checkedAt, services } };
}

/** The answer of a check at `checkedAt`, every service passing but those of `failures`. */
function checked(
  checkedAt: InstallationCheck['checkedAt'],
  ...failures: readonly Failure[]
): InstallationCheckAnswer {
  return answerOf(SERVICES, checkedAt, failures);
}

const HOST_AND_STORAGE_FAILED = checked(
  AT,
  ['hosting', HOST_VARIABLES],
  ['backup_storage', TOKEN_REFUSED, LIMITS_NOT_ENTERED],
);
const TOKEN_FAILED = checked(AT, ['backup_storage', TOKEN_REFUSED]);
const PASSED_LATER = checked(LATER);
const REFUSED: InstallationCheckAnswer = { ok: false, message: REFUSAL };

/** The section, whose checks give `answers` one after the other, and the owner who uses it. */
function setUp(...answers: readonly InstallationCheckAnswer[]) {
  const start = vi.fn<InstallationCheckSectionProps['start']>();
  for (const answer of answers) {
    start.mockResolvedValueOnce(answer);
  }
  render(<InstallationCheckSection zone={ZONE} start={start} />);
  const user = userEvent.setup();
  return {
    start,
    press: async () => user.click(screen.getByRole('button', { name: BUTTON })),
  };
}

/** Every row as it reads: the name of the service, then the whole text of its result. */
function rows(): readonly (readonly [string | null, string | null | undefined])[] {
  const results = screen.queryAllByRole('definition');
  return screen
    .queryAllByRole('term')
    .map((term, index) => [term.textContent, results[index]?.textContent]);
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

/** Cuts the connection of the device, which the browser announces. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

describe('InstallationCheckSection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[TRV-47] [IHM-70] says what the check does before any check, with its button', () => {
    const { start } = setUp();

    expect(screen.getByRole('heading', { level: 2, name: 'Installation check' })).toBeVisible();
    expect(
      screen.getByText(
        'Calls each service once and says what to put right. It can take up to a minute.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: BUTTON })).toBeEnabled();
    expect(start).not.toHaveBeenCalled();
  });

  it('[TRV-47] shows no result and no date before any check, and an empty region that will say what it came to', async () => {
    setUp();

    expect(rows()).toStrictEqual([]);
    expect(screen.queryByText(/^Checked on/u)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[TRV-47] [TRV-64] lists each service in the order of the check, with its result and nothing but the sentences of its problems', async () => {
    const { press } = setUp(HOST_AND_STORAGE_FAILED);

    await press();

    await screen.findByText(DATED);
    expect(rows()).toStrictEqual([
      ['Database', 'OK'],
      ['Runtime cache', 'OK'],
      ['Hosting', `Failed${HOST_VARIABLES}`],
      ['Stats source', 'OK'],
      ['Backup storage', `Failed${TOKEN_REFUSED}${LIMITS_NOT_ENTERED}`],
      ['Task trigger', 'OK'],
    ]);
    // Each problem is a paragraph of its own.
    expect(screen.getByText(TOKEN_REFUSED)).toBeVisible();
    expect(screen.getByText(LIMITS_NOT_ENTERED)).toBeVisible();
    assertNoBettingWords(document.body.textContent);
  });

  it('[TRV-47] says how many services failed, with the date of the check in the owner’s zone', async () => {
    const { press } = setUp(HOST_AND_STORAGE_FAILED);

    await press();

    expect(await screen.findByText(DATED)).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(TWO_FAILED);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[CA-TRV-15] fails the backup storage alone when its token is refused, with how to renew it, and leaves every other service its own result', async () => {
    const { press } = setUp(TOKEN_FAILED);

    await press();

    await screen.findByText(DATED);
    expect(rows()).toStrictEqual([
      ['Database', 'OK'],
      ['Runtime cache', 'OK'],
      ['Hosting', 'OK'],
      ['Stats source', 'OK'],
      ['Backup storage', `Failed${TOKEN_REFUSED}`],
      ['Task trigger', 'OK'],
    ]);
    expect(screen.getByRole('status')).toHaveTextContent(ONE_FAILED);
  });

  it('[TRV-47] shows the three services of Lot 2 after the six of Lot 1, with every problem of the one that failed, and counts it', async () => {
    const first = 'The first invented problem of the news feeds.';
    const second = 'The second invented problem of the news feeds.';
    const { press } = setUp(answerOf(LOT_2_SERVICES, AT, [['news_feeds', first, second]]));

    await press();

    await screen.findByText(DATED);
    expect(rows()).toStrictEqual([
      ['Database', 'OK'],
      ['Runtime cache', 'OK'],
      ['Hosting', 'OK'],
      ['Stats source', 'OK'],
      ['Backup storage', 'OK'],
      ['Task trigger', 'OK'],
      ['Language model', 'OK'],
      ['News feeds', `Failed${first}${second}`],
      ['Notifications', 'OK'],
    ]);
    expect(screen.getByText(first)).toBeVisible();
    expect(screen.getByText(second)).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(ONE_FAILED);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[TRV-47] replaces the results and their date by those of the next check', async () => {
    const { press } = setUp(TOKEN_FAILED, PASSED_LATER);
    await press();
    await screen.findByText(DATED);

    await press();

    expect(await screen.findByText(DATED_LATER)).toBeVisible();
    expect(screen.queryByText(DATED)).not.toBeInTheDocument();
    expect(rows().map(([, result]) => result)).toStrictEqual(SERVICES.map(() => 'OK'));
    expect(screen.getByRole('status')).toHaveTextContent(ALL_PASSED);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[TRV-47] keeps the last results while a new check runs, until that check ends', async () => {
    const { start, press } = setUp(TOKEN_FAILED);
    const running = Promise.withResolvers<InstallationCheckAnswer>();
    start.mockReturnValueOnce(running.promise);
    await press();
    await screen.findByText(DATED);
    const shown = rows();

    await press();

    expect(start).toHaveBeenCalledTimes(2);
    expect(screen.getByText(DATED)).toBeVisible();
    expect(rows()).toStrictEqual(shown);
    running.resolve(PASSED_LATER);
    expect(await screen.findByText(DATED_LATER)).toBeVisible();
  });

  it('[TRV-47] never runs two checks at once: the button waits while one runs', async () => {
    const { start, press } = setUp();
    const running = Promise.withResolvers<InstallationCheckAnswer>();
    start.mockReturnValue(running.promise);

    await press();
    await press();

    expect(screen.getByRole('button', { name: BUTTON })).toHaveAttribute('aria-disabled', 'true');
    running.resolve(PASSED_LATER);
    expect(await screen.findByText(DATED_LATER)).toBeVisible();
    expect(start).toHaveBeenCalledOnce();
  });

  it('[TRV-47] says that a check could not start, and keeps the last results', async () => {
    const { press } = setUp(TOKEN_FAILED, REFUSED);
    await press();
    await screen.findByText(DATED);
    const shown = rows();

    await press();

    expect(await screen.findByRole('alert', { name: NOT_CHECKED })).toHaveTextContent(REFUSAL);
    expect(screen.getByText(DATED)).toBeVisible();
    expect(rows()).toStrictEqual(shown);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[TRV-47] no longer says that a check could not start once one ends', async () => {
    const { press } = setUp(REFUSED, PASSED_LATER);
    await press();
    await screen.findByRole('alert', { name: NOT_CHECKED });

    await press();

    expect(await screen.findByText(DATED_LATER)).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[IHM-58] [IHM-70] offline, disables the button with its reason and sends nothing', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { start, press } = setUp();
    goOffline();

    await press();

    const button = screen.getByRole('button', { name: BUTTON });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(start).not.toHaveBeenCalled();
    expect(await accessibilityViolations()).toStrictEqual([]);
  });
});
