import { expect, test } from './fixtures/test';

// Help on the shared server, which no journey changes: it only reads. The browser of each project
// is the one that Playwright emulates: Desktop Chrome on the desktop, Android Chrome (a Pixel 7)
// on the phone, so the first browser that Help lists is looked up by the project's name.
const CURRENT_BROWSERS: Readonly<
  Record<string, Readonly<{ summary: string; firstStep: string; otherStep: string }>>
> = {
  desktop: {
    summary: 'Computer, Chrome (your browser)',
    firstStep:
      'Click the install icon at the right end of the address bar, or open the menu and choose "Install Egoscope".',
    otherStep: 'Tap the Share button in the Safari bar.',
  },
  phone: {
    summary: 'Android, Chrome (your browser)',
    firstStep: 'Tap the menu button, the three dots at the top right.',
    otherStep: 'Tap the Share button in the Safari bar.',
  },
};
const GLOSSARY_TERMS = 62;
// The version and the data source of "About Egoscope" are definition lists too.
const ABOUT_TERMS = 2;
const NORMALIZED_GAP =
  "How far the measured game's performance index is from the season mean, in season standard deviations.";
const ATTRIBUTION =
  'NBA game data: SportsDataverse hoopR NBA data, compiled from ESPN, licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Egoscope computes its own indices from it.';
const DOCUMENTATION = 'Documentation (opens outside the app)';
const REOPEN = 'Reopen the guide';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const ICONS = ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png'];

/** The browser that Help lists first on the project of the running test. */
function currentBrowser() {
  const project = test.info().project.name;
  const browser = CURRENT_BROWSERS[project];
  if (browser === undefined) {
    throw new Error(`Help has no current browser for the project ${project}.`);
  }
  return browser;
}

test.describe('Help', () => {
  test('[IHM-02] puts the steps of the current browser first and open, and the others closed', async ({
    page,
  }) => {
    const { summary, firstStep, otherStep } = currentBrowser();
    await page.goto('/help');

    await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Install the app' })).toBeVisible();
    await expect(page.getByText(summary, { exact: true })).toBeVisible();
    await expect(page.getByText(firstStep, { exact: true })).toBeVisible();
    await expect(page.getByText(otherStep, { exact: true })).toBeHidden();
    await page.getByText('iPhone and iPad, Safari', { exact: true }).click();
    await expect(page.getByText(otherStep, { exact: true })).toBeVisible();
  });

  test('[IHM-02] says what the installed app brings and what to do when a browser offers no installation', async ({
    page,
  }) => {
    await page.goto('/help');

    await expect(
      page.getByText(
        'Once installed, Egoscope has its own icon on your home screen, opens in full screen without the browser bar and starts on Home.',
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        'If your browser is not listed or offers no installation, keep using Egoscope in a browser tab: you only miss the icon and the full screen.',
      ),
    ).toBeVisible();
  });

  test('[IHM-15] lists every term of the glossary with its one-sentence definition', async ({
    page,
  }) => {
    await page.goto('/help');

    await expect(page.getByRole('term')).toHaveCount(GLOSSARY_TERMS + ABOUT_TERMS);
    await expect(page.getByRole('term').filter({ hasText: 'Normalized gap' })).toBeVisible();
    await expect(page.getByRole('definition').filter({ hasText: NORMALIZED_GAP })).toHaveText(
      NORMALIZED_GAP,
    );
  });

  test('[TRV-79] says that the host gives no version and shows the attribution of the statistics source', async ({
    page,
  }) => {
    await page.goto('/help');

    await expect(page.getByRole('heading', { level: 2, name: 'About Egoscope' })).toBeVisible();
    await expect(page.getByText('Your host gives no version for this deployment.')).toBeVisible();
    await expect(page.getByText(ATTRIBUTION, { exact: true })).toBeVisible();
  });

  test('[TRV-79] [CL-IHM-09] links to the documentation outside the app and to Method and limits', async ({
    page,
  }) => {
    await page.goto('/help');

    const documentation = page.getByRole('link', { name: DOCUMENTATION });
    await expect(documentation).toHaveAttribute('href', /\/docs\/guide$/u);
    await expect(documentation).toHaveAttribute('target', '_blank');
    await expect(page.getByText('The documentation link needs a connection.')).toBeHidden();

    await page.getByRole('link', { name: 'Method and limits' }).click();

    await expect(page).toHaveURL(/\/method$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Method and limits' })).toBeVisible();
  });

  test('[IHM-53] disables "Reopen the guide" and says that the guide already shows on Home', async ({
    page,
  }) => {
    await page.goto('/help');

    const reopen = page.getByRole('button', { name: REOPEN });
    await expect(reopen).toBeDisabled();
    await expect(reopen).toHaveAccessibleDescription('The guide already shows on Home.');
  });

  test('[CL-IHM-09] [IHM-58] says offline that the documentation link needs a connection, and gives "Reopen the guide" the offline reason', async ({
    page,
    context,
  }) => {
    await page.goto('/help');
    await expect(page.getByRole('link', { name: DOCUMENTATION })).toBeVisible();

    await context.setOffline(true);

    await expect(page.getByText('The documentation link needs a connection.')).toBeVisible();
    const reopen = page.getByRole('button', { name: REOPEN });
    await expect(reopen).toBeDisabled();
    await expect(reopen).toHaveAccessibleDescription(OFFLINE_REASON);
  });

  test('[CA-IHM-01] [IHM-02] names the app Egoscope, lists its icons, asks for standalone display and starts on Home', async ({
    page,
  }) => {
    await page.goto('/help');

    const answer = await page.request.get('/manifest.webmanifest');

    await expect(answer).toBeOK();
    const manifest: unknown = await answer.json();
    expect(manifest).toHaveProperty('name', 'Egoscope');
    expect(manifest).toHaveProperty('display', 'standalone');
    expect(manifest).toHaveProperty('start_url', '/');
    expect(manifest).toHaveProperty(
      'icons',
      ICONS.map((src) => expect.objectContaining({ src })),
    );
  });

  test('[CA-IHM-01] [IHM-02] gets no installability error from Chromium', async ({
    page,
    context,
  }) => {
    await page.goto('/help');
    const session = await context.newCDPSession(page);

    const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');

    expect(installabilityErrors).toStrictEqual([]);
  });

  test('[CA-IHM-01] [CL-IHM-06] shows Home when a fresh device opens the app', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  });
});
