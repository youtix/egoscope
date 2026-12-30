import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { InstallationGuides } from './installation-guides';

import type { InstallBrowser } from './installation';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NO_INSTALLATION =
  'If your browser is not listed or offers no installation, keep using Egoscope in a browser tab: you only miss the icon and the full screen.';
const WHAT_INSTALLING_BRINGS =
  'Once installed, Egoscope has its own icon on your home screen, opens in full screen without the browser bar and starts on Home.';

const BROWSER_NAME = /^(?:iPhone and iPad|Android|Computer),/u;

/** The browsers that the screen lists, in its order, each with whether its steps are open. */
function listing(): readonly (readonly [string, boolean])[] {
  return screen
    .getAllByRole('group')
    .map((group) => [
      within(group).getByText(BROWSER_NAME).textContent,
      group.hasAttribute('open'),
    ]);
}

/** The text of the steps of the browser whose summary starts with `name`, closed or open. */
function stepsOf(name: string): readonly string[] {
  const group = screen
    .getAllByRole('group')
    .find((candidate) => within(candidate).getByText(BROWSER_NAME).textContent.startsWith(name));
  if (group === undefined) {
    throw new Error(`No browser is listed as "${name}".`);
  }
  return within(group)
    .getAllByRole('listitem', { hidden: true })
    .map((item) => item.textContent);
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('InstallationGuides', () => {
  it.each<readonly [InstallBrowser, string]>([
    ['ios-safari', 'iPhone and iPad, Safari (your browser)'],
    ['ios-other', 'iPhone and iPad, Chrome, Firefox and Microsoft Edge (your browser)'],
    ['android-chrome', 'Android, Chrome (your browser)'],
    ['samsung-internet', 'Android, Samsung Internet (your browser)'],
    ['desktop-chrome', 'Computer, Chrome (your browser)'],
    ['desktop-edge', 'Computer, Microsoft Edge (your browser)'],
  ])(
    '[IHM-02] puts the steps of %s first, open and marked as the current browser',
    (current, first) => {
      render(<InstallationGuides current={current} />);

      const [firstEntry, ...others] = listing();
      expect(firstEntry).toStrictEqual([first, true]);
      expect(others).toHaveLength(5);
      expect(
        others.every(([summary, isOpen]) => !isOpen && !summary.includes('your browser')),
      ).toBe(true);
    },
  );

  it('[IHM-02] lists every browser, none first nor open, when the browser is not one of those', () => {
    render(<InstallationGuides current={null} />);

    expect(listing()).toStrictEqual([
      ['iPhone and iPad, Safari', false],
      ['iPhone and iPad, Chrome, Firefox and Microsoft Edge', false],
      ['Android, Chrome', false],
      ['Android, Samsung Internet', false],
      ['Computer, Chrome', false],
      ['Computer, Microsoft Edge', false],
    ]);
  });

  it('[IHM-02] gives the steps of iPhone and iPad Safari, of the other iOS browsers and of Samsung Internet', () => {
    render(<InstallationGuides current={null} />);

    expect(stepsOf('iPhone and iPad, Safari')).toStrictEqual([
      'Tap the Share button in the Safari bar.',
      'Scroll down and tap "Add to Home Screen".',
      'Tap "Add".',
    ]);
    expect(stepsOf('iPhone and iPad, Chrome')).toStrictEqual([
      'Tap the Share button next to the address bar.',
      'Tap "Add to Home Screen", under "More" if you do not see it, then tap "Add".',
    ]);
    expect(stepsOf('Android, Samsung')).toStrictEqual([
      'Tap the menu button, the three lines at the bottom right.',
      'Tap "Add page to", then "Home screen".',
      'Confirm with "Add".',
    ]);
  });

  it('[IHM-02] gives the steps of Android Chrome and of desktop Chrome and Edge, each ending with the confirmation', () => {
    render(<InstallationGuides current={null} />);

    expect(stepsOf('Android, Chrome')).toStrictEqual([
      'Tap the menu button, the three dots at the top right.',
      'Tap "Install app", or "Add to Home screen" if you do not see it.',
      'Confirm with "Install".',
    ]);
    expect(stepsOf('Computer, Chrome')).toStrictEqual([
      'Click the install icon at the right end of the address bar, or open the menu and choose "Install Egoscope".',
      'Confirm with "Install".',
    ]);
    expect(stepsOf('Computer, Microsoft Edge')).toStrictEqual([
      'Click the app icon at the right end of the address bar, or open the menu and choose "Apps", then "Install this site as an app".',
      'Confirm with "Install".',
    ]);
  });

  it('[IHM-02] says what the installed app brings, once, and what to do when a browser offers no installation', () => {
    render(<InstallationGuides current="desktop-chrome" />);

    expect(screen.getByRole('heading', { level: 2, name: 'Install the app' })).toBeVisible();
    expect(screen.getAllByText(WHAT_INSTALLING_BRINGS)).toHaveLength(1);
    expect(screen.getByText(NO_INSTALLATION)).toBeVisible();
  });

  it('[IHM-02] opens a browser that is not the current one when tapped', async () => {
    const user = userEvent.setup();
    render(<InstallationGuides current="desktop-chrome" />);

    await user.click(screen.getByText('Android, Samsung Internet'));

    expect(listing().filter(([, isOpen]) => isOpen)).toStrictEqual([
      ['Computer, Chrome (your browser)', true],
      ['Android, Samsung Internet', true],
    ]);
  });

  it('[VUE-02] [IHM-50] names every browser and writes every step without a betting word', () => {
    render(<InstallationGuides current={null} />);

    // One text at a time: the joined text of the screen glues a name to its first step.
    const texts = listing().flatMap(([name]) => [name, ...stepsOf(name)]);

    // The six names and their fifteen steps.
    expect(texts).toHaveLength(21);
    for (const text of texts) {
      assertNoBettingWords(text);
    }
  });

  it('[IHM-61] passes the accessibility rules, says no betting word, with and without a current browser', async () => {
    const { container, rerender } = render(<InstallationGuides current="android-chrome" />);

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(container.textContent);
    rerender(<InstallationGuides current={null} />);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });
});
