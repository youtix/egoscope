import { act, render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ExportLinks } from './export-links';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const LABELS = [
  'Download the full export',
  'Download the players',
  'Download the events',
  'Download the cases',
  'Download the profiles',
];

/** Says that the device has a connection or not, as the browser does. */
function setOnline(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('ExportLinks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[TRV-52] [TRV-56] [IHM-70] links to each export at its address behind the login, the full one first', async () => {
    setOnline(true);
    render(<ExportLinks />);

    const links = screen.getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toStrictEqual([
      ['Download the full export', '/api/exports/full'],
      ['Download the players', '/api/exports/players'],
      ['Download the events', '/api/exports/events'],
      ['Download the cases', '/api/exports/cases'],
      ['Download the profiles', '/api/exports/profiles'],
    ]);
    expect(screen.queryAllByRole('button')).toStrictEqual([]);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[IHM-58] [IHM-70] disables each download offline, with its reason', async () => {
    setOnline(true);
    render(<ExportLinks />);
    setOnline(false);

    expect(screen.queryAllByRole('link')).toStrictEqual([]);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toStrictEqual(LABELS);
    for (const button of buttons) {
      expect(button).toBeDisabled();
    }
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => within(item).getAllByText(OFFLINE_REASON).length)).toStrictEqual([
      1, 1, 1, 1, 1,
    ]);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[IHM-58] reads its reason with each disabled download, and links again once the device is back online', () => {
    setOnline(false);
    render(<ExportLinks />);

    for (const button of screen.getAllByRole('button')) {
      expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    }

    setOnline(true);
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toStrictEqual(LABELS);
  });
});
